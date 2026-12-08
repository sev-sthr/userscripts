// ==UserScript==
// @name        YouTube Transcript Shortcuts
// @version     0.1.0
// @description Adds keyboard shortcuts to toggle YouTube transcript and copy video transcript.
// @match       https://www.youtube.com/*
// @grant       GM_setClipboard
// @run-at      document-start
// ==/UserScript==

(function () {
  "use strict";

  const CONFIG = {
    toggleShortcut: "Alt+Y",
    copyShortcut: "Alt+Shift+Y",
    autoCloseAfterCopy: true,
    sentencesPerParagraph: 4,
    segmentsPerParagraph: 8,
  };

  const PANEL_SELECTOR = "ytd-engagement-panel-section-list-renderer";
  const SEGMENT_SELECTOR =
    "transcript-segment-view-model, ytd-transcript-segment-renderer";
  const TRANSCRIPT_TARGET_IDS = new Set([
    "PAmodern_transcript_view",
    "engagement-panel-searchable-transcript",
  ]);

  let copying = false;

  function parseShortcut(combo) {
    const parts = combo
      .toLowerCase()
      .split("+")
      .map((p) => p.trim())
      .filter(Boolean);
    const key = parts.pop() ?? "";
    const mods = new Set(parts);
    return {
      key,
      alt: mods.has("alt") || mods.has("option"),
      ctrl: mods.has("ctrl") || mods.has("control"),
      meta: mods.has("meta") || mods.has("cmd") || mods.has("command"),
      shift: mods.has("shift"),
    };
  }

  function matchesShortcut(e, sc) {
    if (
      e.altKey !== sc.alt ||
      e.ctrlKey !== sc.ctrl ||
      e.metaKey !== sc.meta ||
      e.shiftKey !== sc.shift
    ) {
      return false;
    }
    const code = e.code?.toLowerCase() ?? "";
    const key = e.key?.toLowerCase() ?? "";
    if (/^[a-z]$/.test(sc.key)) {
      return code === `key${sc.key}` || key === sc.key;
    }
    if (/^\d$/.test(sc.key)) {
      return code === `digit${sc.key}` || key === sc.key;
    }
    return code === sc.key || key === sc.key;
  }

  const TOGGLE_BIND = parseShortcut(CONFIG.toggleShortcut);
  const COPY_BIND = parseShortcut(CONFIG.copyShortcut);

  function getTab(panel, name) {
    return (
      Array.from(
        panel.querySelectorAll('button[role="tab"], chip-shape button')
      ).find((btn) => btn.textContent?.trim() === name) ?? null
    );
  }

  function isTranscriptPanel(panel) {
    if (!panel) {
      return false;
    }
    if (TRANSCRIPT_TARGET_IDS.has(panel.getAttribute("target-id") ?? "")) {
      return true;
    }
    if (
      panel.querySelector("#title-text")?.textContent?.trim() === "Transcript"
    ) {
      return true;
    }
    return Boolean(
      getTab(panel, "Transcript") || panel.querySelector(SEGMENT_SELECTOR)
    );
  }

  function getExpandedTranscriptPanel() {
    const panels = document.querySelectorAll(
      `${PANEL_SELECTOR}[visibility="ENGAGEMENT_PANEL_VISIBILITY_EXPANDED"]`
    );
    return Array.from(panels).find(isTranscriptPanel) ?? null;
  }

  function selectTranscriptTab(panel) {
    const tab = panel ? getTab(panel, "Transcript") : null;
    if (tab && tab.getAttribute("aria-selected") !== "true") {
      tab.click();
      return true;
    }
    return false;
  }

  function openTranscriptPanel() {
    const btn = document.querySelector(
      'ytd-video-description-transcript-section-renderer button, button[aria-label="Show transcript"]'
    );
    if (!btn) {
      return false;
    }
    btn.click();
    return true;
  }

  function showToast(message) {
    const app = document.querySelector("ytd-app");
    if (!app) {
      return;
    }
    app.dispatchEvent(
      new CustomEvent("yt-action", {
        bubbles: true,
        detail: {
          actionName: "yt-open-popup-action",
          args: [
            {
              openPopupAction: {
                popup: {
                  notificationActionRenderer: {
                    responseText: { simpleText: message },
                  },
                },
                popupType: "TOAST",
              },
            },
            app,
          ],
          optionalAction: false,
          returnValue: [],
        },
      })
    );
  }

  function closePanel(panel) {
    const closeBtn = panel.querySelector("#visibility-button button");
    if (closeBtn) {
      closeBtn.click();
    } else {
      panel.setAttribute("visibility", "ENGAGEMENT_PANEL_VISIBILITY_HIDDEN");
    }
  }

  function waitFor(predicate, timeoutMs = 4000) {
    const initial = predicate();
    if (initial) {
      return Promise.resolve(initial);
    }

    return new Promise((resolve) => {
      const finish = (value) => {
        clearTimeout(timer);
        observer.disconnect();
        resolve(value);
      };
      const observer = new MutationObserver(() => {
        const result = predicate();
        if (result) {
          finish(result);
        }
      });
      const timer = setTimeout(() => finish(predicate()), timeoutMs);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["visibility", "aria-selected"],
      });
    });
  }

  function chunk(items, size) {
    const groups = [];
    for (let i = 0; i < items.length; i += size) {
      groups.push(items.slice(i, i + size).join(" "));
    }
    return groups.join("\n\n");
  }

  function formatParagraphs(lines) {
    if (!lines.length) {
      return "";
    }
    const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });
    const sentences = Array.from(segmenter.segment(lines.join(" ")), (s) =>
      s.segment.trim()
    ).filter(Boolean);
    return sentences.length > 2
      ? chunk(sentences, CONFIG.sentencesPerParagraph)
      : chunk(lines, CONFIG.segmentsPerParagraph);
  }

  async function openAndWait() {
    if (!openTranscriptPanel()) {
      return null;
    }
    const panel = await waitFor(getExpandedTranscriptPanel, 3000);
    selectTranscriptTab(panel);
    return panel;
  }

  async function toggleTranscript() {
    const openPanel = getExpandedTranscriptPanel();
    if (openPanel) {
      if (!selectTranscriptTab(openPanel)) {
        closePanel(openPanel);
      }
      return;
    }
    await openAndWait();
  }

  async function copyTranscript() {
    if (copying) {
      return;
    }
    copying = true;
    const initialPanel = getExpandedTranscriptPanel();

    try {
      const panel = initialPanel ?? (await openAndWait());
      if (!panel) {
        return;
      }
      selectTranscriptTab(panel);

      const segments = await waitFor(() => {
        const active = getExpandedTranscriptPanel();
        const items = active ? active.querySelectorAll(SEGMENT_SELECTOR) : [];
        return items.length ? items : null;
      }, 7000);
      if (!segments?.length) {
        return;
      }

      const lines = Array.from(segments, (seg) =>
        (
          seg.querySelector('span[role="text"], .segment-text')?.textContent ??
          ""
        )
          .replaceAll(/\s+/g, " ")
          .trim()
      ).filter(Boolean);
      const text = formatParagraphs(lines);
      if (text) {
        GM_setClipboard(text, "text/plain");
        showToast("Transcript copied to clipboard");
      }
    } finally {
      if (CONFIG.autoCloseAfterCopy && !initialPanel) {
        const active = getExpandedTranscriptPanel();
        if (active) {
          closePanel(active);
        }
      }
      copying = false;
    }
  }

  function handleKeydown(e) {
    if (location.pathname !== "/watch") {
      return;
    }
    if (
      e.target instanceof HTMLElement &&
      (["INPUT", "TEXTAREA"].includes(e.target.tagName) ||
        e.target.isContentEditable)
    ) {
      return;
    }
    if (matchesShortcut(e, COPY_BIND)) {
      e.preventDefault();
      void copyTranscript();
    } else if (matchesShortcut(e, TOGGLE_BIND)) {
      e.preventDefault();
      void toggleTranscript();
    }
  }

  window.addEventListener("keydown", handleKeydown, true);
})();
