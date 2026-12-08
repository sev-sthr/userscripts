// ==UserScript==
// @name        Gemini Tweaks
// @version     0.1.0
// @description Keyboard shortcuts for Gemini sidebar and temporary chat, plus thinking level persistence.
// @match       https://gemini.google.com/*
// @grant       none
// @run-at      document-start
// ==/UserScript==

(function () {
  "use strict";

  const TEMP_CHAT_BTN = '[data-test-id="temp-chat-button-container"] button';
  const MODE_PICKER_BTN = '[data-test-id="bard-mode-menu-button"]';
  const THINKING_LEVEL_KEY = "gemini-tweaks:thinking-level";
  const THINKING_LEVELS = new Set(["Low", "Medium", "High"]);
  const RESTORING_ATTR = "data-gemini-tweaks-restoring";

  let wasSidebarExpandedBeforeTemp = false;
  let isInternalToggle = false;
  let isRestoringThinkingLevel = false;

  function isSidebarExpanded() {
    return (
      document.querySelector("chat-app")?.classList.contains("side-nav-open") ??
      false
    );
  }

  function setSidebar(open) {
    if (isSidebarExpanded() === open) {
      return;
    }
    const selector = open
      ? 'button[aria-label="Open sidebar"]:not([disabled])'
      : 'button[aria-label="Close sidebar"]';
    document.querySelector(selector)?.click();
  }

  function isTempChatActive(btn) {
    return (
      btn.getAttribute("aria-label") === "Turn off temporary chat" ||
      btn.querySelector('mat-icon[data-mat-icon-name="close"]') !== null
    );
  }

  function syncSidebarForTemp(wasActive) {
    if (!wasActive) {
      wasSidebarExpandedBeforeTemp = isSidebarExpanded();
      setSidebar(false);
    } else {
      setSidebar(wasSidebarExpandedBeforeTemp);
      wasSidebarExpandedBeforeTemp = false;
    }
  }

  function clickInternal(btn) {
    isInternalToggle = true;
    try {
      btn.click();
    } finally {
      isInternalToggle = false;
    }
  }

  function toggleTempChat() {
    const btn = document.querySelector(TEMP_CHAT_BTN);
    if (!btn) {
      const newChatLink = document.querySelector('a[href$="/app"]');
      if (!newChatLink) {
        return;
      }
      syncSidebarForTemp(false);
      const observer = new MutationObserver(() => {
        const tempBtn = document.querySelector(TEMP_CHAT_BTN);
        if (!tempBtn) {
          return;
        }
        observer.disconnect();
        clickInternal(tempBtn);
      });
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
      newChatLink.click();
      setTimeout(() => observer.disconnect(), 5000);
      return;
    }

    const wasActive = isTempChatActive(btn);
    if (!wasActive) {
      syncSidebarForTemp(false);
    }
    clickInternal(btn);
    if (wasActive) {
      setTimeout(() => syncSidebarForTemp(true), 0);
    }
  }

  function getThinkingSubmenu() {
    const id = document
      .querySelector('gem-menu-item[value="thinking_level"]')
      ?.getAttribute("aria-controls");
    return id ? document.getElementById(id) : null;
  }

  function maybeSaveThinkingLevel(target) {
    if (isRestoringThinkingLevel || !(target instanceof Element)) {
      return;
    }
    const radio = target.closest('gem-menu-item[role="menuitemradio"]');
    const submenu = radio && getThinkingSubmenu();
    if (!submenu?.contains(radio)) {
      return;
    }

    const level = radio.querySelector(".label")?.textContent?.trim();
    if (level && THINKING_LEVELS.has(level)) {
      localStorage.setItem(THINKING_LEVEL_KEY, level);
    }
  }

  function applyThinkingLevel(btn, targetLevel) {
    if (
      isRestoringThinkingLevel ||
      btn.getAttribute("aria-expanded") !== "false"
    ) {
      return;
    }
    isRestoringThinkingLevel = true;

    const switcher = btn.closest("bard-mode-switcher");
    const prevFocus =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    switcher?.setAttribute(RESTORING_ATTR, "");

    let done = false;
    function finish() {
      if (done) {
        return;
      }
      done = true;
      observer.disconnect();
      setTimeout(() => {
        switcher?.removeAttribute(RESTORING_ATTR);
        if (prevFocus?.isConnected && prevFocus !== btn) {
          prevFocus.focus({ preventScroll: true });
        }
        isRestoringThinkingLevel = false;
      }, 100);
    }

    function pickFromOpenMenu() {
      if (!(switcher || document).querySelector('gem-menu[role="menu"]')) {
        return false;
      }
      const submenu = getThinkingSubmenu();
      const radio =
        submenu &&
        [
          ...submenu.querySelectorAll('gem-menu-item[role="menuitemradio"]'),
        ].find(
          (el) =>
            el.querySelector(".label")?.textContent?.trim() === targetLevel
        );
      if (radio) {
        radio.click();
      } else {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Escape",
            code: "Escape",
            bubbles: true,
          })
        );
      }
      finish();
      return true;
    }

    const observer = new MutationObserver(() => {
      pickFromOpenMenu();
    });
    observer.observe(switcher || document.body, {
      childList: true,
      subtree: true,
    });

    btn.focus({ preventScroll: true });
    btn.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        bubbles: true,
      })
    );
    if (!pickFromOpenMenu()) {
      setTimeout(finish, 1500);
    }
  }

  function initThinkingRestore() {
    const saved = localStorage.getItem(THINKING_LEVEL_KEY);
    if (!saved || saved === "Low" || !THINKING_LEVELS.has(saved)) {
      return;
    }

    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      `bard-mode-switcher[${RESTORING_ATTR}] .cdk-overlay-popover { opacity: 0 !important; pointer-events: none !important; }`
    );
    document.adoptedStyleSheets.push(sheet);

    function tryRestore() {
      const btn = document.querySelector(MODE_PICKER_BTN);
      const label = btn?.getAttribute("aria-label");
      if (!btn || btn.disabled || !label) {
        return false;
      }
      if (!label.endsWith(` ${saved}`) && !label.endsWith(" Auto")) {
        applyThinkingLevel(btn, saved);
      }
      return true;
    }

    if (tryRestore()) {
      return;
    }
    const observer = new MutationObserver(() => {
      if (tryRestore()) {
        observer.disconnect();
      }
    });
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["aria-label", "disabled"],
    });
    setTimeout(() => observer.disconnect(), 10_000);
  }

  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Enter" || e.key === " ") {
        maybeSaveThinkingLevel(e.target);
      }

      const isModifier = e.metaKey || e.ctrlKey;
      if (!isModifier || e.altKey) {
        return;
      }

      const key = e.key?.toLowerCase();
      if (!e.shiftKey && (e.code === "KeyB" || key === "b")) {
        e.preventDefault();
        e.stopPropagation();
        setSidebar(!isSidebarExpanded());
      } else if (e.shiftKey && (e.code === "KeyJ" || key === "j")) {
        e.preventDefault();
        e.stopPropagation();
        toggleTempChat();
      }
    },
    true
  );

  document.addEventListener(
    "click",
    (e) => {
      maybeSaveThinkingLevel(e.target);
      if (isInternalToggle || !(e.target instanceof Element)) {
        return;
      }

      const btn = e.target.closest(TEMP_CHAT_BTN);
      if (!btn) {
        return;
      }
      const wasActive = isTempChatActive(btn);
      setTimeout(() => syncSidebarForTemp(wasActive), 0);
    },
    true
  );

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initThinkingRestore, {
      once: true,
    });
  } else {
    initThinkingRestore();
  }
})();
