// ==UserScript==
// @name         GitHub Image Preview
// @version      0.1.0
// @description  Preview GitHub Markdown images in-page instead of opening a new tab.
// @match        https://github.com/*
// @match        https://gist.github.com/*
// @noframes
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  "use strict";

  const STYLE_ID = "gh-img-preview-style";
  const DIALOG_ID = "gh-img-preview";
  const MIN_SIZE_PX = 32;
  const GH_IMAGE_URL_RE =
    /^https:\/\/(?:github\.com\/user-attachments\/assets\/|github\.com\/[^/]+\/[^/]+\/assets\/\d+\/|github\.com\/[^/]+\/[^/]+\/raw\/|(?:private-user-images|user-images|camo|raw)\.githubusercontent\.com\/)/;

  const STYLES = `
    #${DIALOG_ID}, #${DIALOG_ID}:focus {
      width: 100vw; height: 100vh; max-width: none; max-height: none;
      margin: 0; padding: 0; border: 0; outline: none; background: transparent;
    }
    #${DIALOG_ID}[open] { display: flex; align-items: center; justify-content: center; }
    #${DIALOG_ID}::backdrop { background: rgba(0, 0, 0, 0.82); backdrop-filter: blur(2px); }
    #${DIALOG_ID} img {
      max-width: 88vw; max-height: 86vh; object-fit: contain; border-radius: 6px;
      background: var(--bgColor-default, #0d1117);
      box-shadow: 0 12px 48px rgba(0, 0, 0, 0.6); cursor: zoom-in; user-select: none;
    }
    #${DIALOG_ID}.is-zoomed[open] {
      display: block; overflow: auto; text-align: center; padding: 24px; box-sizing: border-box;
    }
    #${DIALOG_ID}.is-zoomed img { max-width: none; max-height: none; cursor: zoom-out; }
  `;

  let gallery = [];
  let activeIndex = -1;

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) {
      return;
    }
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = STYLES;
    document.head.append(style);
  }

  function isLightboxImage(img) {
    if (!(img instanceof HTMLImageElement)) {
      return null;
    }
    const link = img.closest("a");
    if (!link || link.target !== "_blank" || !link.closest(".markdown-body")) {
      return null;
    }
    const rect = img.getBoundingClientRect();
    if (rect.width <= MIN_SIZE_PX || rect.height <= MIN_SIZE_PX) {
      return null;
    }
    const src = img.currentSrc || img.src;
    if (!src) {
      return null;
    }
    const href = link.href;
    if (href !== src && href !== img.src && !GH_IMAGE_URL_RE.test(href)) {
      return null;
    }
    return { alt: img.alt || "", src };
  }

  function findClickTarget(event) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      !(event.target instanceof Element)
    ) {
      return null;
    }
    const img = event.target.closest(".markdown-body img");
    if (!img) {
      return null;
    }
    const item = isLightboxImage(img);
    return item ? { img, item } : null;
  }

  function collectGallery(img) {
    const scope = img.closest(".markdown-body");
    if (!scope) {
      return { index: 0, items: [] };
    }
    const items = [];
    let index = 0;
    for (const candidate of scope.querySelectorAll("img")) {
      const entry = isLightboxImage(candidate);
      if (!entry) {
        continue;
      }
      if (candidate === img) {
        index = items.length;
      }
      items.push(entry);
    }
    return { index, items };
  }

  function createDialog() {
    ensureStyles();
    const preview = document.createElement("img");
    const dialog = document.createElement("dialog");
    dialog.id = DIALOG_ID;
    dialog.tabIndex = -1;
    dialog.append(preview);

    dialog.addEventListener("click", (event) => {
      if (event.target === preview) {
        dialog.classList.toggle("is-zoomed");
        return;
      }
      dialog.close();
    });

    dialog.addEventListener("keydown", (event) => {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        stepGallery(dialog, -1);
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        stepGallery(dialog, 1);
      }
    });

    dialog.addEventListener("close", () => {
      dialog.classList.remove("is-zoomed");
      gallery = [];
      activeIndex = -1;
    });

    document.body.append(dialog);
    return dialog;
  }

  function getDialog() {
    const existing = document.getElementById(DIALOG_ID);
    return existing instanceof HTMLDialogElement ? existing : createDialog();
  }

  function renderSlide(dialog, index) {
    const item = gallery[index];
    if (!item) {
      return;
    }
    activeIndex = index;
    dialog.classList.remove("is-zoomed");

    const preview = dialog.querySelector("img");
    preview.src = item.src;
    preview.alt = item.alt;
  }

  function stepGallery(dialog, delta) {
    if (gallery.length < 2) {
      return;
    }
    const nextIndex = (activeIndex + delta + gallery.length) % gallery.length;
    renderSlide(dialog, nextIndex);
  }

  function openLightbox(img, fallbackItem) {
    const collected = collectGallery(img);
    gallery = collected.items.length > 0 ? collected.items : [fallbackItem];
    const index = collected.items.length > 0 ? collected.index : 0;

    const dialog = getDialog();
    renderSlide(dialog, index);
    if (!dialog.open) {
      dialog.showModal();
      dialog.focus({ preventScroll: true });
    }
  }

  document.addEventListener(
    "click",
    (event) => {
      const target = findClickTarget(event);
      if (!target) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      openLightbox(target.img, target.item);
    },
    true
  );
})();
