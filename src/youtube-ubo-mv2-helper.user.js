// ==UserScript==
// @name        YouTube uBO MV2 Helper
// @version     0.1.0
// @description Neutralizes YouTube's early window.fetch lock script on Chromium MV2 so uBlock Origin scriptlets can hook fetch.
// @match       https://www.youtube.com/*
// @grant       none
// @run-at      document-start
// @inject-into page
// ==/UserScript==

/*
 * Based on this Chromium MV2 workaround:
 * github.com/uBlockOrigin/uAssets/issues/30157#issuecomment-3328105361
 *
 * Required Violentmonkey config:
 * - Enable: Settings > Advanced > "Synchronous page mode".
 * - Keep `@run-at document-start` and `@inject-into page`.
 * - Limitation: Synchronous page mode relies on cookies, so it will not work in
 *   Incognito mode or if cookies are disabled on youtube.com.
 *
 * Why this exists:
 * - YouTube A/B-tests an early inline <script> ("bc-def") containing
 *   `window,"fetch"` that locks `window.fetch` (`configurable: false,
 *   writable: false`) before uBO's MV2 scriptlets (`json-prune-fetch-response`,
 *   `trusted-rpfr`) can proxy it, causing ads to leak.
 * - Firefox strips that script from the raw HTML before parsing via
 *   `webRequest.filterResponseData` (`##^script` / `replace=`), which Chromium
 *   and Helium do not implement yet (imputnet/helium#3007).
 * - uBO MV2 injects scriptlets asynchronously and can lose the race and
 *   maintainers no longer prioritize Chromium MV2 (uAssets#30157#issuecomment-7374386223).
 * - uBO Lite (MV3) uses declarative MAIN-world `document_start` registration.
 *
 * Related:
 * - Cold browser startup in Helium can restore tabs before MV2 extensions finish
 *   initializing (imputnet/helium#1199), leaving uBO scriptlets absent on those
 *   tabs until a single reload. Normal tab hibernation/discard wakes are fine.
 * - SponsorBlock also wraps `window.fetch` on YouTube, but chains cleanly with
 *   uBO's `fetch` Proxy in both load orders once `ytInitialPlayerResponse` traps
 *   are preserved.
 * - Enable `uBlock filters - Experimental` in uBO for fake buffering retries and
 *   the "Experiencing interruptions?" toast filter.
 */

(function () {
  "use strict";

  const textContentFactory = (() => {
    const out = { createScript: (s) => s };
    const { trustedTypes: tt } = self;
    if (
      tt instanceof Object &&
      typeof tt.getPropertyType === "function" &&
      tt.getPropertyType("script", "textContent") === "TrustedScript"
    ) {
      return tt.createPolicy("yt-ubo-mv2-helper", out);
    }
    return out;
  })();

  const handleMutations = (mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (
          node.nodeName === "SCRIPT" &&
          node.textContent?.includes('window,"fetch"')
        ) {
          node.textContent = textContentFactory.createScript("");
        }
      }
    }
  };

  const observer = new MutationObserver(handleMutations);
  observer.observe(document, {
    childList: true,
    subtree: true,
  });

  document.addEventListener(
    "DOMContentLoaded",
    () => {
      observer.disconnect();
    },
    { once: true }
  );
})();
