import {
  getSettings,
  decide,
  isWatchedSource,
  hostOf,
  registrableDomain,
  bookmarkedDomains,
} from "./rules.js";

const LOG_LIMIT = 20;

function iconSet(suffix) {
  return {
    16: chrome.runtime.getURL(`icons/icon16${suffix}.png`),
    32: chrome.runtime.getURL(`icons/icon32${suffix}.png`),
    48: chrome.runtime.getURL(`icons/icon48${suffix}.png`),
    128: chrome.runtime.getURL(`icons/icon128${suffix}.png`),
  };
}

const ICON_ON = iconSet("");
const ICON_OFF = iconSet("-off");

async function refreshActionIcon() {
  const { enabled } = await getSettings();
  chrome.action.setIcon({ path: enabled ? ICON_ON : ICON_OFF });
  chrome.action.setTitle({
    title: enabled ? "Stray Tab Closer — 監視中" : "Stray Tab Closer — 停止中",
  });
}

let watching = null;

async function ensureWatching() {
  if (watching) return watching;
  const stored = await chrome.storage.session.get({ watching: {} });
  watching = stored.watching;
  return watching;
}

function persistWatching() {
  chrome.storage.session.set({ watching });
}

async function untrack(tabId) {
  const map = await ensureWatching();
  if (map[tabId] === undefined) return;
  delete map[tabId];
  persistWatching();
}

async function recordClosed(entry) {
  const { closedLog = [], unseenCount = 0 } = await chrome.storage.session.get({
    closedLog: [],
    unseenCount: 0,
  });
  closedLog.unshift(entry);
  const next = unseenCount + 1;
  await chrome.storage.session.set({
    closedLog: closedLog.slice(0, LOG_LIMIT),
    unseenCount: next,
  });
  chrome.action.setBadgeText({ text: String(next) });
  chrome.action.setBadgeBackgroundColor({ color: "#D93025" });
}

let bookmarkCache = null;
let bookmarkListening = false;

function invalidateBookmarks() {
  bookmarkCache = null;
}

function listenBookmarks() {
  if (bookmarkListening || !chrome.bookmarks) return;
  bookmarkListening = true;
  for (const event of ["onCreated", "onRemoved", "onChanged", "onImportEnded"]) {
    chrome.bookmarks[event].addListener(invalidateBookmarks);
  }
}

async function getBookmarked(settings) {
  if (!settings.allowBookmarked) return null;
  if (!(await chrome.permissions.contains({ permissions: ["bookmarks"] }))) return null;
  listenBookmarks();
  if (bookmarkCache) return bookmarkCache;

  const urls = [];
  const walk = (nodes) => {
    for (const node of nodes) {
      if (node.url) urls.push(node.url);
      if (node.children) walk(node.children);
    }
  };
  walk(await chrome.bookmarks.getTree());
  bookmarkCache = bookmarkedDomains(urls);
  return bookmarkCache;
}

chrome.permissions.onAdded.addListener(invalidateBookmarks);
chrome.permissions.onRemoved.addListener(invalidateBookmarks);
listenBookmarks();

async function evaluate(tabId, url, status) {
  const map = await ensureWatching();
  const entry = map[tabId];
  if (!entry) return;

  const settings = await getSettings();
  if (!settings.enabled) {
    untrack(tabId);
    return;
  }

  if (Date.now() - entry.createdAt > settings.graceMs) {
    untrack(tabId);
    return;
  }

  const bookmarked = await getBookmarked(settings);
  const { action, reason } = decide(url, entry.openerUrl, settings, bookmarked);

  if (action === "close") {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || tab.pinned) {
      untrack(tabId);
      return;
    }
    const stoleFocus = tab.active;
    await untrack(tabId);
    await chrome.tabs.remove(tabId).catch(() => {});
    if (stoleFocus) await restoreOpener(entry.openerTabId);
    await recordClosed({
      url,
      host: hostOf(url),
      domain: registrableDomain(hostOf(url)),
      openerUrl: entry.openerUrl,
      openerHost: hostOf(entry.openerUrl),
      at: Date.now(),
    });
    return;
  }

  if (action === "keep" && status === "complete") {
    untrack(tabId);
  }
}

async function restoreOpener(openerTabId) {
  if (openerTabId === undefined) return;
  const opener = await chrome.tabs.get(openerTabId).catch(() => null);
  if (!opener) return;
  await chrome.tabs.update(openerTabId, { active: true }).catch(() => {});
  await chrome.windows.update(opener.windowId, { focused: true }).catch(() => {});
}

chrome.tabs.onCreated.addListener(async (tab) => {
  if (tab.openerTabId === undefined) return;

  const settings = await getSettings();
  if (!settings.enabled) return;

  const opener = await chrome.tabs.get(tab.openerTabId).catch(() => null);
  const openerUrl = opener?.url;
  if (!isWatchedSource(openerUrl, settings)) return;

  const map = await ensureWatching();
  map[tab.id] = { openerUrl, openerTabId: tab.openerTabId, createdAt: Date.now() };
  persistWatching();

  evaluate(tab.id, tab.pendingUrl || tab.url, tab.status);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url === undefined && changeInfo.status === undefined) return;
  evaluate(tabId, tab.url || tab.pendingUrl, changeInfo.status ?? tab.status);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  untrack(tabId);
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "clearBadge") {
    chrome.action.setBadgeText({ text: "" });
    chrome.storage.session.set({ unseenCount: 0 });
    sendResponse({ ok: true });
  }
  return false;
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "sync") return;
  if (changes.enabled) refreshActionIcon();
});

chrome.runtime.onInstalled.addListener(refreshActionIcon);
chrome.runtime.onStartup.addListener(refreshActionIcon);

refreshActionIcon();
