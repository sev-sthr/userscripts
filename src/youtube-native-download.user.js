// ==UserScript==
// @name         YouTube Native Download
// @version      0.1.0
// @description  Makes YouTube's native Download button save the active video (.mp4) or YouTube Music song (.m4a) directly to disk.
// @match        https://www.youtube.com/*
// @match        https://music.youtube.com/*
// @require      https://raw.githubusercontent.com/sev-sthr/userscripts/main/lib/googlevideo-sabr.min.js
// @require      https://raw.githubusercontent.com/sev-sthr/userscripts/main/lib/mediabunny-tx3g.min.js
// @run-at       document-start
// @grant        GM_download
// @grant        unsafeWindow
// ==/UserScript==

(function () {
  "use strict";

  const { SabrStream, buildSabrFormat, EnabledTrackTypes } = GoogleVideoSabr;
  const {
    Input,
    Output,
    Mp4OutputFormat,
    BufferTarget,
    BufferSource,
    MP4,
    WEBM,
    TextSubtitleSource,
    EncodedVideoPacketSource,
    EncodedAudioPacketSource,
    EncodedPacketSink,
  } = Mediabunny;

  const CONFIG = {
    // "h264" (default): H.264 (avc1) for macOS Finder, Quick Look, and QuickTime
    // "vp9": prefer VP9 (supports >1080p)
    videoCodec: "h264",

    // "opus" (default): ~160 kbps Opus (RFC 8486 in MP4/M4A)
    // "aac": 128 kbps AAC (MP4)
    audioCodec: "opus",

    // "auto" (default): follow active player resolution, or a number like 1080 / 720
    resolution: "auto",

    // true (default): harvest captions and embed as tx3g (mov_text) subtitles in .mp4
    subtitles: true,

    // true (default): embed container tags, lyrics, and cover art
    metadata: true,
  };

  const QUALITY_MAP = {
    hd2160: 2160,
    hd1440: 1440,
    hd1080: 1080,
    hd720: 720,
    large: 480,
    medium: 360,
    small: 240,
    tiny: 144,
  };

  // Mediabunny expects ISO 639-2/T language codes; YouTube captions use 639-1 or suffixed codes.
  const ISO639_2 = {
    en: "eng",
    ja: "jpn",
    ko: "kor",
    zh: "zho",
    es: "spa",
    fr: "fra",
    de: "deu",
    it: "ita",
    pt: "por",
    ru: "rus",
    ar: "ara",
    hi: "hin",
    id: "ind",
    vi: "vie",
    th: "tha",
    nl: "nld",
    pl: "pol",
    tr: "tur",
    sv: "swe",
    da: "dan",
    fi: "fin",
    no: "nor",
    cs: "ces",
    uk: "ukr",
    he: "heb",
    el: "ell",
    hu: "hun",
    ro: "ron",
  };

  const CPN_CHARS =
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const TITLE_PROGRESS_RE = /^\[\d+%\]\s*/;
  const TITLE_SUFFIX_RE = /\s*-\s*YouTube$/;
  const INVALID_FILENAME_RE = /[\\/:*?"<>|]/g;
  const QUALITY_RES_RE = /(\d+)p/;
  const SABR_STALL_MS = 60_000;
  const MAX_TRACKED_URLS = 200;
  const DOWNLOAD_SELECTOR =
    "ytd-download-button-renderer, ytd-menu-service-item-download-renderer, ytmusic-menu-service-item-download-renderer";

  const playbackUrls = [];
  const timedtextUrls = [];

  let baseTitle = null;
  let lastTitleUpdate = 0;
  let running = false;

  function isVideoplaybackUrl(url) {
    return url.includes("googlevideo") && url.includes("videoplayback");
  }

  function isTimedtextUrl(url) {
    return url.includes("/api/timedtext");
  }

  function pushBounded(list, entry) {
    list.push(entry);
    if (list.length > MAX_TRACKED_URLS) {
      list.shift();
    }
  }

  function recordResourceUrl(url, time) {
    if (isVideoplaybackUrl(url)) {
      pushBounded(playbackUrls, { time, url });
    } else if (isTimedtextUrl(url)) {
      pushBounded(timedtextUrls, { time, url });
    }
  }

  function startResourceObserver() {
    try {
      const observer = new unsafeWindow.PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          recordResourceUrl(entry.name, entry.startTime);
        }
      });
      observer.observe({ buffered: true, type: "resource" });
    } catch {
      // Fall back to direct performance entries lookup.
    }
  }

  function getObservedEntries(tracked, predicate) {
    const fallback = unsafeWindow.performance
      .getEntriesByType("resource")
      .filter((entry) => predicate(entry.name))
      .map((entry) => ({ time: entry.startTime, url: entry.name }));
    if (tracked.length === 0) {
      return fallback;
    }
    const seen = new Set(tracked.map((entry) => entry.url));
    const merged = [...tracked];
    for (const entry of fallback) {
      if (!seen.has(entry.url)) {
        merged.push(entry);
      }
    }
    return merged.toSorted((a, b) => a.time - b.time);
  }

  function injectMusicStyle() {
    const style = document.createElement("style");
    style.textContent =
      "ytmusic-menu-service-item-download-renderer .primary-entry-badge-icon { display: none !important; }";
    const root = document.head || document.documentElement;
    if (root) {
      root.append(style);
    } else {
      document.addEventListener(
        "DOMContentLoaded",
        () => {
          (document.head || document.documentElement)?.append(style);
        },
        { once: true }
      );
    }
  }

  startResourceObserver();
  if (location.host === "music.youtube.com") {
    injectMusicStyle();
  }

  function sleep(ms) {
    return new Promise((resolve) => {
      setTimeout(resolve, ms);
    });
  }

  async function poll(check, maxAttempts, intervalMs) {
    async function step(attempt) {
      const value = check();
      if (value || attempt >= maxAttempts) {
        return value;
      }
      await sleep(intervalMs);
      return step(attempt + 1);
    }
    return step(0);
  }

  async function tryFirst(items, fn) {
    async function step(index, lastError) {
      if (index >= items.length) {
        throw lastError || new Error("no working candidate");
      }
      try {
        return await fn(items[index]);
      } catch (error) {
        return step(index + 1, error);
      }
    }
    return step(0, null);
  }

  async function retry(fn, maxAttempts, delayMs) {
    async function step(attempt) {
      try {
        return await fn(attempt);
      } catch (error) {
        if (attempt + 1 >= maxAttempts) {
          throw error;
        }
        await sleep(delayMs);
        return step(attempt + 1);
      }
    }
    return step(0);
  }

  function randomCpn() {
    return Array.from(
      { length: 16 },
      () => CPN_CHARS[Math.floor(Math.random() * 62)]
    ).join("");
  }

  function compactEntries(obj) {
    return Object.fromEntries(
      Object.entries(obj).filter(
        ([, value]) => value !== null && value !== undefined
      )
    );
  }

  function parseUrlParams(urlStr) {
    try {
      return new URL(urlStr).searchParams;
    } catch {
      return null;
    }
  }

  function currentPlaybackResolution(mp) {
    const video = mp?.querySelector("video");
    if (video && video.videoWidth > 0 && video.videoHeight > 0) {
      return Math.min(video.videoWidth, video.videoHeight);
    }
    const q = mp?.getPlaybackQuality?.();
    if (q && q !== "auto" && QUALITY_MAP[q]) {
      return QUALITY_MAP[q];
    }
    const dataQ = mp?.getVideoData?.()?.video_quality;
    if (dataQ && QUALITY_MAP[dataQ]) {
      return QUALITY_MAP[dataQ];
    }
    return 1080;
  }

  function targetResolution(mp) {
    if (typeof CONFIG.resolution === "number" && CONFIG.resolution > 0) {
      return CONFIG.resolution;
    }
    return currentPlaybackResolution(mp);
  }

  function formatRes(format) {
    if (format.width && format.height) {
      return Math.min(format.width, format.height);
    }
    const match = QUALITY_RES_RE.exec(format.qualityLabel || "");
    return match ? Number.parseInt(match[1], 10) : 0;
  }

  function isStandardAudio(format) {
    return !format.isDrc && !format.isVb;
  }

  function isOriginalAudio(format) {
    return format.isOriginal && isStandardAudio(format);
  }

  function pickVideoFormat(formats, targetRes) {
    const videos = formats.filter((f) =>
      (f.mimeType || "").startsWith("video/")
    );
    let pool = videos;
    if (CONFIG.videoCodec === "h264") {
      const h264 = videos.filter(
        (f) =>
          (f.mimeType || "").startsWith("video/mp4") &&
          (f.mimeType || "").includes("avc1")
      );
      if (h264.length > 0) {
        pool = h264;
      }
    } else if (CONFIG.videoCodec === "vp9") {
      const vp9 = videos.filter(
        (f) =>
          (f.mimeType || "").includes("vp9") ||
          (f.mimeType || "").includes("vp09")
      );
      if (vp9.length > 0) {
        pool = vp9;
      }
    }

    const exact = pool.filter((f) => formatRes(f) === targetRes);
    if (exact.length > 0) {
      return exact.toSorted((a, b) => b.bitrate - a.bitrate)[0];
    }
    const lower = pool
      .filter((f) => formatRes(f) < targetRes)
      .toSorted((a, b) => formatRes(b) - formatRes(a));
    return lower[0] || pool.toSorted((a, b) => formatRes(b) - formatRes(a))[0];
  }

  function pickAudioFormat(formats) {
    const audios = formats.filter((f) =>
      (f.mimeType || "").startsWith("audio/")
    );
    const original = audios.filter(isOriginalAudio);
    const standard = audios.filter(isStandardAudio);
    const pool =
      original.length > 0 ? original : standard.length > 0 ? standard : audios;

    if (CONFIG.audioCodec === "aac") {
      const aac = pool.filter(
        (f) =>
          (f.mimeType || "").startsWith("audio/mp4") ||
          (f.mimeType || "").includes("mp4a")
      );
      if (aac.length > 0) {
        return aac.toSorted((a, b) => b.bitrate - a.bitrate)[0];
      }
    }
    const opus = pool.filter((f) => (f.mimeType || "").includes("opus"));
    return (opus.length > 0 ? opus : pool).toSorted(
      (a, b) => b.bitrate - a.bitrate
    )[0];
  }

  function progress(pct) {
    if (!baseTitle) {
      return;
    }
    const now = Date.now();
    if (pct < 100 && now - lastTitleUpdate < 200) {
      return;
    }
    lastTitleUpdate = now;
    document.title = `[${String(Math.min(100, Math.floor(pct))).padStart(2, "0")}%] ${baseTitle}`;
  }

  function progressStart(title) {
    baseTitle = title;
    progress(0);
  }

  function progressDone() {
    if (baseTitle !== null && TITLE_PROGRESS_RE.test(document.title)) {
      document.title = document.title.replace(TITLE_PROGRESS_RE, "");
    }
    baseTitle = null;
  }

  function concatBytes(chunks) {
    let total = 0;
    for (const chunk of chunks) {
      total += chunk.length;
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    return out;
  }

  function getTimedtextUrls(videoId) {
    const urls = getObservedEntries(timedtextUrls, isTimedtextUrl)
      .map((entry) => entry.url)
      .filter((url) => {
        if (!videoId) {
          return true;
        }
        return parseUrlParams(url)?.get("v") === videoId;
      });
    const withPot = urls.filter((url) => parseUrlParams(url)?.has("pot"));
    return withPot.length > 0 ? withPot : urls;
  }

  function expectedStreamIdentity(pr) {
    const params = parseUrlParams(pr?.streamingData?.serverAbrStreamingUrl);
    return { ei: params?.get("ei") || null, id: params?.get("id") || null };
  }

  function getLiveVideoplaybackUrl(pr) {
    const { ei, id } = expectedStreamIdentity(pr);
    const entries = getObservedEntries(playbackUrls, isVideoplaybackUrl);
    const matched = entries.filter(({ url }) => {
      if (!id && !ei) {
        return true;
      }
      const params = parseUrlParams(url);
      return Boolean(
        params &&
        ((id && params.get("id") === id) || (ei && params.get("ei") === ei))
      );
    });
    return matched.at(-1)?.url || null;
  }

  function readDomLyrics() {
    const shelf = document.querySelector("ytmusic-description-shelf-renderer");
    return shelf?.data?.description?.runs?.map((r) => r.text).join("") || null;
  }

  function formatLrcTime(msVal) {
    const totalCs = Math.max(0, Math.round(Number(msVal) / 10));
    const cs = totalCs % 100;
    const totalSec = Math.floor(totalCs / 100);
    const [mm, ss, cc] = [Math.floor(totalSec / 60), totalSec % 60, cs].map(
      (n) => String(n).padStart(2, "0")
    );
    return `[${mm}:${ss}.${cc}]`;
  }

  function extractTimedLrc(browseJson) {
    const lines =
      browseJson?.contents?.elementRenderer?.newElement?.type?.componentType
        ?.model?.timedLyricsModel?.lyricsData?.timedLyricsData;
    if (!Array.isArray(lines) || lines.length === 0) {
      return null;
    }
    const formatted = lines.flatMap((line) => {
      const ms = line?.cueRange?.startTimeMilliseconds;
      const text = line?.lyricLine;
      return ms !== undefined && text !== undefined
        ? [`${formatLrcTime(ms)}${text}`]
        : [];
    });
    return formatted.length > 0 ? formatted.join("\n") : null;
  }

  function extractPlainLyrics(browseJson) {
    const items = browseJson?.contents?.sectionListRenderer?.contents || [];
    const shelf = items.find(
      (c) => c.musicDescriptionShelfRenderer
    )?.musicDescriptionShelfRenderer;
    return shelf?.description?.runs?.map((r) => r.text).join("") || null;
  }

  async function postYtmJson(endpoint, payload, clientOverride = null) {
    const context = clientOverride
      ? { client: clientOverride }
      : unsafeWindow.ytcfg?.data_?.INNERTUBE_CONTEXT || {
          client: {
            clientName: "WEB_REMIX",
            clientVersion: "1.20250101.01.00",
          },
        };
    const res = await fetch(`/youtubei/v1/${endpoint}?prettyPrint=false`, {
      body: JSON.stringify({ ...payload, context }),
      credentials: "include",
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    return res.ok ? res.json() : null;
  }

  async function fetchLyrics(videoId, useDom = false) {
    try {
      if (!videoId) {
        return useDom ? readDomLyrics() : null;
      }
      const nextJson = await postYtmJson("next", { videoId });
      const tabs =
        nextJson?.contents?.singleColumnMusicWatchNextResultsRenderer
          ?.tabbedRenderer?.watchNextTabbedResultsRenderer?.tabs || [];
      const browseId = tabs.find((t) =>
        t?.tabRenderer?.endpoint?.browseEndpoint?.browseId?.startsWith("MPLYt")
      )?.tabRenderer?.endpoint?.browseEndpoint?.browseId;
      if (!browseId) {
        return useDom ? readDomLyrics() : null;
      }
      const timedJson = await postYtmJson(
        "browse",
        { browseId },
        { clientName: "ANDROID_MUSIC", clientVersion: "7.29.52" }
      );
      const lrc = extractTimedLrc(timedJson);
      if (lrc) {
        return lrc;
      }
      if (useDom) {
        const domText = readDomLyrics();
        if (domText) {
          return domText;
        }
      }
      return extractPlainLyrics(await postYtmJson("browse", { browseId }));
    } catch {
      return null;
    }
  }

  async function resolveTimedtextUrl(videoId) {
    const btn = document.querySelector(".ytp-subtitles-button");
    if (!btn || btn.style.display === "none") {
      return null;
    }
    let urls = getTimedtextUrls(videoId);
    if (urls.length === 0) {
      const wasOn = btn.getAttribute("aria-pressed") === "true";
      if (wasOn) {
        btn.click();
        await sleep(150);
        btn.click();
      } else {
        btn.click();
      }
      await poll(() => getTimedtextUrls(videoId).length > 0, 15, 200);
      if (!wasOn && btn.getAttribute("aria-pressed") === "true") {
        btn.click();
      }
      urls = getTimedtextUrls(videoId);
    }
    return urls.at(-1) || null;
  }

  function parseJson3Cues(body) {
    const cues = (JSON.parse(body).events || [])
      .filter((e) => e.segs && !e.aAppend)
      .map((e) => ({
        end: e.tStartMs + (e.dDurationMs || 0),
        start: e.tStartMs,
        text: e.segs
          .map((s) => s.utf8)
          .join("")
          .replaceAll(/\s+/g, " ")
          .trim(),
      }))
      .filter((c) => c.text && c.end > c.start)
      .toSorted((a, b) => a.start - b.start);

    for (let i = 0; i < cues.length - 1; i += 1) {
      if (cues[i].end > cues[i + 1].start) {
        cues[i].end = cues[i + 1].start;
      }
    }
    return cues;
  }

  function captionLanguage(url, pr) {
    const params = parseUrlParams(url);
    const fromUrl = params?.get("tlang") || params?.get("lang");
    if (fromUrl) {
      return fromUrl;
    }
    return (
      pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks?.[0]
        ?.languageCode || "und"
    );
  }

  async function fetchCaptions(pr, videoId) {
    if (!pr?.captions?.playerCaptionsTracklistRenderer?.captionTracks?.length) {
      return null;
    }
    try {
      const url = await resolveTimedtextUrl(videoId);
      if (!url) {
        return null;
      }
      let body = await (await fetch(url, { credentials: "include" })).text();
      if (!body.startsWith("{")) {
        const jsonUrl = url.includes("fmt=")
          ? url.replace(/fmt=[^&]*/, "fmt=json3")
          : `${url}&fmt=json3`;
        body = await (await fetch(jsonUrl, { credentials: "include" })).text();
      }
      if (!body.startsWith("{")) {
        return null;
      }
      const cues = parseJson3Cues(body);
      return cues.length > 0 ? { cues, lang: captionLanguage(url, pr) } : null;
    } catch {
      return null;
    }
  }

  function toIso6392(code) {
    const base = code?.split("-")[0]?.toLowerCase();
    if (base && ISO639_2[base]) {
      return ISO639_2[base];
    }
    return code?.length === 3 ? code.toLowerCase() : "und";
  }

  function formatVttTime(ms) {
    const h = String(Math.floor(ms / 3_600_000)).padStart(2, "0");
    const m = String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, "0");
    const s = String(Math.floor((ms % 60_000) / 1000)).padStart(2, "0");
    const f = String(ms % 1000).padStart(3, "0");
    return `${h}:${m}:${s}.${f}`;
  }

  function toVtt(cues) {
    const body = cues
      .map(
        (c) =>
          `${formatVttTime(c.start)} --> ${formatVttTime(c.end)}\n${c.text}`
      )
      .join("\n\n");
    return `WEBVTT\n\n${body}\n`;
  }

  async function setupTrack(bytes, kind, output, formats) {
    const input = new Input({ formats, source: new BufferSource(bytes) });
    const track = (await input.getTracks()).find((t) => t.type === kind);
    if (!track) {
      throw new Error(`mux: missing ${kind} track`);
    }
    const codec = await track.getCodec();
    const decoderConfig = await track.getDecoderConfig();
    const src =
      kind === "video"
        ? new EncodedVideoPacketSource(codec)
        : new EncodedAudioPacketSource(codec);
    if (kind === "video") {
      output.addVideoTrack(src);
    } else {
      output.addAudioTrack(src);
    }
    return { decoderConfig, src, track };
  }

  function pumpTrack(track, src, decoderConfig) {
    const packets = new EncodedPacketSink(track).packets();
    const iterator = packets[Symbol.asyncIterator]();
    async function next() {
      const { done, value } = await iterator.next();
      if (done) {
        return;
      }
      await src.add(value, { decoderConfig });
      return next();
    }
    return next();
  }

  async function muxMp4(videoBytes, audioBytes, captions, meta) {
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: "in-memory" }),
      target: new BufferTarget(),
    });
    const video = await setupTrack(videoBytes, "video", output, [MP4, WEBM]);
    const audio = await setupTrack(audioBytes, "audio", output, [MP4, WEBM]);
    let sub = null;
    if (captions?.cues?.length) {
      sub = new TextSubtitleSource("tx3g");
      output.addSubtitleTrack(sub, { languageCode: toIso6392(captions.lang) });
    }
    if (meta && Object.keys(meta).length > 0) {
      output.setMetadataTags(meta);
    }
    await output.start();
    await pumpTrack(video.track, video.src, video.decoderConfig);
    await pumpTrack(audio.track, audio.src, audio.decoderConfig);
    if (sub) {
      await sub.add(toVtt(captions.cues));
    }
    await output.finalize();
    return new Uint8Array(output.target.buffer);
  }

  async function muxTaggedAudio(bytes, formats, meta) {
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: "in-memory" }),
      target: new BufferTarget(),
    });
    const audio = await setupTrack(bytes, "audio", output, formats);
    if (meta && Object.keys(meta).length > 0) {
      output.setMetadataTags(meta);
    }
    await output.start();
    await pumpTrack(audio.track, audio.src, audio.decoderConfig);
    await output.finalize();
    return new Uint8Array(output.target.buffer);
  }

  async function saveBlob(blob, name) {
    const blobUrl = URL.createObjectURL(blob);
    try {
      await new Promise((resolve, reject) => {
        GM_download({
          name,
          onerror: (error) =>
            reject(new Error(error?.error || "GM_download failed")),
          onload: resolve,
          url: blobUrl,
        });
      });
    } finally {
      URL.revokeObjectURL(blobUrl);
    }
  }

  async function fetchCover(pr) {
    const thumbs = pr?.videoDetails?.thumbnail?.thumbnails;
    const rawUrl = thumbs?.at(-1)?.url;
    if (!rawUrl) {
      return undefined;
    }
    const url = rawUrl.includes("googleusercontent.com")
      ? rawUrl.replace(/=w\d+-h\d+/, "=w1200-h1200")
      : rawUrl;
    try {
      const res = await fetch(url);
      if (!res.ok) {
        return undefined;
      }
      const mimeType =
        res.headers.get("content-type")?.split(";")[0]?.trim() || "image/jpeg";
      const data = new Uint8Array(await res.arrayBuffer());
      return data.byteLength > 0
        ? [{ data, kind: "coverFront", mimeType }]
        : undefined;
    } catch {
      return undefined;
    }
  }

  function unpackUmpMedia(raw) {
    const chunks = [];
    let pos = 0;

    function readVarint() {
      const b0 = raw[pos];
      const len = b0 < 128 ? 1 : b0 < 192 ? 2 : b0 < 224 ? 3 : b0 < 240 ? 4 : 5;
      if (pos + len > raw.length) {
        return -1;
      }
      let value;
      if (len === 1) {
        value = b0;
      } else if (len === 2) {
        value = (b0 & 0x3f) + 64 * raw[pos + 1];
      } else if (len === 3) {
        value = (b0 & 0x1f) + 32 * (raw[pos + 1] + 256 * raw[pos + 2]);
      } else if (len === 4) {
        value =
          (b0 & 0x0f) +
          16 * (raw[pos + 1] + 256 * (raw[pos + 2] + 256 * raw[pos + 3]));
      } else {
        value =
          raw[pos + 1] +
          256 * (raw[pos + 2] + 256 * (raw[pos + 3] + 256 * raw[pos + 4]));
      }
      pos += len;
      return value;
    }

    while (pos < raw.length) {
      const type = readVarint();
      const size = readVarint();
      if (type < 0 || size < 0 || pos + size > raw.length) {
        break;
      }
      if (type === 21 && size > 0) {
        chunks.push(raw.subarray(pos + 1, pos + size));
      }
      pos += size;
    }
    return concatBytes(chunks);
  }

  async function fetchAudioBytes(urlStr) {
    const url = new URL(urlStr);
    const clen = Number(url.searchParams.get("clen"));
    if (!clen) {
      throw new Error("no content length");
    }
    url.searchParams.set("range", `0-${clen - 1}`);
    const res = await fetch(url.toString(), { method: "GET" });
    if (!res.ok) {
      throw new Error(`audio fetch ${res.status}`);
    }
    const raw = new Uint8Array(await res.arrayBuffer());
    const bytes =
      url.searchParams.get("ump") === "1" ? unpackUmpMedia(raw) : raw;
    if (bytes.byteLength !== clen) {
      throw new Error(`unexpected audio size ${bytes.byteLength} != ${clen}`);
    }
    return bytes;
  }

  function urlMime(urlStr) {
    return parseUrlParams(urlStr)?.get("mime") || null;
  }

  function parseUploadDate(pr) {
    const mf =
      pr?.microformat?.playerMicroformatRenderer ||
      pr?.microformat?.microformatDataRenderer;
    const dateStr = mf?.uploadDate || mf?.publishDate;
    if (!dateStr) {
      return undefined;
    }
    const date = new Date(dateStr);
    return Number.isNaN(date.getTime()) ? undefined : date;
  }

  function collectMusicAudioUrls(pr, mark) {
    const expectedClens = new Set(
      (pr?.streamingData?.adaptiveFormats || [])
        .map((f) => String(f.contentLength || ""))
        .filter(Boolean)
    );
    const candidates = getObservedEntries(playbackUrls, isVideoplaybackUrl)
      .filter((entry) => entry.time >= mark)
      .map((entry) => entry.url)
      .filter((url) => {
        const mime = urlMime(url);
        return mime === "audio/webm" || mime === "audio/mp4";
      });
    const matchedClen =
      expectedClens.size > 0
        ? candidates.filter((url) =>
            expectedClens.has(parseUrlParams(url)?.get("clen") || "")
          )
        : [];
    const recent = (
      matchedClen.length > 0 ? matchedClen : candidates
    ).toReversed();
    const preferredMime = { aac: "audio/mp4", opus: "audio/webm" }[
      CONFIG.audioCodec
    ];
    const preferred = preferredMime
      ? recent.filter((u) => urlMime(u) === preferredMime)
      : [];
    return [...new Set([...preferred, ...recent])];
  }

  function readBarMeta(vd) {
    const barTitle = document
      .querySelector("ytmusic-player-bar .title")
      ?.textContent?.trim();
    const matchesBar = Boolean(vd?.title && barTitle === vd.title);
    const anchors = matchesBar
      ? [...document.querySelectorAll("ytmusic-player-bar .byline a")]
      : [];
    const artistNames = anchors.flatMap((a) => {
      if (!a.getAttribute("href")?.includes("channel/")) {
        return [];
      }
      const name = a.textContent?.trim();
      return name ? [name] : [];
    });
    const albumAnchor = anchors.find((a) =>
      a.getAttribute("href")?.includes("browse/MPREb")
    );
    return {
      album: albumAnchor?.textContent?.trim(),
      artist: artistNames.join(", ") || anchors[0]?.textContent?.trim(),
      matchesBar,
    };
  }

  async function buildMusicMeta(mp, vd) {
    if (!CONFIG.metadata) {
      return {};
    }
    const pr = mp?.getPlayerResponse?.();
    const videoId =
      vd?.video_id || new URLSearchParams(location.search).get("v");
    const bar = readBarMeta(vd);
    const [images, lyrics] = await Promise.all([
      fetchCover(pr),
      fetchLyrics(videoId, bar.matchesBar),
    ]);
    return compactEntries({
      album: bar.album,
      artist: bar.artist || vd?.author,
      comment: videoId
        ? `https://music.youtube.com/watch?v=${videoId}`
        : undefined,
      date: parseUploadDate(pr),
      images,
      lyrics,
      title: vd?.title,
    });
  }

  function isWebmBytes(bytes) {
    return (
      bytes[0] === 0x1a &&
      bytes[1] === 0x45 &&
      bytes[2] === 0xdf &&
      bytes[3] === 0xa3
    );
  }

  function pickSmallestVideoFormat(formats) {
    return formats
      .filter((f) => (f.mimeType || "").startsWith("video/"))
      .toSorted(
        (a, b) => Number(a.contentLength || 0) - Number(b.contentLength || 0)
      )[0];
  }

  async function fetchMusicSabrAudio(mp, pr, videoId) {
    const ustreamerConfig =
      pr?.playerConfig?.mediaCommonConfig?.mediaUstreamerRequestConfig
        ?.videoPlaybackUstreamerConfig;
    if (!ustreamerConfig || !videoId) {
      throw new Error("no audio url or SABR config");
    }
    const rawFormats =
      pr.streamingData?.__origAdaptiveFormats ||
      pr.streamingData?.adaptiveFormats ||
      [];
    const formats = rawFormats.map(buildSabrFormat);
    const audioFormat = pickAudioFormat(formats);
    const videoFormat = pickSmallestVideoFormat(formats);
    if (!audioFormat) {
      throw new Error("no suitable audio format");
    }
    const cleanFormats = formats.filter(
      (f) => !f.mimeType?.startsWith("audio/") || isStandardAudio(f)
    );
    const totalBytes =
      Number(audioFormat.contentLength || 0) +
      Number(videoFormat?.contentLength || 0);
    const { aChunks } = await fetchSabrStreams({
      audioFormat,
      cleanFormats,
      mp,
      pr,
      totalBytes,
      ustreamerConfig,
      videoFormat: videoFormat || null,
      videoId,
    });
    return concatBytes(aChunks);
  }

  async function downloadMusicAudio(mp, mark = 0) {
    const pr = mp?.getPlayerResponse?.();
    const vd = mp?.getVideoData?.();
    const videoId =
      vd?.video_id || new URLSearchParams(location.search).get("v");
    const ordered = collectMusicAudioUrls(pr, mark);
    const bytes =
      ordered.length > 0
        ? await tryFirst(ordered, fetchAudioBytes)
        : await fetchMusicSabrAudio(mp, pr, videoId);
    const meta = await buildMusicMeta(mp, vd);
    const muxed = await muxTaggedAudio(
      bytes,
      isWebmBytes(bytes) ? [WEBM] : [MP4],
      meta
    );
    progress(100);
    const origTitle =
      vd?.title || document.title.replace(TITLE_PROGRESS_RE, "");
    const safeTitle = (meta.title || origTitle || "audio")
      .replaceAll(INVALID_FILENAME_RE, "_")
      .trim();
    await saveBlob(
      new Blob([muxed], { type: "audio/mp4" }),
      `${safeTitle}.m4a`
    );
  }

  function menuTargetVideoId(el) {
    const endpoint = el?.data?.serviceEndpoint?.offlineVideoEndpoint;
    return (
      endpoint?.videoId ||
      endpoint?.onAddCommand?.getDownloadActionCommand?.videoId ||
      null
    );
  }

  function getPlayerVideoId(mp) {
    try {
      return mp?.getVideoData?.()?.video_id || null;
    } catch {
      return null;
    }
  }

  async function switchPlayerTo(mp, videoId) {
    if (
      !mp ||
      typeof mp.loadVideoById !== "function" ||
      getPlayerVideoId(mp) === videoId
    ) {
      return 0;
    }
    const mark = unsafeWindow.performance.now();
    const wasMuted = Boolean(mp.isMuted?.());
    try {
      if (!wasMuted) {
        mp.mute?.();
      }
      mp.loadVideoById(videoId);
      const ready = await poll(
        () =>
          getPlayerVideoId(mp) === videoId &&
          mp.getPlayerResponse?.()?.videoDetails?.videoId === videoId &&
          getObservedEntries(playbackUrls, isVideoplaybackUrl).some(
            (entry) => entry.time >= mark
          ),
        120,
        250
      );
      if (!ready) {
        throw new Error(`player did not switch to ${videoId}`);
      }
      return mark;
    } finally {
      try {
        mp.pauseVideo?.();
        if (!wasMuted) {
          mp.unMute?.();
        }
      } catch {
        // Ignore player restore errors.
      }
    }
  }

  function restorePlayerState(mp, { prevTime, wasMuted, wasPaused }) {
    try {
      if (wasPaused) {
        mp.pauseVideo?.();
      }
      mp.seekTo?.(prevTime, true);
      if (!wasMuted) {
        mp.unMute?.();
      }
    } catch {
      // Ignore player restore errors.
    }
  }

  async function triggerLiveVideoplayback(mp, pr) {
    const state = {
      prevTime: mp.getCurrentTime?.() || 0,
      wasMuted: Boolean(mp.isMuted?.()),
      wasPaused: mp.getPlayerState?.() !== 1,
    };
    const dur = mp.getDuration?.() || 0;
    const loadedEnd = (mp.getVideoLoadedFraction?.() || 0) * dur;
    const seekTarget =
      dur > 10
        ? Math.min(Math.max(loadedEnd + 10, state.prevTime + 5), dur - 2)
        : 0;
    try {
      if (!state.wasMuted) {
        mp.mute?.();
      }
      mp.seekTo?.(seekTarget, true);
      if (state.wasPaused) {
        mp.playVideo?.();
      }
      return await poll(() => getLiveVideoplaybackUrl(pr), 60, 250);
    } finally {
      restorePlayerState(mp, state);
    }
  }

  async function freshStreamingUrl(mp, pr) {
    const found =
      getLiveVideoplaybackUrl(pr) || (await triggerLiveVideoplayback(mp, pr));
    if (!found) {
      throw new Error("no live streaming url found");
    }
    const base = new URL(found);
    base.searchParams.set("cpn", randomCpn());
    base.searchParams.delete("alr");
    return base.toString();
  }

  function readStream(stream, chunks, onBytes) {
    const reader = stream.getReader();
    async function next() {
      const { done, value } = await reader.read();
      if (done) {
        return;
      }
      chunks.push(value);
      onBytes(value.length);
      return next();
    }
    return next();
  }

  function createStallWatchdog(sabrStream) {
    let timer = null;
    let triggerReject = null;
    const promise = new Promise((_, reject) => {
      triggerReject = reject;
    });
    promise.catch(() => null);

    function reset() {
      clearTimeout(timer);
      timer = setTimeout(() => {
        sabrStream.abort().catch(() => null);
        triggerReject(new Error("sabr stall"));
      }, SABR_STALL_MS);
    }

    function stop() {
      clearTimeout(timer);
    }

    reset();
    return { promise, reset, stop };
  }

  async function fetchSabrStreams({
    audioFormat,
    cleanFormats,
    mp,
    pr,
    totalBytes,
    ustreamerConfig,
    videoFormat,
    videoId,
  }) {
    return retry(
      async () => {
        const sessionUrl = await freshStreamingUrl(mp, pr);
        const sabrStream = new SabrStream({
          clientInfo: {
            clientName:
              unsafeWindow.ytcfg?.data_?.INNERTUBE_CONTEXT_CLIENT_NAME || 1,
            clientVersion:
              unsafeWindow.ytcfg?.data_?.INNERTUBE_CONTEXT_CLIENT_VERSION || "",
          },
          fetchFunction: (input, init) => fetch(input, init),
          formats: cleanFormats,
          serverAbrStreamingUrl: sessionUrl,
          videoId,
          videoPlaybackUstreamerConfig: ustreamerConfig,
        });
        const startOptions = {
          audioFormat,
          enabledTrackTypes: videoFormat
            ? EnabledTrackTypes.VIDEO_AND_AUDIO
            : EnabledTrackTypes.AUDIO_ONLY,
          isPostLiveDvr: false,
        };
        if (videoFormat) {
          startOptions.videoFormat = videoFormat;
        }
        const { audioStream, videoStream } = sabrStream.start(startOptions);

        const vChunks = [];
        const aChunks = [];
        let received = 0;
        const watchdog = createStallWatchdog(sabrStream);
        const onBytes = (len) => {
          watchdog.reset();
          received += len;
          progress(
            totalBytes ? Math.min((received / totalBytes) * 100, 99) : 0
          );
        };

        const readers = [readStream(audioStream, aChunks, onBytes)];
        if (videoFormat) {
          readers.push(readStream(videoStream, vChunks, onBytes));
        }

        try {
          await Promise.race([Promise.all(readers), watchdog.promise]);
        } finally {
          watchdog.stop();
        }
        return { aChunks, vChunks };
      },
      3,
      1500
    );
  }

  function buildVideoMeta(pr, videoId, origTitle) {
    if (!CONFIG.metadata) {
      return {};
    }
    const vd = pr.videoDetails;
    return compactEntries({
      artist: vd?.author,
      comment: videoId
        ? `https://www.youtube.com/watch?v=${videoId}`
        : undefined,
      date: parseUploadDate(pr),
      description: vd?.shortDescription,
      title: vd?.title || origTitle,
    });
  }

  async function downloadYoutubeVideo(mp, videoId, origTitle) {
    const pr = mp.getPlayerResponse();
    const ustreamerConfig =
      pr.playerConfig?.mediaCommonConfig?.mediaUstreamerRequestConfig
        ?.videoPlaybackUstreamerConfig;
    if (!ustreamerConfig) {
      throw new Error("no SABR streaming data");
    }

    const rawFormats =
      pr.streamingData?.__origAdaptiveFormats ||
      pr.streamingData?.adaptiveFormats ||
      [];
    const formats = rawFormats.map(buildSabrFormat);
    const videoFormat = pickVideoFormat(formats, targetResolution(mp));
    const audioFormat = pickAudioFormat(formats);
    if (!videoFormat || !audioFormat) {
      throw new Error("no suitable formats");
    }

    const cleanFormats = formats.filter(
      (f) => !f.mimeType?.startsWith("audio/") || isStandardAudio(f)
    );
    const totalBytes =
      Number(videoFormat.contentLength || 0) +
      Number(audioFormat.contentLength || 0);
    const { aChunks, vChunks } = await fetchSabrStreams({
      audioFormat,
      cleanFormats,
      mp,
      pr,
      totalBytes,
      ustreamerConfig,
      videoFormat,
      videoId,
    });

    progress(100);
    const meta = buildVideoMeta(pr, videoId, origTitle);
    const captions = CONFIG.subtitles ? await fetchCaptions(pr, videoId) : null;
    const muxed = await muxMp4(
      concatBytes(vChunks),
      concatBytes(aChunks),
      captions,
      meta
    );
    const baseName =
      pr.videoDetails?.title || origTitle.replace(TITLE_SUFFIX_RE, "");
    const safeTitle =
      baseName.replaceAll(INVALID_FILENAME_RE, "_").trim() || "video";
    await saveBlob(
      new Blob([muxed], { type: "video/mp4" }),
      `${safeTitle}.mp4`
    );
  }

  async function download(targetVideoId) {
    if (running) {
      return;
    }
    const mp = unsafeWindow.document.getElementById("movie_player");
    const target =
      targetVideoId ||
      getPlayerVideoId(mp) ||
      new URLSearchParams(location.search).get("v");
    if (!target) {
      return;
    }

    running = true;
    const origTitle = document.title.replace(TITLE_PROGRESS_RE, "");
    progressStart(origTitle);
    try {
      const mark = targetVideoId ? await switchPlayerTo(mp, targetVideoId) : 0;
      const videoId = getPlayerVideoId(mp) || target;
      if (location.host === "music.youtube.com") {
        await downloadMusicAudio(mp, mark);
      } else {
        await downloadYoutubeVideo(mp, videoId, origTitle);
      }
    } finally {
      progressDone();
      running = false;
    }
  }

  function resolveDownloadTarget(btn) {
    if (btn.data?.serviceEndpoint?.offlinePlaylistEndpoint) {
      return null;
    }
    const isMenuItem = btn.tagName.toLowerCase().includes("menu-service-item");
    const menuVideoId = menuTargetVideoId(btn);
    if (isMenuItem && !menuVideoId) {
      return null;
    }
    const mp = unsafeWindow.document.getElementById("movie_player");
    const pageVideoId =
      getPlayerVideoId(mp) || new URLSearchParams(location.search).get("v");
    if (location.host === "www.youtube.com") {
      if (!mp || !pageVideoId || (menuVideoId && menuVideoId !== pageVideoId)) {
        return null;
      }
      return { targetVideoId: undefined };
    }
    if (!menuVideoId && !pageVideoId) {
      return null;
    }
    return { targetVideoId: menuVideoId || undefined };
  }

  document.addEventListener(
    "click",
    (ev) => {
      const target = ev.target instanceof Element ? ev.target : null;
      const btn = target?.closest(DOWNLOAD_SELECTOR);
      if (!btn) {
        return;
      }
      const resolved = resolveDownloadTarget(btn);
      if (!resolved) {
        return;
      }
      ev.preventDefault();
      ev.stopImmediatePropagation();
      btn.closest("tp-yt-iron-dropdown")?.close?.();
      download(resolved.targetVideoId).catch(() => null);
    },
    true
  );

  function consumeHandoffHash() {
    if (location.host !== "music.youtube.com" || location.hash !== "#ytnd") {
      return false;
    }
    history.replaceState(null, "", location.pathname + location.search);
    return true;
  }

  async function waitForHandoffPlayer(videoId) {
    return poll(
      () => {
        const mp = unsafeWindow.document.getElementById("movie_player");
        if (!mp || typeof mp.getPlayerResponse !== "function") {
          return null;
        }
        const pr = mp.getPlayerResponse();
        return pr?.videoDetails?.videoId === videoId ? mp : null;
      },
      120,
      250
    );
  }

  async function waitForHandoffAudio(mp) {
    let nudged = false;
    const ready = await poll(
      () => {
        const pr = mp.getPlayerResponse?.();
        if (
          collectMusicAudioUrls(pr, 0).length > 0 ||
          getLiveVideoplaybackUrl(pr)
        ) {
          return true;
        }
        if (!nudged) {
          nudged = true;
          mp.playVideo?.();
        }
        return false;
      },
      120,
      250
    );
    mp.pauseVideo?.();
    return ready;
  }

  async function executeHandoff(mp, wasMuted) {
    const ready = await waitForHandoffAudio(mp);
    if (!ready) {
      return false;
    }
    const title =
      mp.getVideoData?.()?.title ||
      document.title.replace(TITLE_PROGRESS_RE, "");
    progressStart(title);
    try {
      await downloadMusicAudio(mp, 0);
      return true;
    } finally {
      progressDone();
      mp.pauseVideo?.();
      if (!wasMuted) {
        mp.unMute?.();
      }
    }
  }

  async function runHandoffDownload() {
    const videoId = new URLSearchParams(location.search).get("v");
    if (!videoId || running) {
      return;
    }
    const mp = await waitForHandoffPlayer(videoId);
    if (!mp) {
      return;
    }

    running = true;
    const wasMuted = Boolean(mp.isMuted?.());
    if (!wasMuted) {
      mp.mute?.();
    }
    let ok = false;
    try {
      ok = await executeHandoff(mp, wasMuted);
    } finally {
      if (!ok && !wasMuted) {
        mp.unMute?.();
      }
      running = false;
    }
    if (ok) {
      window.close();
    }
  }

  if (consumeHandoffHash()) {
    runHandoffDownload().catch(() => null);
  }
})();
