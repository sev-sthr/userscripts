// ==UserScript==
// @name         Leave My Binds Alone
// @version      0.1.0
// @description  Stops sites hijacking your browser binds and the two-finger back and forward gesture.
// @match        *://*/*
// @grant        none
// @run-at       document-start
// ==/UserScript==

(function () {
  "use strict";

  // Combos the browser owns (cmd is metaKey here); add more as sites eat them.
  const SHORTCUTS = [
    { code: "KeyD", meta: true, shift: true },
    { code: "ArrowUp", meta: true, shift: true },
    { code: "ArrowDown", meta: true, shift: true },
  ];

  // High specificity (3, 0, 0) via negated dummy IDs so site !important rules lose.
  const SWIPE_CSS =
    ":not(#__lmb_a):not(#__lmb_b):not(#__lmb_c) { overscroll-behavior-x: auto !important; }";
  const blockedCodes = new Set();

  function isChord(event, shortcut) {
    return (
      event.code === shortcut.code &&
      event.metaKey === Boolean(shortcut.meta) &&
      event.shiftKey === Boolean(shortcut.shift) &&
      event.ctrlKey === Boolean(shortcut.ctrl) &&
      event.altKey === Boolean(shortcut.alt)
    );
  }

  function handleKey(event) {
    const matched = SHORTCUTS.some((shortcut) => isChord(event, shortcut));
    if (event.type === "keydown") {
      if (matched) {
        blockedCodes.add(event.code);
        event.stopImmediatePropagation();
      }
    } else if (blockedCodes.delete(event.code) || matched) {
      event.stopImmediatePropagation();
    }
  }

  function isPanAppTarget(event) {
    return event
      .composedPath()
      .some(
        (node) =>
          node instanceof Element &&
          (node.tagName === "CANVAS" ||
            node.getAttribute("role") === "application")
      );
  }

  function handleWheel(event) {
    if (
      event.ctrlKey ||
      Math.abs(event.deltaX) <= Math.abs(event.deltaY) ||
      isPanAppTarget(event)
    ) {
      return;
    }
    event.stopImmediatePropagation();
  }

  for (const type of ["keydown", "keyup"]) {
    window.addEventListener(type, handleKey, true);
  }
  window.addEventListener("blur", () => {
    blockedCodes.clear();
  });
  window.addEventListener("wheel", handleWheel, {
    capture: true,
    passive: true,
  });

  if (document instanceof HTMLDocument) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(SWIPE_CSS);
    document.adoptedStyleSheets.push(sheet);
  }
})();
