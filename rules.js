export const DEFAULTS = {
  enabled: true,
  sourceDomains: [],
  watchAllSources: false,
  allowDomains: [],
  graceMs: 10000,
  allowBookmarked: false,
};

export async function getSettings() {
  return chrome.storage.sync.get(DEFAULTS);
}

export function normalizeDomain(input) {
  if (typeof input !== "string") return null;
  let s = input.trim().toLowerCase();
  if (!s || s.startsWith("#")) return null;

  const scheme = s.match(/^([a-z][a-z0-9+.-]*):/);
  if (scheme && !/^https?$/.test(scheme[1])) return null;

  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  s = s.replace(/^[^/@]*@/, "");
  s = s.split(/[/?#]/)[0];
  s = s.replace(/:\d+$/, "");
  s = s.replace(/^\.+/, "").replace(/\.+$/, "");
  s = s.replace(/\*{2,}/g, "*");
  if (!s || s === "*") return null;
  if (!/^[a-z0-9.*-]+$/.test(s)) return null;
  return s;
}

export function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase().replace(/\.$/, "") || null;
  } catch {
    return null;
  }
}

const SECOND_LEVEL = new Set([
  "co", "com", "ne", "net", "or", "org", "ac", "ad", "ed", "go", "gr", "lg",
  "gov", "edu", "mil", "int", "biz", "info", "name", "sch", "nom", "gen",
  "firm", "ind", "res", "web", "plc", "ltd", "me", "tv", "in", "k12",
]);

const MULTI_SUFFIX = new Set([
  "github.io", "gitlab.io", "pages.dev", "workers.dev", "vercel.app",
  "netlify.app", "herokuapp.com", "web.app", "firebaseapp.com",
  "appspot.com", "blogspot.com", "s3.amazonaws.com", "cloudfront.net",
]);

export function registrableDomain(host) {
  if (!host) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":")) return host;
  const parts = host.split(".").filter(Boolean);
  if (parts.length <= 1) return host;

  for (let i = 1; i < parts.length - 1; i++) {
    if (MULTI_SUFFIX.has(parts.slice(i).join("."))) {
      return parts.slice(i - 1).join(".");
    }
  }

  const tld = parts[parts.length - 1];
  const sld = parts[parts.length - 2];
  if (parts.length >= 3 && tld.length === 2 && SECOND_LEVEL.has(sld)) {
    return parts.slice(-3).join(".");
  }
  return parts.slice(-2).join(".");
}

export function isSameDomain(urlA, urlB) {
  const a = registrableDomain(hostOf(urlA));
  const b = registrableDomain(hostOf(urlB));
  return a !== null && a === b;
}

const globCache = new Map();

function globToRegExp(pattern) {
  let re = globCache.get(pattern);
  if (re) return re;
  const source = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  re = new RegExp(`^${source}$`);
  globCache.set(pattern, re);
  return re;
}

export function domainMatches(host, pattern) {
  if (!host || !pattern) return false;
  if (pattern.includes("*")) return globToRegExp(pattern).test(host);
  return host === pattern || host.endsWith(`.${pattern}`);
}

export function matchesAny(url, patterns) {
  const host = hostOf(url);
  if (!host) return false;
  return patterns.some((p) => domainMatches(host, p));
}

export function bookmarkedDomains(urls) {
  const set = new Set();
  for (const url of urls) {
    if (!isHttpUrl(url)) continue;
    const domain = registrableDomain(hostOf(url));
    if (domain) set.add(domain);
  }
  return set;
}

const BLANK_URL = /^(about:|chrome:\/\/newtab|chrome:\/\/new-tab-page)/i;

const TARGET_SCHEME = /^https?:$/i;

export function isHttpUrl(url) {
  try {
    return TARGET_SCHEME.test(new URL(url).protocol);
  } catch {
    return false;
  }
}

export function isWatchedSource(openerUrl, settings) {
  const host = hostOf(openerUrl);
  if (!host) return false;
  if (!isHttpUrl(openerUrl)) return false;
  if (settings.watchAllSources) return true;
  return settings.sourceDomains.some((p) => domainMatches(host, p));
}

export function decide(targetUrl, openerUrl, settings, bookmarked = null) {
  if (!targetUrl || BLANK_URL.test(targetUrl)) return { action: "wait" };

  if (!isHttpUrl(targetUrl)) return { action: "keep", reason: "scheme" };

  if (!hostOf(openerUrl)) return { action: "keep", reason: "no-opener" };

  if (isSameDomain(targetUrl, openerUrl)) {
    return { action: "keep", reason: "same-domain" };
  }
  if (matchesAny(targetUrl, settings.allowDomains)) {
    return { action: "keep", reason: "allowed" };
  }
  if (bookmarked?.has(registrableDomain(hostOf(targetUrl)))) {
    return { action: "keep", reason: "bookmarked" };
  }
  return { action: "close", reason: "stray" };
}
