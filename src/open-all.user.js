// ==UserScript==
// @name         Open All
// @version      0.1.0
// @description  Paste a bunch of links and open them all in background tabs.
// @match        *://*/*
// @grant        GM_openInTab
// @inject-into  content
// @noframes
// @run-at       document-idle
// ==/UserScript==

(function () {
  "use strict";

  const URL_RE = /https?:\/\/[^\s<>"'`]+/gi;
  const TRAIL_RE = /[.,;:!?'"\]]+$/;

  const CSS = `
    :host {
      all: initial;
      color-scheme: light dark;
      font: 13px/1.4 ui-sans-serif, system-ui, sans-serif;
    }
    .bg {
      position: fixed;
      inset: 0;
      z-index: 2147483647;
      display: flex;
      align-items: flex-start;
      justify-content: center;
      padding: min(14vh, 110px) 16px 24px;
      background: rgba(0, 0, 0, 0.52);
    }
    .palette {
      box-sizing: border-box;
      width: min(680px, 100%);
      overflow: hidden;
      border-radius: 12px;
      border: 1px solid light-dark(#e4e4e7, #3f3f46);
      background: light-dark(#ffffff, #18181b);
      color: light-dark(#18181b, #f4f4f5);
      box-shadow: 0 20px 48px rgba(0, 0, 0, 0.42);
    }
    textarea {
      box-sizing: border-box;
      display: block;
      width: 100%;
      min-height: 84px;
      max-height: 68vh;
      padding: 14px 16px;
      border: none;
      background: transparent;
      color: inherit;
      font: 12.5px/1.55 ui-monospace, Menlo, monospace;
      resize: none;
      outline: none;
      overflow-y: auto;
    }
    .bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 8px 14px;
      border-top: 1px solid light-dark(#e4e4e7, #27272a);
      background: light-dark(#fafafa, #141417);
      font-size: 11.5px;
      color: light-dark(#71717a, #a1a1aa);
    }
    .hints {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    kbd {
      padding: 2px 5px;
      border-radius: 4px;
      border: 1px solid light-dark(#d4d4d8, #3f3f46);
      background: light-dark(#ffffff, #27272a);
      font: 11px/1 ui-monospace, Menlo, monospace;
      color: inherit;
    }
    .count {
      font-weight: 500;
      color: light-dark(#18181b, #e4e4e7);
    }
  `;

  let closeActive = null;

  function extractUrls(text) {
    const urls = new Set();
    for (const raw of text.match(URL_RE) ?? []) {
      let url = raw.replace(TRAIL_RE, "");
      while (
        url.endsWith(")") &&
        url.split("(").length < url.split(")").length
      ) {
        url = url.slice(0, -1).replace(TRAIL_RE, "");
      }
      try {
        const parsed = new URL(url);
        if (parsed.protocol === "http:" || parsed.protocol === "https:") {
          urls.add(parsed.href);
        }
      } catch {
        continue;
      }
    }
    return [...urls];
  }

  function isToggleKey(e) {
    return (
      e.code === "KeyO" && e.ctrlKey && e.altKey && !e.metaKey && !e.shiftKey
    );
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text !== undefined) {
      node.textContent = text;
    }
    return node;
  }

  function toggleModal() {
    if (closeActive) {
      closeActive();
      return;
    }

    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS);
    shadow.adoptedStyleSheets = [sheet];

    const bg = el("div", "bg");
    const palette = el("div", "palette");
    palette.setAttribute("role", "dialog");
    palette.setAttribute("aria-modal", "true");
    palette.setAttribute("aria-label", "Open All");

    const ta = document.createElement("textarea");
    ta.placeholder = "Paste links (plain, space-separated, or markdown)...";
    ta.spellcheck = false;

    const hints = el("div", "hints");
    hints.append(el("span", null, ""), el("span", null, ""));
    hints.children[0].append(el("kbd", null, "Esc"), " close");
    hints.children[1].append(el("kbd", null, "Cmd+Enter"), " open");

    const count = el("span", "count", "0 links");
    const bar = el("div", "bar");
    bar.append(hints, count);

    palette.append(ta, bar);
    bg.append(palette);
    shadow.append(bg);

    const update = () => {
      ta.style.height = "auto";
      ta.style.height = `${ta.scrollHeight}px`;
      const n = extractUrls(ta.value).length;
      count.textContent = `${n} ${n === 1 ? "link" : "links"}`;
    };

    const submit = () => {
      const urls = extractUrls(ta.value);
      if (urls.length === 0) {
        return;
      }
      closeActive?.();
      for (const url of urls.toReversed()) {
        GM_openInTab(url, { active: false, insert: true });
      }
    };

    ta.addEventListener("input", update);
    bg.addEventListener("click", (e) => {
      if (e.target === bg) {
        closeActive?.();
      }
    });
    palette.addEventListener("keydown", (e) => {
      if (isToggleKey(e) || e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeActive?.();
        return;
      }
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        submit();
        return;
      }
      e.stopPropagation();
    });

    closeActive = () => {
      host.remove();
      closeActive = null;
    };
    document.documentElement.append(host);
    update();
    ta.focus();
  }

  window.addEventListener(
    "keydown",
    (e) => {
      if (!e.isTrusted || e.repeat) {
        return;
      }
      if (closeActive && e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closeActive();
        return;
      }
      if (!isToggleKey(e)) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      toggleModal();
    },
    true
  );
})();
