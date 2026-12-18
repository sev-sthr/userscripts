// ==UserScript==
// @name         GitHub File Icons
// @version      0.1.0
// @description  Add file & folder icons on GitHub using any VS Code icon theme manifest.
// @match        https://github.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      raw.githubusercontent.com
// @connect      unpkg.com
// @run-at       document-idle
// ==/UserScript==

(function initFileIcons() {
  "use strict";

  const CONFIG = {
    manifestUrl:
      "https://raw.githubusercontent.com/rastikerdar/vscode-seedling-icon-theme/master/icons-plus.json",
    folders: true,
    monochrome: false,
  };

  const CACHE_KEY = "gh_file_icons_cache_v1";
  const FONT_FAMILY = "gh-file-icon-font";

  let themeData = null;
  let loadedFont = null;
  let scheduledFrame = null;
  const svgCache = new Map();

  function fetchUrl(url, responseType = "text") {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: "GET",
        onerror: () => reject(new Error(`Network error: ${url}`)),
        onload: (res) => {
          if (res.status >= 200 && res.status < 300) {
            resolve(
              responseType === "arraybuffer" ? res.response : res.responseText
            );
            return;
          }
          reject(new Error(`HTTP ${String(res.status)}: ${url}`));
        },
        responseType,
        url,
      });
    });
  }

  function bytesToBase64(bytes) {
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCodePoint(bytes[i]);
    }
    return btoa(binary);
  }

  async function installFont(fontBase64, fontMeta, fontUrl) {
    const binary = atob(fontBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.codePointAt(i);
    }
    const face = new FontFace(FONT_FAMILY, bytes);
    await face.load();
    if (loadedFont) {
      document.fonts.delete(loadedFont);
    }
    document.fonts.add(face);
    loadedFont = face;

    const root = document.documentElement.style;
    const isAdjusted = /vscode-adjusted-icons\.ttf(?:$|\?)/i.test(
      fontUrl || ""
    );
    root.setProperty("--gh-fi-pos", isAdjusted ? "absolute" : "relative");
    root.setProperty(
      "--gh-fi-size",
      isAdjusted ? "22px" : fontMeta?.size || "16px"
    );
    root.setProperty("--gh-fi-left", isAdjusted ? "-3px" : "0px");
    root.setProperty("--gh-fi-top", isAdjusted ? "-1px" : "0px");
  }

  function lowercaseKeys(map) {
    if (!map) {
      return {};
    }
    const out = {};
    for (const [key, value] of Object.entries(map)) {
      out[key.toLowerCase()] = value;
    }
    return out;
  }

  function normalizeSection(section) {
    if (!section) {
      return null;
    }
    return {
      file: section.file,
      fileExtensions: lowercaseKeys(section.fileExtensions),
      fileNames: lowercaseKeys(section.fileNames),
      folder: section.folder,
      folderExpanded: section.folderExpanded,
      folderNames: lowercaseKeys(section.folderNames),
      folderNamesExpanded: lowercaseKeys(section.folderNamesExpanded),
      languageIds: lowercaseKeys(section.languageIds),
    };
  }

  function parseJsonc(text) {
    try {
      return JSON.parse(text);
    } catch {
      const noComments = text.replaceAll(
        /"(?:\\.|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g,
        (m) => (m[0] === '"' ? m : "")
      );
      const noTrailing = noComments.replaceAll(
        /"(?:\\.|[^"\\])*"|,\s*(?=[}\]])/g,
        (m) => (m[0] === '"' ? m : "")
      );
      return JSON.parse(noTrailing);
    }
  }

  async function loadTheme() {
    try {
      const cached = JSON.parse(GM_getValue(CACHE_KEY, "null"));
      if (
        cached?.url === CONFIG.manifestUrl &&
        cached.manifest &&
        (!cached.fontUrl || cached.fontBase64)
      ) {
        if (cached.fontBase64) {
          await installFont(cached.fontBase64, cached.fontMeta, cached.fontUrl);
        }
        return cached;
      }
    } catch {
      // ignore corrupt cache and refetch
    }

    const raw = parseJsonc(await fetchUrl(CONFIG.manifestUrl));
    const fontMeta = raw.fonts?.[0] || null;
    const fontPath = fontMeta?.src?.[0]?.path;
    const fontUrl = fontPath
      ? new URL(fontPath, CONFIG.manifestUrl).href
      : null;
    const fontBase64 = fontUrl
      ? bytesToBase64(new Uint8Array(await fetchUrl(fontUrl, "arraybuffer")))
      : null;
    if (fontBase64) {
      await installFont(fontBase64, fontMeta, fontUrl);
    }

    const payload = {
      fontBase64,
      fontMeta,
      fontUrl,
      manifest: {
        ...normalizeSection(raw),
        iconDefinitions: raw.iconDefinitions || {},
        light: normalizeSection(raw.light),
      },
      url: CONFIG.manifestUrl,
    };
    GM_setValue(CACHE_KEY, JSON.stringify(payload));
    return payload;
  }

  function getSvgDataUri(url) {
    const cached = svgCache.get(url);
    if (cached) {
      return cached;
    }
    const pending = fetchUrl(url)
      .then((text) => {
        const uri = `data:image/svg+xml;base64,${bytesToBase64(new TextEncoder().encode(text))}`;
        svgCache.set(url, uri);
        return uri;
      })
      .catch(() => {
        svgCache.delete(url);
        return null;
      });
    svgCache.set(url, pending);
    return pending;
  }

  function pickDefId(defs, sections, keys, fallbackKey) {
    for (const s of sections) {
      for (const k of keys) {
        const id = k(s);
        if (id && Object.hasOwn(defs, id)) {
          return id;
        }
      }
    }
    for (const s of sections) {
      const id = s[fallbackKey];
      if (id && Object.hasOwn(defs, id)) {
        return id;
      }
    }
    return null;
  }

  function resolveKey(manifest, sections, lower, isFolder, isExpanded) {
    const defs = manifest.iconDefinitions;
    if (isFolder) {
      const lookups = isExpanded
        ? [
            (s) => s.folderNamesExpanded[lower],
            (s) => s.folderNames[lower],
            (s) => s.folderExpanded,
          ]
        : [(s) => s.folderNames[lower]];
      return pickDefId(defs, sections, lookups, "folder");
    }
    const parts = lower.split(".");
    const lookups = [(s) => s.fileNames[lower]];
    for (let i = 1; i < parts.length; i += 1) {
      const ext = parts.slice(i).join(".");
      lookups.push((s) => s.fileExtensions[ext]);
    }
    if (parts.length > 1) {
      const ext = parts.at(-1);
      lookups.push((s) => s.languageIds[ext]);
    }
    return pickDefId(defs, sections, lookups, "file");
  }

  function resolveIcon(name, isFolder, isExpanded) {
    if (!themeData) {
      return null;
    }
    const { manifest, url } = themeData;
    const defs = manifest.iconDefinitions;
    const base = name
      .replaceAll("\u200B", "")
      .trim()
      .replaceAll(/^\/+|\/+$/g, "")
      .split("/")
      .at(-1);
    if (!base) {
      return null;
    }

    const lower = base.toLowerCase();
    const isLight =
      document.documentElement.getAttribute("data-color-mode") === "light";
    const sections =
      isLight && manifest.light ? [manifest.light, manifest] : [manifest];
    const key = resolveKey(manifest, sections, lower, isFolder, isExpanded);
    if (!key) {
      return null;
    }

    const fallback = defs[manifest.file];
    const def = defs[key] || (isFolder ? null : fallback);
    if (!def) {
      return null;
    }
    if (def.iconPath) {
      return { type: "svg", url: new URL(def.iconPath, url).href };
    }
    const char = def.fontCharacter || fallback?.fontCharacter;
    return char
      ? {
          char,
          color: def.fontColor || fallback?.fontColor || "currentColor",
          type: "font",
        }
      : null;
  }

  function classifyOcticon(svg) {
    if (!svg) {
      return null;
    }
    const cls = svg.classList;
    if (
      cls.contains("octicon-file-submodule") ||
      cls.contains("octicon-file-symlink-file")
    ) {
      return null;
    }
    if (cls.contains("octicon-file-directory-open-fill")) {
      return { isExpanded: true, isFolder: true };
    }
    if (
      cls.contains("octicon-file-directory-fill") ||
      cls.contains("octicon-file-directory")
    ) {
      return { isExpanded: false, isFolder: true };
    }
    if (cls.contains("octicon-file") || cls.contains("octicon-file-diff")) {
      return { isExpanded: false, isFolder: false };
    }
    return null;
  }

  function clearInjected(svg) {
    svg.classList.remove("gh-file-icon-hidden");
    for (const el of svg.parentElement?.querySelectorAll(
      ":scope > .gh-file-icon"
    ) || []) {
      el.remove();
    }
  }

  function mountEl(svg, el, sig) {
    clearInjected(svg);
    el.dataset.sig = sig;
    el.setAttribute("aria-hidden", "true");
    if (svg.classList.contains("mr-2")) {
      el.classList.add("mr-2");
    }
    svg.classList.add("gh-file-icon-hidden");
    svg.insertAdjacentElement("afterend", el);
  }

  function applyIcon(svg, name, isFolder, isExpanded) {
    const icon =
      !isFolder || CONFIG.folders
        ? resolveIcon(name, isFolder, isExpanded)
        : null;
    if (!icon) {
      delete svg.dataset.fiPending;
      clearInjected(svg);
      return;
    }

    const sig =
      icon.type === "svg"
        ? `svg|${icon.url}`
        : `font|${icon.char}|${icon.color}`;
    const next = svg.nextElementSibling;
    const siblingCount =
      svg.parentElement?.querySelectorAll(":scope > .gh-file-icon").length || 0;
    if (
      siblingCount === 1 &&
      next?.classList.contains("gh-file-icon") &&
      next.dataset.sig === sig
    ) {
      svg.classList.add("gh-file-icon-hidden");
      return;
    }

    if (icon.type === "font") {
      delete svg.dataset.fiPending;
      const span = document.createElement("span");
      span.className = "gh-file-icon";
      span.dataset.char = icon.char;
      span.style.color = icon.color;
      mountEl(svg, span, sig);
      return;
    }

    const mountSvg = (uri) => {
      const img = document.createElement("img");
      img.className = "gh-file-icon gh-file-icon-img";
      img.alt = "";
      img.src = uri;
      mountEl(svg, img, sig);
    };
    const cached = getSvgDataUri(icon.url);
    if (typeof cached === "string") {
      mountSvg(cached);
      return;
    }
    svg.dataset.fiPending = sig;
    void cached.then((uri) => {
      if (uri && svg.isConnected && svg.dataset.fiPending === sig) {
        mountSvg(uri);
      }
    });
  }

  function scanRepoTable() {
    for (const col of document.querySelectorAll(
      ".react-directory-filename-column"
    )) {
      const svg = col.querySelector("svg.octicon");
      const kind = classifyOcticon(svg);
      const name = col
        .querySelector(".react-directory-truncate")
        ?.textContent?.trim();
      if (svg && kind && name) {
        applyIcon(svg, name, kind.isFolder, kind.isExpanded);
      }
    }
    for (const svg of document.querySelectorAll(
      'a[data-testid="up-tree"] svg.octicon'
    )) {
      const kind = classifyOcticon(svg);
      if (kind) {
        applyIcon(svg, "..", kind.isFolder, kind.isExpanded);
      }
    }
  }

  function findRowOcticon(row) {
    for (const svg of row.querySelectorAll("svg.octicon")) {
      const kind = classifyOcticon(svg);
      if (kind) {
        return { kind, svg };
      }
    }
    return null;
  }

  function scanTreeView() {
    for (const item of document.querySelectorAll(
      '[role="tree"] [role="treeitem"]'
    )) {
      const row = item.querySelector(
        ':scope > [class*="TreeView-item-container"]'
      );
      const match = row ? findRowOcticon(row) : null;
      if (!match) {
        continue;
      }
      const labelEl =
        row.querySelector('[class*="TreeView-item-content-text"]') ||
        row.querySelector("span:not(:has(svg))");
      const raw =
        labelEl?.textContent?.trim() ||
        item.getAttribute("aria-label")?.trim() ||
        "";
      const name = raw.replace(/,\s*(File|Directory)$/i, "").trim();
      if (name) {
        const open =
          match.kind.isFolder &&
          (match.kind.isExpanded ||
            item.getAttribute("aria-expanded") === "true");
        applyIcon(match.svg, name, match.kind.isFolder, open);
      }
    }
  }

  function scanFileSearch() {
    for (const match of document.querySelectorAll(
      '[class*="FileResultsList-module"][class*="HighlightMatch"]'
    )) {
      const svg = match.querySelector("svg.octicon");
      const kind = classifyOcticon(svg);
      const name = match.textContent?.trim();
      if (svg && kind && name) {
        applyIcon(svg, name, kind.isFolder, false);
      }
    }
  }

  function scan() {
    if (!themeData) {
      return;
    }
    scanRepoTable();
    scanTreeView();
    scanFileSearch();
  }

  function scheduleScan() {
    if (scheduledFrame !== null) {
      return;
    }
    scheduledFrame = requestAnimationFrame(() => {
      scheduledFrame = null;
      scan();
    });
  }

  function injectStyle() {
    if (document.getElementById("gh-file-icon-style")) {
      return;
    }
    const style = document.createElement("style");
    style.id = "gh-file-icon-style";
    style.textContent =
      `.gh-file-icon{display:inline-flex;align-items:center;justify-content:center;position:relative;` +
      `width:16px;height:16px;min-width:16px;vertical-align:text-bottom;flex-shrink:0;pointer-events:none;` +
      `font-family:"${FONT_FAMILY}";font-size:var(--gh-fi-size,16px);font-style:normal;font-weight:400;line-height:1;}` +
      `.gh-file-icon::before{content:attr(data-char);position:var(--gh-fi-pos,relative);left:var(--gh-fi-left,0px);top:var(--gh-fi-top,0px);}` +
      `.gh-file-icon-img{display:inline-block;object-fit:contain;}` +
      `[data-testid="up-tree"] .gh-file-icon{margin-right:10px;}` +
      (CONFIG.monochrome
        ? `span.gh-file-icon{color:currentColor!important;}img.gh-file-icon{filter:grayscale(1);}`
        : "") +
      `.gh-file-icon-hidden{display:none!important;}`;
    document.head.append(style);
  }

  async function boot() {
    injectStyle();

    themeData = await loadTheme();
    scan();

    new MutationObserver(scheduleScan).observe(document.documentElement, {
      attributeFilter: ["aria-expanded", "data-color-mode"],
      attributes: true,
      childList: true,
      subtree: true,
    });
    document.addEventListener("turbo:render", scheduleScan);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) {
        scheduleScan();
      }
    });
    window.addEventListener("popstate", scheduleScan);
  }

  boot().catch(() => {
    // keep native GitHub icons if network is unavailable
  });
})();
