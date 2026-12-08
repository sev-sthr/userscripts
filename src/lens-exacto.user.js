// ==UserScript==
// @name         Lens Exacto
// @version      0.1.0
// @description  Auto-switch Lens to full-picture Exact matches, default SafeSearch to Off, and dim likely duplicate mirrors.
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
    "af ax al dz as ad ao ai aq ag ar am aw au at az bs bh bd bb by bz bj bm bt bo bq ba bw bv br io bn bg bf bi kh cm ca cv ky cf td cl cn cx cc co km cg cd ck cr ci hr cu cw cy cz dk dj dm do ec eg sv gq er ee sz et fk fo fj fi fr gf pf tf ga gm ge de gh gi gr gl gd gp gu gt gg gn gw gy ht hm va hn hk hu is in id ir iq ie im il it jm jp je jo kz ke ki kp kr kw kg la lv lb ls lr ly li lt lu mo mg mw my mv ml mt mh mq mr mu yt mx fm md mc mn me ms ma mz mm na nr np nl nc nz ni ne ng nu nf mk mp no om pk pw ps pa pg py pe ph pn pl pt pr qa re ro ru rw bl sh kn lc mf pm vc ws sm st sa sn rs sc sl sg sx sk si sb so za gs ss es lk sd sr sj se ch sy tw tj tz th tl tg tk to tt tn tr tm tc tv ug ua ae gb uk us um uy uz vu ve vn vg vi wf eh ye zm zw"
  );
  const LANG = words("en ja ko zh cs da el he hi nb nn sv");
  const SKIP = words("ai io tv fm to cc ws me my app go api blog dev status m");
  const PATH_SKIP = words("am as at be by do id in is so us");
  const SLDS = words("com co org net edu gov biz info");
  const TRACKING = words(
    "__d fbclid gclid hl lang language lng locale msclkid ref ref_src ref_url source tl"
  );
  const EXTERNAL_RE = /^https?:\/\/(?!([^/]+\.)?google\.)/i;
  const FULL_BOX = [
    0x0a, 0x16, 0x0d, 0, 0, 0, 0x3f, 0x15, 0, 0, 0, 0x3f, 0x1d, 0, 0, 0x80,
    0x3f, 0x25, 0, 0, 0x80, 0x3f, 0x30, 1,
  ];
  const FULL_ZOOM = [0x25, 0, 0, 0x80, 0x3f];
  const mem = new Map();

  let lastSession = "";
  let dimTimer = 0;
  let observer = null;

  function lensSessionId() {
    const p = new URLSearchParams(location.search);
    if (!p.get("vsrid")) {
      return "";
    }
    return (
      p.get("lsessionid") ||
      p.get("gsessionid") ||
      p.getAll("vsrid").at(-1) ||
      ""
    );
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

  function readVarint(buf, pos) {
    let val = 0;
    let shift = 0;
    while (pos < buf.length) {
      const b = buf[pos++];
      val += (b & 0x7f) * 2 ** shift;
      if (!(b & 0x80)) {
        return [val, pos];
      }
      shift += 7;
    }
    return null;
  }

  function writeVarint(n) {
    const out = [];
    let v = n >>> 0;
    while (v >= 0x80) {
      out.push((v & 0x7f) | 0x80);
      v >>>= 7;
    }
    out.push(v);
    return out;
  }

  function parseProto(buf) {
    const fields = [];
    let pos = 0;
    while (pos < buf.length) {
      const tag = readVarint(buf, pos);
      if (!tag) {
        return null;
      }
      const [t, start] = tag;
      const num = Math.floor(t / 8);
      const wire = t & 7;
      if (wire === 0) {
        const v = readVarint(buf, start);
        if (!v) {
          return null;
        }
        fields.push({ num, wire, val: v[0], raw: buf.slice(pos, v[1]) });
        pos = v[1];
      } else if (wire === 1 || wire === 5) {
        const end = start + (wire === 1 ? 8 : 4);
        if (end > buf.length) {
          return null;
        }
        fields.push({ num, wire, raw: buf.slice(pos, end) });
        pos = end;
      } else if (wire === 2) {
        const len = readVarint(buf, start);
        if (!len || len[1] + len[0] > buf.length) {
          return null;
        }
        const end = len[1] + len[0];
        fields.push({
          num,
          wire,
          bytes: buf.slice(len[1], end),
          raw: buf.slice(pos, end),
        });
        pos = end;
      } else {
        return null;
      }
    }
    return fields;
  }

  function fullPictureVsint(vsint, vsdim) {
    if (!vsint) {
      return null;
    }
    let bytes;
    try {
      const b64 = vsint.replaceAll("-", "+").replaceAll("_", "/");
      const raw = atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
      bytes = Uint8Array.from(raw, (c) => c.charCodeAt(0));
    } catch {
      return null;
    }
    const fields = parseProto(bytes);
    if (!fields) {
      return null;
    }
    const typeField = fields.find((f) => f.num === 1 && f.wire === 0);
    if (typeField && typeField.val !== 2) {
      return null;
    }

    const out = [0x08, 0x04];
    let hasZoomedCrop = false;
    for (const f of fields) {
      if (f.num === 1) {
        continue;
      }
      if (f.num === 7 && f.wire === 2) {
        const sub = parseProto(f.bytes);
        if (!sub) {
          return null;
        }
        hasZoomedCrop = true;
        const crop = [...FULL_BOX];
        for (const sf of sub) {
          if (sf.num !== 1 && sf.num !== 4) {
            crop.push(...sf.raw);
          }
        }
        crop.push(...FULL_ZOOM);
        out.push(0x3a, ...writeVarint(crop.length), ...crop);
      } else {
        out.push(...f.raw);
      }
    }
    if (!hasZoomedCrop) {
      const crop = [...FULL_BOX];
      const [w, h] = (vsdim || "").split(",").map(Number);
      if (w > 0 && h > 0) {
        crop.push(0x10, ...writeVarint(w), 0x18, ...writeVarint(h));
      }
      crop.push(...FULL_ZOOM);
      out.push(0x3a, ...writeVarint(crop.length), ...crop);
    }

    let bin = "";
    for (const b of out) {
      bin += String.fromCharCode(b);
    }
    return btoa(bin)
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/, "");
  }

  function fullPictureUrl(raw) {
    let u;
    try {
      u = new URL(raw, location.href);
    } catch {
      return null;
    }
    const patched = fullPictureVsint(
      u.searchParams.get("vsint"),
      u.searchParams.get("vsdim")
    );
    if (!patched) {
      return null;
    }
    u.searchParams.set("vsint", patched);
    return u.toString();
  }

  function pollFor(sessionId, find, onFound, onTimeout) {
    const stop = () => {
      clearInterval(id);
      clearTimeout(timeout);
    };
    const tick = () => {
      if (lensSessionId() !== sessionId) {
        stop();
        return false;
      }
      const match = find();
      if (match) {
        stop();
        onFound(match);
        return true;
      }
      return false;
    };
    const id = setInterval(tick, 150);
    const timeout = setTimeout(() => {
      stop();
      if (lensSessionId() === sessionId) {
        onTimeout?.();
      }
    }, 3000);
    return tick();
  }

  function applyFullPictureOnce(sessionId) {
    if (getStore("lens-full-picture") === sessionId) {
      return false;
    }
    const target = fullPictureUrl(location.href);
    setStore("lens-full-picture", sessionId);
    if (target) {
      location.replace(target);
      return true;
    }
    return false;
  }

  function switchToExactAndFullOnce(sessionId) {
    const onExact = new URLSearchParams(location.search).get("udm") === "48";
    if (onExact) {
      setStore("lens-exact-switched", sessionId);
    }
    if (onExact || getStore("lens-exact-switched") === sessionId) {
      return applyFullPictureOnce(sessionId);
    }
    return pollFor(
      sessionId,
      () =>
        Array.from(document.querySelectorAll("a")).find((a) => {
          if (a.getAttribute("aria-disabled") === "true" || !isVisible(a)) {
            return false;
          }
          return (
            Boolean(
              a.closest('[role="listitem"]') && a.href.includes("udm=48")
            ) ||
            /^exact matches$/i.test(
              a.textContent.trim().replaceAll(/\s+/g, " ")
            )
          );
        }),
      (tab) => {
        setStore("lens-exact-switched", sessionId);
        const target =
          getStore("lens-full-picture") !== sessionId &&
          tab.href.includes("udm=48")
            ? fullPictureUrl(tab.href)
            : null;
        if (target) {
          setStore("lens-full-picture", sessionId);
          location.replace(target);
        } else {
          tab.click();
        }
      },
      () => {
        applyFullPictureOnce(sessionId);
      }
    );
  }

  function defaultSafeSearchOffOnce(sessionId) {
    if (getStore("lens-safesearch-off") === sessionId) {
      return;
    }
    pollFor(
      sessionId,
      () =>
        Array.from(document.querySelectorAll('[data-key="off"]')).find(
          isVisible
        ),
      (btn) => {
        setStore("lens-safesearch-off", sessionId);
        if (btn.getAttribute("aria-pressed") !== "true") {
          btn.click();
        }
      }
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
    if (
      (u.protocol !== "http:" && u.protocol !== "https:") ||
      u.pathname === "/"
    ) {
      return null;
    }
    const entries = Array.from(u.searchParams.entries()).filter(([k]) => {
      const low = k.toLowerCase();
      return !TRACKING.has(low) && !low.startsWith("utm_");
    });
    const path = stripLocalePath(
      u.pathname.replaceAll(/\/+/g, "/").replace(/\/+$/, "")
    );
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
        group.push({
          card,
          entries: n.entries,
          len: n.len,
          rawLen: n.rawLen,
          idx: group.length,
        });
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
          x.idx - y.idx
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

    if (sessionId !== lastSession) {
      lastSession = sessionId;
      if (switchToExactAndFullOnce(sessionId)) {
        return;
      }
      defaultSafeSearchOffOnce(sessionId);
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
