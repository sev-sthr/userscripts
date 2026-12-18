// ==UserScript==
// @name        Gemini Tweaks
// @version     0.1.0
// @description Shortcuts, thinking level persistence, and Run Command auto-allow for Gemini.
// @match       https://gemini.google.com/*
// @grant       none
// @run-at      document-start
// ==/UserScript==

(function () {
  "use strict";

  const TEMP_CHAT_BTN = '[data-test-id="temp-chat-button-container"] button';
  const CONVO_MENU_BTN =
    'conversation-actions-icon button[aria-label="Open menu for conversation actions."]';
  const DELETE_CONVO_ITEM = 'gem-menu-item[data-test-id="delete-button"]';
  const DELETE_CONFIRM_BTN = "mat-dialog-container mat-dialog-actions button";
  const MODE_PICKER_BTN = '[data-test-id="bard-mode-menu-button"]';
  const CONFIRMATION_CARD = "remy-confirmation-card-v2";
  const CONFIRMATION_TITLE =
    '[data-test-id="gem-banner-title-slot"] h3.header-text';
  const CONFIRMATION_ALLOW_BTN = "gem-button.primary-button button";
  const THINKING_LEVEL_KEY = "gemini-tweaks:thinking-level";
  const THINKING_LEVELS = new Set(["Low", "Medium", "High"]);
  const RESTORING_ATTR = "data-gemini-tweaks-restoring";

  let wasSidebarExpandedBeforeTemp = false;
  let isInternalToggle = false;
  let isRestoringThinkingLevel = false;

  function isEnabled(btn) {
    return Boolean(
      btn && !btn.disabled && btn.getAttribute("aria-disabled") !== "true"
    );
  }

  function waitFor(fn, timeoutMs = 2000, root = document.body) {
    if (fn()) {
      return;
    }
    const observer = new MutationObserver(() => {
      if (fn()) {
        observer.disconnect();
      }
    });
    observer.observe(root, { childList: true, subtree: true });
    setTimeout(() => observer.disconnect(), timeoutMs);
  }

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
      newChatLink.click();
      waitFor(
        () => {
          const tempBtn = document.querySelector(TEMP_CHAT_BTN);
          if (!tempBtn) {
            return false;
          }
          clickInternal(tempBtn);
          return true;
        },
        5000,
        document.documentElement
      );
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

  function focusDeleteConfirm() {
    const btn = [...document.querySelectorAll(DELETE_CONFIRM_BTN)].find(
      (el) => el.textContent?.trim() === "Delete"
    );
    if (!btn) {
      return false;
    }
    const dialog = btn.closest("mat-dialog-container");
    const focusBtn = () => {
      if (btn.isConnected) {
        btn.focus();
      }
    };
    dialog?.addEventListener(
      "focusin",
      (e) => {
        if (e.target === dialog) {
          queueMicrotask(focusBtn);
        }
      },
      { signal: AbortSignal.timeout(2000) }
    );
    queueMicrotask(focusBtn);
    return true;
  }

  function openDeleteConversationModal() {
    const btn = document.querySelector(CONVO_MENU_BTN);
    if (!btn || btn.disabled) {
      return;
    }
    const trigger = btn.closest("gem-icon-button");
    const clickDelete = () => {
      const id =
        btn.getAttribute("aria-controls") ||
        trigger?.getAttribute("aria-controls");
      const item =
        id && document.getElementById(id)?.querySelector(DELETE_CONVO_ITEM);
      if (!item) {
        return false;
      }
      item.click();
      waitFor(focusDeleteConfirm);
      return true;
    };
    if (!clickDelete()) {
      btn.click();
      waitFor(clickDelete);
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

  function initRunCommandAutoAllow() {
    const clicked = new WeakSet();
    const scan = () => {
      for (const card of document.querySelectorAll(CONFIRMATION_CARD)) {
        const title = card
          .querySelector(CONFIRMATION_TITLE)
          ?.textContent?.trim();
        const btn = card.querySelector(CONFIRMATION_ALLOW_BTN);
        if (
          title !== "Run Command" ||
          !isEnabled(btn) ||
          clicked.has(btn) ||
          btn.textContent?.trim() !== "Allow"
        ) {
          continue;
        }
        clicked.add(btn);
        setTimeout(() => {
          if (btn.isConnected && isEnabled(btn)) {
            btn.click();
          }
        }, 0);
      }
    };

    scan();
    new MutationObserver(scan).observe(document.documentElement, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled", "aria-disabled"],
    });
  }

  function init() {
    initThinkingRestore();
    initRunCommandAutoAllow();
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
      } else if (
        e.shiftKey &&
        (e.code === "Backspace" || key === "backspace")
      ) {
        e.preventDefault();
        e.stopPropagation();
        openDeleteConversationModal();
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
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
