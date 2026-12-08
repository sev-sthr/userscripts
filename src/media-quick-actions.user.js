// ==UserScript==
// @name         Image & Video Quick Actions
// @version      0.1.0
// @description  Instant keybinds to save (S), view (V), or Lens search (G) hovered full-res images and video frames.
// @match        https://*/*
// @noframes
// @require      https://raw.githubusercontent.com/qsniyg/maxurl/master/build/rules.js
// @require      https://raw.githubusercontent.com/qsniyg/maxurl/master/build/userscript_extr_min.user.js
// @grant        GM_openInTab
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @run-at       document-idle
// ==/UserScript==

(function () {
  "use strict";

  const KEY_DOWNLOAD = "s";
  const KEY_VIEW = "v";
  const KEY_LENS = "g";
  const REQUEST_TIMEOUT_MS = 25_000;
  const EDITABLE_TAGS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
  const MIME_EXT = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/avif": "avif",
    "image/bmp": "bmp",
    "image/svg+xml": "svg",
    "image/x-icon": "ico",
  };
  const NON_IMAGE_MIME_RE =
    /^(?:text\/|application\/(?:json|xml|xhtml|javascript))/i;
  const BG_URL_RE = /url\(\s*["']?([^"')]+)["']?\s*\)/;

  // Disable maxurl autonomous features (auto-redirect, hover popup, update checks)
  // so it acts strictly as an on-demand URL resolver.
  if (GM_getValue("imu_enabled") !== false) {
    GM_setValue("imu_enabled", false);
  }
  if (
    typeof $$IMU_EXPORT$$ === "function" &&
    $$IMU_EXPORT$$.internal?.settings
  ) {
    $$IMU_EXPORT$$.internal.settings.imu_enabled = false;
  }

  let mouseX = -1;
  let mouseY = -1;
  let inFlight = false;

  window.addEventListener(
    "pointermove",
    (e) => {
      mouseX = e.clientX;
      mouseY = e.clientY;
    },
    { passive: true, capture: true }
  );

  function isEditableNode(node) {
    return (
      node instanceof HTMLElement &&
      (EDITABLE_TAGS.has(node.tagName) || node.isContentEditable)
    );
  }

  function isEditing(event) {
    if (event.composedPath().some(isEditableNode)) {
      return true;
    }
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) {
      active = active.shadowRoot.activeElement;
    }
    return isEditableNode(active);
  }

  function isVisible(el) {
    const style = window.getComputedStyle(el);
    return (
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      Number.parseFloat(style.opacity) > 0
    );
  }

  function elementsAtCursor(root = document, seen = new Set()) {
    if (typeof root.elementsFromPoint !== "function") {
      return [];
    }
    const result = [];
    for (const el of root.elementsFromPoint(mouseX, mouseY)) {
      if (seen.has(el)) {
        continue;
      }
      seen.add(el);
      if (el.shadowRoot) {
        result.push(...elementsAtCursor(el.shadowRoot, seen));
      }
      result.push(el);
    }
    return result;
  }

  function videoPosterUrl(video) {
    if (video.poster) {
      return video.poster;
    }
    const root = video.getRootNode();
    const host = root instanceof ShadowRoot ? root.host : null;
    return host?.getAttribute("poster") || null;
  }

  function smallestContaining(
    selector,
    isReady,
    root = document,
    best = { node: null, area: Infinity }
  ) {
    for (const node of root.querySelectorAll(selector)) {
      if (!isReady(node) || !isVisible(node)) {
        continue;
      }
      const rect = node.getBoundingClientRect();
      if (
        rect.width <= 1 ||
        rect.height <= 1 ||
        mouseX < rect.left ||
        mouseX > rect.right ||
        mouseY < rect.top ||
        mouseY > rect.bottom
      ) {
        continue;
      }
      const area = rect.width * rect.height;
      if (area < best.area) {
        best.area = area;
        best.node = node;
      }
    }
    for (const el of root.querySelectorAll("*")) {
      if (el.shadowRoot) {
        smallestContaining(selector, isReady, el.shadowRoot, best);
      }
    }
    return best.node;
  }

  function isUsableImage(el) {
    return (
      el.tagName === "IMG" &&
      el.naturalWidth > 1 &&
      el.naturalHeight > 1 &&
      Boolean(el.currentSrc || el.src)
    );
  }

  function mediaFromLayers(layers) {
    let fallbackPoster = null;
    for (const el of layers) {
      if (el.tagName === "VIDEO" && isVisible(el)) {
        if (el.videoWidth > 0 && el.videoHeight > 0) {
          return {
            media: { kind: "video", video: el, poster: videoPosterUrl(el) },
            fallbackPoster,
          };
        }
        fallbackPoster ||= videoPosterUrl(el);
      } else if (isUsableImage(el) && isVisible(el)) {
        return {
          media: { kind: "image", src: el.currentSrc || el.src, element: el },
          fallbackPoster,
        };
      }
    }
    return { media: null, fallbackPoster };
  }

  function backgroundFromLayers(layers) {
    for (const el of layers) {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 16 || rect.height <= 16 || !isVisible(el)) {
        continue;
      }
      const match = BG_URL_RE.exec(window.getComputedStyle(el).backgroundImage);
      if (match?.[1] && !match[1].startsWith("data:image/svg+xml")) {
        return { kind: "image", src: match[1], element: el };
      }
    }
    return null;
  }

  function resolveHoveredMedia() {
    if (mouseX < 0 || mouseY < 0) {
      return null;
    }

    const layers = elementsAtCursor();
    const { media, fallbackPoster } = mediaFromLayers(layers);
    if (media) {
      return media;
    }

    const background = backgroundFromLayers(layers);
    if (background) {
      return background;
    }

    if (fallbackPoster) {
      return { kind: "image", src: fallbackPoster, element: null };
    }

    const video = smallestContaining(
      "video",
      (v) => v.videoWidth > 0 && v.videoHeight > 0
    );
    if (video) {
      return { kind: "video", video, poster: videoPosterUrl(video) };
    }

    const img = smallestContaining("img", isUsableImage);
    if (img) {
      return { kind: "image", src: img.currentSrc || img.src, element: img };
    }

    return null;
  }

  function captureVideoFrame(video) {
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);

    const cleanTitle = (document.title || "video")
      .replaceAll(/[^\w.-]/g, "_")
      .slice(0, 40);
    const filename = `${cleanTitle}_${Math.floor(video.currentTime || 0)}s.jpg`;

    return new Promise((resolve, reject) => {
      try {
        canvas.toBlob(
          (blob) => {
            if (!blob) {
              reject(new Error("Canvas frame export failed"));
              return;
            }
            resolve({ blob, filename });
          },
          "image/jpeg",
          0.95
        );
      } catch (error) {
        reject(error);
      }
    });
  }

  function resolveMaxCandidates(src, element) {
    if (/^(?:blob|data):/i.test(src)) {
      return Promise.resolve([
        { url: src, suggestedFilename: null, headers: null, badIf: null },
      ]);
    }

    const maximage =
      typeof $$IMU_EXPORT$$ === "function" ? $$IMU_EXPORT$$ : null;
    if (!maximage) {
      return Promise.resolve([
        { url: src, suggestedFilename: null, headers: null, badIf: null },
      ]);
    }

    return new Promise((resolve) => {
      const seen = new Set();
      let done = false;
      const finalize = (items) => {
        if (done) {
          return;
        }
        done = true;
        clearTimeout(timer);
        if (!seen.has(src)) {
          items.push({
            url: src,
            suggestedFilename: null,
            headers: null,
            badIf: null,
          });
        }
        resolve(items);
      };
      const timer = setTimeout(() => finalize([]), 10_000);

      try {
        maximage(src, {
          fill_object: true,
          iterations: 20,
          exclude_videos: true,
          host_url: window.location.href,
          document,
          window,
          element,
          cb: (res) => {
            const candidates = [];
            if (Array.isArray(res)) {
              for (const item of res) {
                if (!item || item.fake || item.bad || item.video) {
                  continue;
                }
                const url = Array.isArray(item.url) ? item.url[0] : item.url;
                if (typeof url !== "string" || !url || seen.has(url)) {
                  continue;
                }
                seen.add(url);
                candidates.push({
                  url,
                  suggestedFilename: item.filename || null,
                  headers: item.headers || null,
                  badIf: item.bad_if || null,
                });
              }
            }
            finalize(candidates);
          },
        });
      } catch {
        finalize([]);
      }
    });
  }

  function buildRequestHeaders(candidateHeaders) {
    const headers = { Accept: "*/*" };
    if (!candidateHeaders) {
      return headers;
    }
    for (const [key, value] of Object.entries(candidateHeaders)) {
      if (value === null || value === "") {
        if (key.toLowerCase() === "referer") {
          headers.Referer = "";
        }
      } else if (value !== undefined) {
        headers[key] = String(value);
      }
    }
    return headers;
  }

  function parseResponseContentType(responseHeaders) {
    const match = /^content-type:\s*([^\r\n;]+)/im.exec(responseHeaders || "");
    return match ? match[1].trim().toLowerCase() : "";
  }

  function dataUrlToBlob(url) {
    const comma = url.indexOf(",");
    const header = url.slice(5, comma);
    const body = url.slice(comma + 1);
    const mimeType = (header.split(";")[0] || "application/octet-stream")
      .trim()
      .toLowerCase();
    if (/;base64$/i.test(header)) {
      const binary = atob(body);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.codePointAt(i);
      }
      return { blob: new Blob([bytes], { type: mimeType }), mimeType };
    }
    return {
      blob: new Blob([decodeURIComponent(body)], { type: mimeType }),
      mimeType,
    };
  }

  async function fetchImageBlob(candidate) {
    if (/^data:/i.test(candidate.url)) {
      return dataUrlToBlob(candidate.url);
    }
    if (/^blob:/i.test(candidate.url)) {
      const response = await fetch(candidate.url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const blob = await response.blob();
      return { blob, mimeType: blob.type };
    }

    const maximage =
      typeof $$IMU_EXPORT$$ === "function" ? $$IMU_EXPORT$$ : null;
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: "GET",
        url: candidate.url,
        responseType: "blob",
        timeout: REQUEST_TIMEOUT_MS,
        headers: buildRequestHeaders(candidate.headers),
        onload: (res) => {
          if (
            res.status < 200 ||
            res.status >= 300 ||
            !res.response ||
            res.response.size === 0
          ) {
            reject(new Error(`HTTP ${res.status}`));
            return;
          }
          const mimeType = (
            res.response.type || parseResponseContentType(res.responseHeaders)
          )
            .split(";")[0]
            .trim()
            .toLowerCase();
          if (NON_IMAGE_MIME_RE.test(mimeType)) {
            reject(new Error(`Unexpected content-type: ${mimeType}`));
            return;
          }
          if (
            candidate.badIf?.length > 0 &&
            typeof maximage?.check_bad_if === "function" &&
            maximage.check_bad_if(candidate.badIf, res)
          ) {
            reject(new Error("Matched maxurl bad_if rule"));
            return;
          }
          resolve({ blob: res.response, mimeType });
        },
        onerror: reject,
        ontimeout: () => reject(new Error("Image fetch timed out")),
      });
    });
  }

  async function fetchBestCandidate(candidates, index = 0) {
    const item = candidates[index];
    if (!item) {
      throw new Error("No downloadable media candidate");
    }
    try {
      const res = await fetchImageBlob(item);
      return {
        ...res,
        targetUrl: item.url,
        suggestedFilename: item.suggestedFilename,
      };
    } catch (error) {
      if (index + 1 < candidates.length) {
        return fetchBestCandidate(candidates, index + 1);
      }
      throw error;
    }
  }

  function sanitizeFilename(name) {
    return name.replaceAll(/[\\/:*?"<>|]/g, "_").trim();
  }

  function extensionFromMime(mimeType) {
    const clean = (mimeType || "").split(";")[0].trim().toLowerCase();
    if (MIME_EXT[clean]) {
      return MIME_EXT[clean];
    }
    const sub = clean.split("/")[1];
    return sub && /^[a-z0-9]+$/.test(sub) ? sub : "jpg";
  }

  function deriveFilename(url, mimeType, suggestedFilename) {
    const ext = extensionFromMime(mimeType);
    if (suggestedFilename?.trim()) {
      const clean = sanitizeFilename(suggestedFilename);
      return clean.includes(".") ? clean : `${clean}.${ext}`;
    }

    try {
      const pathname = new URL(url).pathname;
      const rawBase = pathname.slice(pathname.lastIndexOf("/") + 1);
      let decoded = rawBase;
      try {
        decoded = decodeURIComponent(rawBase);
      } catch {
        // Keep raw basename when percent-encoding is malformed.
      }
      const base = sanitizeFilename(decoded);
      if (!base) {
        return `image.${ext}`;
      }
      return base.includes(".") ? base : `${base}.${ext}`;
    } catch {
      return `image.${ext}`;
    }
  }

  async function convertForLens(blob, filename) {
    if (
      blob.type !== "image/gif" &&
      blob.type !== "image/svg+xml" &&
      !/\.(?:gif|svg)$/i.test(filename)
    ) {
      return { blob, filename };
    }
    const url = URL.createObjectURL(blob);
    try {
      const img = new Image();
      await new Promise((resolve, reject) => {
        img.onload = resolve;
        img.onerror = reject;
        img.src = url;
      });
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth || 512;
      canvas.height = img.naturalHeight || 512;
      canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
      const jpeg = await new Promise((resolve, reject) => {
        canvas.toBlob(
          (out) =>
            out ? resolve(out) : reject(new Error("Canvas conversion failed")),
          "image/jpeg",
          0.95
        );
      });
      return {
        blob: jpeg,
        filename: `${filename.replace(/\.[^.]+$/, "")}.jpg`,
      };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  function uploadToGoogleLens(blob, filename) {
    return new Promise((resolve, reject) => {
      const formData = new FormData();
      formData.append("encoded_image", blob, filename);

      let settled = false;
      const done = (fn, value) => {
        if (settled) {
          return;
        }
        settled = true;
        fn(value);
      };

      const req = GM_xmlhttpRequest({
        method: "POST",
        url: `https://lens.google.com/v3/upload?ep=gsbubb&st=${Date.now()}`,
        data: formData,
        timeout: REQUEST_TIMEOUT_MS,
        onreadystatechange: (res) => {
          if (res.readyState >= 2 && res.finalUrl?.includes("/search?")) {
            done(resolve, res.finalUrl);
            req?.abort?.();
          }
        },
        onload: (res) => {
          if (res.finalUrl?.includes("/search?")) {
            done(resolve, res.finalUrl);
          } else {
            done(reject, new Error(`Lens upload failed (${res.status})`));
          }
        },
        onerror: (error) => done(reject, error),
        ontimeout: () => done(reject, new Error("Lens upload timed out")),
      });
    });
  }

  async function resolveMediaPayload(media) {
    if (media.kind === "video") {
      try {
        return await captureVideoFrame(media.video);
      } catch (error) {
        if (!media.poster) {
          throw error;
        }
        return resolveMediaPayload({
          kind: "image",
          src: media.poster,
          element: null,
        });
      }
    }

    const candidates = await resolveMaxCandidates(media.src, media.element);
    const { blob, mimeType, targetUrl, suggestedFilename } =
      await fetchBestCandidate(candidates);
    return {
      blob,
      filename: deriveFilename(targetUrl, mimeType, suggestedFilename),
    };
  }

  async function runAction(key, media) {
    inFlight = true;
    try {
      const { blob, filename } = await resolveMediaPayload(media);

      if (key === KEY_DOWNLOAD) {
        const blobUrl = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = blobUrl;
        a.download = filename;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 15_000);
      } else if (key === KEY_VIEW) {
        const blobUrl = URL.createObjectURL(blob);
        GM_openInTab(blobUrl, { active: true, insert: true });
      } else if (key === KEY_LENS) {
        const lensPayload = await convertForLens(blob, filename);
        const lensUrl = await uploadToGoogleLens(
          lensPayload.blob,
          lensPayload.filename
        );
        GM_openInTab(lensUrl, { active: true, insert: true });
      }
    } finally {
      inFlight = false;
    }
  }

  window.addEventListener(
    "keydown",
    (e) => {
      if (
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.shiftKey ||
        e.repeat ||
        e.isComposing
      ) {
        return;
      }
      if (inFlight || isEditing(e)) {
        return;
      }

      const key = e.key.toLowerCase();
      if (key !== KEY_DOWNLOAD && key !== KEY_VIEW && key !== KEY_LENS) {
        return;
      }

      const media = resolveHoveredMedia();
      if (!media) {
        return;
      }

      e.preventDefault();
      e.stopPropagation();
      void runAction(key, media).catch(() => {});
    },
    true
  );
})();
