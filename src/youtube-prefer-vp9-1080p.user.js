// ==UserScript==
// @name        YouTube Prefer VP9 & 1080p
// @version     0.1.0
// @description Selects up to 1080p on YouTube and prefers VP9, falling back to H.264 then AV1.
// @match       https://www.youtube.com/*
// @match       https://www.youtube-nocookie.com/embed/*
// @grant       none
// @run-at      document-start
// ==/UserScript==

(function () {
  "use strict";

  const QUALITIES = ["hd1080", "hd720", "large", "medium", "small", "tiny"];
  const CODEC_ORDER = [/vp0?9/i, /avc/i, /av01/i];

  function codecRank(mimeType) {
    const idx = CODEC_ORDER.findIndex((re) => re.test(mimeType));
    return idx === -1 ? CODEC_ORDER.length : idx;
  }

  function filterFormats(formats) {
    const videos = formats.filter((f) => f?.mimeType?.startsWith("video/"));
    const target = QUALITIES.find((q) => videos.some((f) => f.quality === q));
    if (!target) {
      return formats;
    }

    const preferred = Math.min(
      ...videos
        .filter((f) => f.quality === target)
        .map((f) => codecRank(f.mimeType))
    );
    const rankOf = (mime) => {
      const rank = codecRank(mime);
      return rank === preferred ? -1 : rank;
    };

    const best = new Map();
    for (const f of videos) {
      const key = f.qualityLabel || f.quality || "";
      const rank = rankOf(f.mimeType);
      if (rank < (best.get(key) ?? Number.POSITIVE_INFINITY)) {
        best.set(key, rank);
      }
    }

    return formats.filter(
      (f) =>
        !f?.mimeType?.startsWith("video/") ||
        rankOf(f.mimeType) === best.get(f.qualityLabel || f.quality || "")
    );
  }

  const MAX_CACHED_VIDEOS = 20;
  const origFormatsByVideo = new Map();

  function rememberOrigFormats(videoId, formats) {
    if (!videoId) {
      return formats;
    }
    const prev = origFormatsByVideo.get(videoId);
    if (prev && formats.length < prev.length) {
      return prev;
    }
    origFormatsByVideo.delete(videoId);
    origFormatsByVideo.set(videoId, formats);
    if (origFormatsByVideo.size > MAX_CACHED_VIDEOS) {
      origFormatsByVideo.delete(origFormatsByVideo.keys().next().value);
    }
    return formats;
  }

  function patchResponse(data) {
    const formats = data?.streamingData?.adaptiveFormats;
    if (Array.isArray(formats)) {
      const origFormats = rememberOrigFormats(
        data.videoDetails?.videoId,
        formats
      );
      if (!Object.hasOwn(data.streamingData, "__origAdaptiveFormats")) {
        Object.defineProperty(data.streamingData, "__origAdaptiveFormats", {
          configurable: true,
          value: origFormats,
        });
      }
      data.streamingData.adaptiveFormats = filterFormats(formats);
    }
    return data;
  }

  const prevDesc = Object.getOwnPropertyDescriptor(
    window,
    "ytInitialPlayerResponse"
  );
  let initialResponse = patchResponse(
    prevDesc?.get ? prevDesc.get.call(window) : prevDesc?.value
  );
  if (!prevDesc || prevDesc.configurable) {
    Object.defineProperty(window, "ytInitialPlayerResponse", {
      configurable: true,
      get() {
        return prevDesc?.get ? prevDesc.get.call(this) : initialResponse;
      },
      set(value) {
        const patched = patchResponse(value);
        if (prevDesc?.set) {
          prevDesc.set.call(this, patched);
        } else {
          initialResponse = patched;
        }
      },
    });
  }

  const origParse = JSON.parse;
  JSON.parse = function parse(...args) {
    return patchResponse(origParse.apply(this, args));
  };

  const origJson = Object.getOwnPropertyDescriptor(
    Response.prototype,
    "json"
  )?.value;
  if (typeof origJson === "function") {
    Response.prototype.json = function json(...args) {
      return origJson.apply(this, args).then(patchResponse);
    };
  }

  let retryTimer;

  function selectQuality(attempt = 0) {
    const player = document.getElementById("movie_player");
    if (typeof player?.setPlaybackQuality !== "function") {
      if (attempt < 50) {
        retryTimer = setTimeout(() => selectQuality(attempt + 1), 100);
      }
      return;
    }

    const available = player.getAvailableQualityLevels?.() ?? [];
    const quality = QUALITIES.find((q) => available.includes(q));
    if (!quality) {
      return;
    }

    player.setPlaybackQualityRange?.(quality, quality);
    player.setPlaybackQuality(quality);
  }

  function scheduleSelection() {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(selectQuality, 0);
  }

  window.addEventListener("yt-navigate-finish", scheduleSelection, true);
  window.addEventListener(
    "loadstart",
    (event) => {
      if (
        event.target instanceof HTMLMediaElement &&
        event.target.closest("#movie_player")
      ) {
        scheduleSelection();
      }
    },
    true
  );

  scheduleSelection();
})();
