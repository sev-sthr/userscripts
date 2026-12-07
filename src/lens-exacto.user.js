// ==UserScript==
// @name         Lens Exacto
// @version      0.1.0
// @description  Auto-switch Lens to Exact matches, default SafeSearch to Off, and dim likely duplicate mirrors.
// @match        https://www.google.tld/search*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  "use strict";

  function words(s) {
    return new Set(s.split(" "));
  }
  const CC = words(
    "af ax al dz as ad ao ai aq ag ar am aw au at az bs bh bd bb by bz bj bm bt bo bq ba bw bv br io bn bg bf bi kh cm ca cv ky cf td cl cn cx cc co km cg cd ck cr ci hr cu cw cy cz dk dj dm do ec eg sv gq er ee sz et fk fo fj fi fr gf pf tf ga gm ge de gh gi gr gl gd gp gu gt gg gn gw gy ht hm va hn hk hu is in id ir iq ie im il it jm jp je jo kz ke ki kp kr kw kg la lv lb ls lr ly li lt lu mo mg mw my mv ml mt mh mq mr mu yt mx fm md mc mn me ms ma mz mm na nr np nl nc nz ni ne ng nu nf mk mp no om pk pw ps pa pg py pe ph pn pl pt pr qa re ro ru rw bl sh kn lc mf pm vc ws sm st sa sn rs sc sl sg sx sk si sb so za gs ss es lk sd sr sj se ch sy tw tj tz th tl tg tk to tt tn tr tm tc tv ug ua ae gb uk us um uy uz vu ve vn vg vi wf eh ye zm zw",
  );
  const LANG = words("en ja ko zh cs da el he hi nb nn sv");
  const SKIP = words("ai io tv fm to cc ws me my app go api blog dev status m");
  const PATH_SKIP = words("am as at be by do id in is so us");
  const SLDS = words("com co org net edu gov biz info");
  const TRACKING = words(
    "__d fbclid gclid hl lang language lng locale msclkid ref ref_src ref_url source tl",
  );
  const EXTERNAL_RE = /^https?:\/\/(?!([^/]+\.)?google\.)/i;
  const mem = new Map();

  let lastSession = "";
  let dimTimer = 0;
  let observer = null;

  function lensSessionId() {
    const p = new URLSearchParams(location.search);
    if (!p.get("vsrid")) {
      return "";
    }
    return p.get("lsessionid") || p.get("gsessionid") || p.getAll("vsrid").at(-1) || "";
  }

  function isVisible(el) {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  function getStore(key) {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return mem.get(key) ?? null;
    }
  }

  function setStore(key, value) {
    try {
      sessionStorage.setItem(key, value);
    } catch {
      mem.set(key, value);
    }
  }

  function pollFor(sessionId, find, onFound) {
    const stop = () => {
      clearInterval(id);
      clearTimeout(timeout);
    };
    const tick = () => {
      if (lensSessionId() !== sessionId) {
        stop();
        return;
      }
      const match = find();
      if (match) {
        stop();
        onFound(match);
      }
    };
    const id = setInterval(tick, 150);
    const timeout = setTimeout(stop, 5000);
    tick();
  }

  function switchToExactOnce(sessionId) {
    if (new URLSearchParams(location.search).get("udm") === "48") {
      setStore("lens-exact-switched", sessionId);
      return;
    }
    if (getStore("lens-exact-switched") === sessionId) {
      return;
    }
    pollFor(
      sessionId,
      () =>
        Array.from(document.querySelectorAll("a")).find((a) => {
          if (a.getAttribute("aria-disabled") === "true" || !isVisible(a)) {
            return false;
          }
          return (
            Boolean(a.closest('[role="listitem"]') && a.href.includes("udm=48")) ||
            /^exact matches$/i.test(a.textContent.trim().replaceAll(/\s+/g, " "))
          );
        }),
      (tab) => {
        setStore("lens-exact-switched", sessionId);
        tab.click();
      },
    );
  }

  function defaultSafeSearchOffOnce(sessionId) {
    if (getStore("lens-safesearch-off") === sessionId) {
      return;
    }
    pollFor(
      sessionId,
      () => Array.from(document.querySelectorAll('[data-key="off"]')).find(isVisible),
      (btn) => {
        setStore("lens-safesearch-off", sessionId);
        if (btn.getAttribute("aria-pressed") !== "true") {
          btn.click();
        }
      },
    );
  }

  function baseHost(host) {
    host = host
      .toLowerCase()
      .replace(/\.$/, "")
      .replace(/^(www\d*|m|mobile|amp|touch|old|new|bbs)\./, "");
    const p = host.split(".");
    if (p.length > 2 && (CC.has(p[0]) || LANG.has(p[0])) && !SKIP.has(p[0])) {
      p.shift();
    }
    const last = p.at(-1);
    if (p.length >= 3 && CC.has(last) && SLDS.has(p.at(-2))) {
      return `${p.slice(0, -2).join(".")}.com`;
    }
    if (p.length >= 2 && CC.has(last) && !SKIP.has(last)) {
      return `${p.slice(0, -1).join(".")}.com`;
    }
    return p.join(".");
  }

  function stripLocalePath(path) {
    const m = /^\/([a-z]{2})(?:-([a-z0-9]{2,4}))?(?=\/.+)/i.exec(path);
    if (!m) {
      return path;
    }
    const code = m[1].toLowerCase();
    if ((!CC.has(code) && !LANG.has(code)) || SKIP.has(code)) {
      return path;
    }
    if (!m[2] && PATH_SKIP.has(code)) {
      return path;
    }
    return path.slice(m[0].length);
  }

  function normalize(raw) {
    let u;
    try {
      u = new URL(raw, location.href);
    } catch {
      return null;
    }
    if ((u.protocol !== "http:" && u.protocol !== "https:") || u.pathname === "/") {
      return null;
    }
    const entries = Array.from(u.searchParams.entries()).filter(([k]) => {
      const low = k.toLowerCase();
      return !TRACKING.has(low) && !low.startsWith("utm_");
    });
    const path = stripLocalePath(u.pathname.replaceAll(/\/+/g, "/").replace(/\/+$/, ""));
    return {
      key: baseHost(u.hostname) + path,
      entries,
      len: entries.reduce((sum, [k, v]) => sum + k.length + v.length + 2, 0),
      rawLen: u.href.length,
    };
  }

  function isSubset(primary, candidate) {
    const rest = candidate.slice();
    for (const [k, v] of primary) {
      const i = rest.findIndex(([ck, cv]) => ck === k && cv === v);
      if (i === -1) {
        return false;
      }
      rest.splice(i, 1);
    }
    return true;
  }

  function findCard(a) {
    let el = a;
    while (el?.parentElement && el.parentElement !== document.body) {
      let count = 0;
      for (const link of el.parentElement.querySelectorAll('a[href^="http"]')) {
        if (EXTERNAL_RE.test(link.href) && ++count > 1) {
          return el;
        }
      }
      el = el.parentElement;
    }
    return a.closest("div[data-docid]") || a;
  }

  function setDupe(card, dimmed) {
    if (dimmed) {
      card.dataset.lensDupe = "1";
    } else if (card.dataset.lensDupe) {
      delete card.dataset.lensDupe;
    }
  }

  function runDimmer() {
    if (!lensSessionId()) {
      return;
    }
    const groups = new Map();
    for (const a of document.querySelectorAll('a[href^="http"]')) {
      if (!EXTERNAL_RE.test(a.href)) {
        continue;
      }
      const card = findCard(a);
      const n = card ? normalize(a.href) : null;
      if (!n) {
        continue;
      }
      const group = groups.get(n.key) ?? [];
      if (!group.length) {
        groups.set(n.key, group);
      }
      if (!group.some((item) => item.card === card)) {
        group.push({ card, entries: n.entries, len: n.len, rawLen: n.rawLen, idx: group.length });
      }
    }

    for (const items of groups.values()) {
      if (items.length < 2) {
        setDupe(items[0].card, false);
        continue;
      }
      const [primary, ...rest] = items.toSorted(
        (x, y) =>
          x.entries.length - y.entries.length ||
          x.len - y.len ||
          x.rawLen - y.rawLen ||
          x.idx - y.idx,
      );
      setDupe(primary.card, false);
      for (const item of rest) {
        setDupe(item.card, isSubset(primary.entries, item.entries));
      }
    }
  }

  function scheduleDim() {
    clearTimeout(dimTimer);
    dimTimer = setTimeout(runDimmer, 200);
  }

  function checkAndRun() {
    const sessionId = lensSessionId();
    if (!sessionId) {
      lastSession = "";
      clearTimeout(dimTimer);
      observer?.disconnect();
      observer = null;
      for (const el of document.querySelectorAll('[data-lens-dupe="1"]')) {
        delete el.dataset.lensDupe;
      }
      return;
    }

    if (!document.getElementById("lens-exact-dimmer-styles")) {
      const style = document.createElement("style");
      style.id = "lens-exact-dimmer-styles";
      style.textContent =
        '[data-lens-dupe="1"]{position:relative;opacity:.4;transition:opacity .2s ease}[data-lens-dupe="1"]:hover{opacity:1}';
      (document.head || document.documentElement).append(style);
    }
    if (!observer) {
      observer = new MutationObserver(scheduleDim);
      observer.observe(document.body, { childList: true, subtree: true });
    }
    scheduleDim();

    if (sessionId !== lastSession) {
      lastSession = sessionId;
      switchToExactOnce(sessionId);
      defaultSafeSearchOffOnce(sessionId);
    }
  }

  window.addEventListener("popstate", checkAndRun);
  for (const key of ["pushState", "replaceState"]) {
    const orig = Object.getOwnPropertyDescriptor(History.prototype, key)?.value;
    if (typeof orig === "function") {
      history[key] = function (...args) {
        const ret = orig.apply(this, args);
        setTimeout(checkAndRun, 100);
        return ret;
      };
    }
  }
  checkAndRun();
})();
