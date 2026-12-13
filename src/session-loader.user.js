// ==UserScript==
// @name        Session Loader
// @version     0.1.0
// @description Save and restore site session cookies via keybinds.
// @match       *://*/*
// @grant       GM.cookie
// @grant       GM.getValue
// @grant       GM.setValue
// @inject-into content
// @noframes
// @run-at      document-idle
// ==/UserScript==

// Requires "Allow GM_cookie to access HTTP-only cookies" in Violentmonkey
// Settings and this script's Settings tab (enable separately in incognito).

"use strict";

const KEYS = { load: "KeyL", save: "KeyS" };
const HOST = location.hostname.toLowerCase();
const LIST_DOMAIN =
  /^[\d.]+$|^\[.*\]$/.test(HOST) || !HOST.includes(".")
    ? HOST
    : HOST.split(".").slice(-2).join(".");
const STORAGE_KEY = `site:${HOST.replace(/^www\./, "")}`;
const SYNC_KEY = "__session_loader_rev__";

let busy = false;
let baseTitle = "";
let titleTimer = 0;

function newRev() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function getTabRev() {
  try {
    return sessionStorage.getItem(SYNC_KEY) ?? "";
  } catch {
    return "";
  }
}

function setTabRev(rev) {
  try {
    if (rev) {
      sessionStorage.setItem(SYNC_KEY, rev);
    } else {
      sessionStorage.removeItem(SYNC_KEY);
    }
  } catch {
    return;
  }
}

async function readSnapshot() {
  const raw = await GM.getValue(STORAGE_KEY);
  if (Array.isArray(raw)) {
    return { cookies: raw, rev: "" };
  }
  if (raw && Array.isArray(raw.cookies)) {
    return {
      cookies: raw.cookies,
      rev: typeof raw.rev === "string" ? raw.rev : "",
    };
  }
  return null;
}

function isSecure(c) {
  return Boolean(
    c.secure ||
    c.sameSite === "no_restriction" ||
    c.name.startsWith("__Secure-") ||
    c.name.startsWith("__Host-")
  );
}

function cookieUrl(c) {
  const host = (c.domain || HOST).replace(/^\./, "");
  return `${isSecure(c) ? "https" : "http"}://${host}${c.path || "/"}`;
}

function cookieId(c) {
  return `${c.domain}|${c.path}|${c.name}|${c.partitionKey?.topLevelSite ?? ""}`;
}

function isExpired(c, now) {
  return typeof c.expirationDate === "number" && c.expirationDate <= now;
}

function domainMatches(c) {
  const d = (c.domain || "").toLowerCase().replace(/^\./, "");
  return c.hostOnly ? d === HOST : HOST === d || HOST.endsWith(`.${d}`);
}

function serializeCookie(c) {
  const isHost = c.name.startsWith("__Host-");
  return {
    domain: c.domain,
    hostOnly: Boolean(c.hostOnly) || isHost,
    httpOnly: Boolean(c.httpOnly),
    name: c.name,
    path: isHost ? "/" : c.path || "/",
    sameSite: c.sameSite ?? "unspecified",
    secure: isSecure(c),
    value: c.value ?? "",
    ...(!c.session &&
      typeof c.expirationDate === "number" && {
        expirationDate: c.expirationDate,
      }),
    ...(c.partitionKey && { partitionKey: c.partitionKey }),
  };
}

function toSetDetails(c) {
  return {
    httpOnly: c.httpOnly,
    name: c.name,
    path: c.path,
    secure: c.secure,
    url: cookieUrl(c),
    value: c.value,
    ...(!c.hostOnly && c.domain && { domain: c.domain }),
    ...(c.sameSite !== "unspecified" && { sameSite: c.sameSite }),
    ...(typeof c.expirationDate === "number" && {
      expirationDate: c.expirationDate,
    }),
    ...(c.partitionKey && { partitionKey: c.partitionKey }),
  };
}

async function listSiteCookies() {
  const cookies = (await GM.cookie.list({ domain: LIST_DOMAIN })) ?? [];
  const now = Date.now() / 1000;
  return cookies
    .filter((c) => domainMatches(c) && !isExpired(c, now))
    .map(serializeCookie)
    .toSorted((a, b) => cookieId(a).localeCompare(cookieId(b)));
}

function notify(text) {
  if (!titleTimer) {
    baseTitle = document.title;
  }
  const flashed = `[${text}] ${baseTitle}`;
  document.title = flashed;
  clearTimeout(titleTimer);
  titleTimer = setTimeout(() => {
    if (document.title === flashed) {
      document.title = baseTitle;
    }
    titleTimer = 0;
  }, 4000);
}

async function saveCookies() {
  const cookies = await listSiteCookies();
  if (cookies.length === 0) {
    notify("No cookies");
    return;
  }
  const rev = newRev();
  await GM.setValue(STORAGE_KEY, { cookies, rev });
  setTabRev(rev);
  notify("Saved");
}

async function loadCookies() {
  const snapshot = await readSnapshot();
  if (!snapshot || snapshot.cookies.length === 0) {
    notify("No saved cookies");
    return;
  }
  const now = Date.now() / 1000;
  const valid = snapshot.cookies.filter((c) => !isExpired(c, now));
  if (valid.length === 0) {
    notify("Expired");
    return;
  }
  const existing = await listSiteCookies();
  await Promise.allSettled(
    existing.map((c) =>
      GM.cookie.delete({
        name: c.name,
        url: cookieUrl(c),
        ...(c.partitionKey && { partitionKey: c.partitionKey }),
      })
    )
  );
  await Promise.allSettled(valid.map((c) => GM.cookie.set(toSetDetails(c))));
  const actual = new Set(
    (await listSiteCookies()).map((c) => `${cookieId(c)}|${c.value}`)
  );
  const required = valid.filter((c) => c.httpOnly);
  const ok =
    required.length > 0
      ? required.every((c) => actual.has(`${cookieId(c)}|${c.value}`))
      : valid.some((c) => actual.has(`${cookieId(c)}|${c.value}`));
  if (!ok) {
    notify("Failed");
    return;
  }
  const rev = snapshot.rev || newRev();
  if (!snapshot.rev) {
    await GM.setValue(STORAGE_KEY, { cookies: valid, rev });
  }
  setTabRev(rev);
  notify("Loaded");
  setTimeout(() => {
    location.reload();
  }, 1000);
}

async function syncCookies() {
  if (busy) {
    return;
  }
  const tabRev = getTabRev();
  if (!tabRev) {
    return;
  }
  const snapshot = await readSnapshot();
  if (!snapshot || snapshot.cookies.length === 0 || snapshot.rev !== tabRev) {
    setTabRev("");
    return;
  }
  const current = await listSiteCookies();
  if (current.length === 0) {
    setTabRev("");
    return;
  }
  const names = new Set(current.map((c) => c.name));
  const required = snapshot.cookies.filter((c) => c.httpOnly);
  const check = required.length > 0 ? required : snapshot.cookies;
  if (!check.every((c) => names.has(c.name))) {
    setTabRev("");
    return;
  }
  if (JSON.stringify(current) !== JSON.stringify(snapshot.cookies)) {
    await GM.setValue(STORAGE_KEY, { cookies: current, rev: tabRev });
  }
}

async function runAction(fn) {
  if (busy) {
    return;
  }
  busy = true;
  try {
    await fn();
  } catch {
    notify("Error");
  } finally {
    busy = false;
  }
}

window.addEventListener(
  "keydown",
  (event) => {
    if (
      !event.isTrusted ||
      event.repeat ||
      !event.ctrlKey ||
      !event.altKey ||
      event.shiftKey ||
      event.metaKey
    ) {
      return;
    }
    const action =
      event.code === KEYS.save
        ? saveCookies
        : event.code === KEYS.load
          ? loadCookies
          : null;
    if (!action) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    void runAction(action);
  },
  true
);

setTimeout(() => {
  void syncCookies();
}, 1500);

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    void syncCookies();
  }
});
