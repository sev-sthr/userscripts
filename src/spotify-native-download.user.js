// ==UserScript==
// @name         Spotify Native Download
// @version      0.1.0
// @description  Download Spotify track from YouTube Music.
// @match        https://open.spotify.com/*
// @run-at       document-idle
// @grant        GM_openInTab
// @grant        GM_xmlhttpRequest
// @connect      music.youtube.com
// ==/UserScript==

(function () {
  "use strict";

  const YTM_SEARCH_URL =
    "https://music.youtube.com/youtubei/v1/search?prettyPrint=false";
  const YTM_PARAMS_SONGS = "EgWKAQIIAWoQEAMQBBAJEAoQBRAREBAQFQ%3D%3D";
  const YTM_PARAMS_VIDEOS = "EgWKAQIQAWoQEAMQBBAJEAoQBRAREBAQFQ%3D%3D";
  const DOWNLOAD_ICON_HTML =
    '<path d="M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18M1 12C1 5.925 5.925 1 12 1s11 4.925 11 11-4.925 11-11 11S1 18.075 1 12"></path><path d="M12 6.05a1 1 0 0 1 1 1v7.486l1.793-1.793a1 1 0 1 1 1.414 1.414L12 18.364l-4.207-4.207a1 1 0 1 1 1.414-1.414L11 14.536V7.05a1 1 0 0 1 1-1"></path>';
  const TRACK_CONTAINER_SELECTOR =
    '[data-testid="tracklist-row"], [data-testid="action-bar-row"], [data-testid="now-playing-widget-v2"]';
  const MENU_SELECTOR = '#context-menu [role="menu"]';
  const FORBIDDEN_WORDS = new Set(
    "remix remastered remaster live acoustic concert acapella slowed reverb instrumental cover karaoke 8daudio bassboost bassboosted nightcore".split(
      " "
    )
  );
  const DURATION_RE = /^(\d+:)?\d+:\d{2}$/;
  const BRACKETED_RE = /\([^)]*\)|\[[^\]]*\]/g;
  const DIACRITIC_RE = /[\u0300-\u036f]/g;
  const NON_ALNUM_RE = /[^a-z0-9\s]/g;
  const MULTI_SPACE_RE = /\s+/g;

  let pendingTrack = null;
  let busy = false;

  function parseDurationText(text) {
    const clean = (text || "").trim();
    if (!DURATION_RE.test(clean)) {
      return null;
    }
    const parts = clean.split(":").map(Number);
    return parts.length === 2
      ? parts[0] * 60 + parts[1]
      : parts[0] * 3600 + parts[1] * 60 + parts[2];
  }

  function extractNames(list) {
    return (list || []).flatMap((a) => {
      const name = a?.profile?.name || a?.name;
      return name ? [name] : [];
    });
  }

  function extractTrackPage(t) {
    const primary = [
      ...extractNames(t.firstArtist?.items),
      ...extractNames(t.otherArtists?.items),
    ];
    return {
      album: t.albumOfTrack?.name || null,
      artists: primary.length > 0 ? primary : extractNames(t.artists?.items),
      durationSec: t.duration?.totalMilliseconds
        ? t.duration.totalMilliseconds / 1000
        : null,
      title: t.name || null,
    };
  }

  function extractAlbumRow(p) {
    return {
      album: p.albumName || null,
      artists: extractNames(p.artists),
      durationSec: p.duration_ms / 1000,
      title: p.name || null,
    };
  }

  function extractPlaylistItem(item) {
    return {
      album: item.album?.name || null,
      artists: extractNames(item.artists),
      durationSec: item.duration?.milliseconds
        ? item.duration.milliseconds / 1000
        : null,
      title: item.name || null,
    };
  }

  function extractFiberTrack(p) {
    if (p?.item?.uri?.startsWith("spotify:track:")) {
      return extractPlaylistItem(p.item);
    }
    if (p?.uri?.startsWith("spotify:track:") && p.duration_ms) {
      return extractAlbumRow(p);
    }
    return p?.track?.uri?.startsWith("spotify:track:")
      ? extractTrackPage(p.track)
      : null;
  }

  function readFiberTrack(el) {
    const key = Object.keys(el).find((k) => k.startsWith("__reactFiber"));
    let cur = key ? el[key] : null;
    for (let i = 0; i < 30 && cur; i += 1) {
      const parsed = extractFiberTrack(cur.memoizedProps);
      if (parsed) {
        return parsed;
      }
      cur = cur.return;
    }
    return null;
  }

  function readDomTrack(container, isNowPlaying) {
    const titleSel = isNowPlaying
      ? '[data-testid="context-item-link"]'
      : 'a[href^="/track/"]';
    const title = container.querySelector(titleSel)?.textContent?.trim();
    if (!title) {
      return null;
    }
    const artists = [...container.querySelectorAll('a[href^="/artist/"]')].map(
      (a) => a.textContent?.trim()
    );
    const durEl = isNowPlaying
      ? document.querySelector('[data-testid="playback-duration"]')
      : [...container.querySelectorAll('[role="gridcell"]')].find((c) =>
          DURATION_RE.test(c.textContent?.trim() || "")
        );
    return {
      album:
        container.querySelector('a[href^="/album/"]')?.textContent?.trim() ||
        null,
      artists: artists.filter(Boolean),
      durationSec: parseDurationText(durEl?.textContent),
      title,
    };
  }

  function captureTrackFromTarget(target) {
    if (!(target instanceof Element) || target.closest("#context-menu")) {
      return;
    }
    const container = target.closest(TRACK_CONTAINER_SELECTOR);
    if (!container) {
      return;
    }
    const testId = container.getAttribute("data-testid");
    if (
      testId === "action-bar-row" &&
      !location.pathname.startsWith("/track/")
    ) {
      pendingTrack = null;
      return;
    }
    const track =
      readFiberTrack(container) ||
      readDomTrack(container, testId === "now-playing-widget-v2");
    pendingTrack = track?.title ? { ...track, capturedAt: Date.now() } : null;
  }

  function normalizeText(str, stripBrackets = false) {
    const base = stripBrackets
      ? (str || "").replaceAll(BRACKETED_RE, " ")
      : str || "";
    return base
      .normalize("NFKD")
      .replaceAll(DIACRITIC_RE, "")
      .toLowerCase()
      .replaceAll(NON_ALNUM_RE, " ")
      .replaceAll(MULTI_SPACE_RE, " ")
      .trim();
  }

  function tokenize(str) {
    const norm = normalizeText(str);
    return norm ? norm.split(" ") : [];
  }

  function tokenSimilarity(a, b) {
    const ta = new Set(tokenize(a));
    const tb = new Set(tokenize(b));
    if (ta.size === 0 || tb.size === 0) {
      return 0;
    }
    let hits = 0;
    for (const word of ta) {
      if (tb.has(word)) {
        hits += 1;
      }
    }
    return (2 * hits) / (ta.size + tb.size);
  }

  function scoreCandidate(track, cand) {
    const srcTokens = new Set(tokenize(track.title));
    const hasForbidden = tokenize(cand.title).some(
      (w) => FORBIDDEN_WORDS.has(w) && !srcTokens.has(w)
    );
    let score = hasForbidden ? -45 : 0;

    const srcNorm = normalizeText(track.title);
    if (srcNorm && srcNorm === normalizeText(cand.title)) {
      score += 40;
    } else if (
      normalizeText(track.title, true) === normalizeText(cand.title, true)
    ) {
      score += 34;
    } else {
      score += 32 * tokenSimilarity(track.title, cand.title);
    }

    score +=
      30 * tokenSimilarity(track.artists.join(" "), cand.artists.join(" "));
    if (track.durationSec && cand.durationSec) {
      score +=
        25 * Math.exp(-0.08 * Math.abs(track.durationSec - cand.durationSec));
    }
    if (track.album && cand.album) {
      score += 10 * tokenSimilarity(track.album, cand.album);
    }
    return score + (cand.isSong ? 10 : 0);
  }

  function parseYtmMetaRuns(metaRuns) {
    const artists = [];
    let album = null;
    let durationSec = null;
    for (const run of metaRuns) {
      const text = (run.text || "").trim();
      if (!text || text === "•") {
        continue;
      }
      const pageType =
        run.navigationEndpoint?.browseEndpoint
          ?.browseEndpointContextSupportedConfigs
          ?.browseEndpointContextMusicConfig?.pageType;
      if (pageType === "MUSIC_PAGE_TYPE_ARTIST") {
        artists.push(text);
      } else if (pageType === "MUSIC_PAGE_TYPE_ALBUM") {
        album = text;
      } else if (DURATION_RE.test(text)) {
        durationSec = parseDurationText(text);
      }
    }
    const fallbackArtist = metaRuns[0]?.text?.trim();
    if (artists.length === 0 && fallbackArtist && fallbackArtist !== "Video") {
      artists.push(fallbackArtist);
    }
    return { album, artists, durationSec };
  }

  function parseYtmShelfItem(entry, isSong) {
    const r = entry?.musicResponsiveListItemRenderer;
    const videoId =
      r?.playlistItemData?.videoId ||
      r?.overlay?.musicItemThumbnailOverlayRenderer?.content
        ?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint
        ?.videoId;
    if (!videoId) {
      return null;
    }
    const colRuns = (idx) =>
      r.flexColumns?.[idx]?.musicResponsiveListItemFlexColumnRenderer?.text
        ?.runs || [];
    const title = colRuns(0)
      .map((x) => x.text)
      .join("")
      .trim();
    return {
      ...parseYtmMetaRuns(colRuns(1)),
      isSong,
      title,
      videoId,
    };
  }

  function gmPostJson(url, body) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        data: JSON.stringify(body),
        headers: {
          "Content-Type": "application/json",
          Origin: "https://music.youtube.com",
          Referer: "https://music.youtube.com/",
        },
        method: "POST",
        onerror: () => reject(new Error("YTM search request failed")),
        onload: (res) => {
          if (res.status < 200 || res.status >= 300) {
            reject(new Error(`YTM search HTTP ${res.status}`));
            return;
          }
          try {
            resolve(JSON.parse(res.responseText));
          } catch {
            reject(new Error("YTM search invalid JSON"));
          }
        },
        url,
      });
    });
  }

  async function searchYtm(query, params, isSong) {
    const data = await gmPostJson(YTM_SEARCH_URL, {
      context: {
        client: {
          clientName: "WEB_REMIX",
          clientVersion: "1.20260101.01.00",
          gl: "US",
          hl: "en",
        },
      },
      params,
      query,
    });
    const sections =
      data?.contents?.tabbedSearchResultsRenderer?.tabs?.[0]?.tabRenderer
        ?.content?.sectionListRenderer?.contents || [];
    const shelf = sections.find(
      (s) => s.musicShelfRenderer
    )?.musicShelfRenderer;
    return (shelf?.contents || []).flatMap((entry) => {
      const item = parseYtmShelfItem(entry, isSong);
      return item ? [item] : [];
    });
  }

  function pickBestCandidate(track, candidates) {
    return candidates.reduce((best, cand) => {
      const score = scoreCandidate(track, cand);
      return !best || score > best.score ? { cand, score } : best;
    }, null);
  }

  async function resolveYtmVideoId(track) {
    const query = [track.artists.join(" "), track.title]
      .filter(Boolean)
      .join(" - ");
    const songs = await searchYtm(query, YTM_PARAMS_SONGS, true);
    const bestSong = pickBestCandidate(track, songs);
    if (bestSong && bestSong.score >= 65) {
      return bestSong.cand.videoId;
    }
    const videos = await searchYtm(query, YTM_PARAMS_VIDEOS, false);
    const best = pickBestCandidate(track, [...songs, ...videos]);
    if (!best || best.score < 30) {
      throw new Error(`No YouTube Music match for "${query}"`);
    }
    return best.cand.videoId;
  }

  async function triggerDownload(track) {
    if (busy) {
      return;
    }
    busy = true;
    try {
      const videoId = await resolveYtmVideoId(track);
      GM_openInTab(`https://music.youtube.com/watch?v=${videoId}#ytnd`, {
        active: false,
        insert: true,
      });
    } finally {
      busy = false;
    }
  }

  function closeContextMenu(menu) {
    const rect = menu.getBoundingClientRect();
    const x =
      rect.left > 4 ? 2 : Math.min(window.innerWidth - 2, rect.right + 12);
    const y =
      rect.top > 4 ? 2 : Math.min(window.innerHeight - 2, rect.bottom + 12);
    const target = document.elementFromPoint(x, y);
    if (!target || menu.contains(target)) {
      return;
    }
    for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"]) {
      const EventCtor = type.startsWith("pointer") ? PointerEvent : MouseEvent;
      target.dispatchEvent(
        new EventCtor(type, { bubbles: true, cancelable: true })
      );
    }
    target.click?.();
  }

  function findMenuItem(menu, labelText) {
    return [...menu.querySelectorAll('[role="menuitem"]')].find(
      (el) =>
        el.querySelector('[data-encore-id="text"]')?.textContent?.trim() ===
        labelText
    );
  }

  function createDownloadMenuItem(menu, track, anchor) {
    const item = anchor.cloneNode(true);
    for (const attr of ["id", "data-key", "data-rac", "data-collection"]) {
      item.removeAttribute(attr);
    }
    item.setAttribute("data-snd-download", "1");
    item.setAttribute("aria-keyshortcuts", "D");
    item.tabIndex = 0;

    const svg = item.querySelector("svg");
    if (svg) {
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.innerHTML = DOWNLOAD_ICON_HTML;
    }
    const label = (item.children[1] || item).querySelector(
      '[data-encore-id="text"]'
    );
    if (label) {
      label.textContent = "Download";
    }
    const keyLabel = item.children[2]?.querySelector('[data-encore-id="text"]');
    if (keyLabel) {
      keyLabel.textContent = "D";
    }
    item.addEventListener("click", (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      closeContextMenu(menu);
      triggerDownload(track).catch(() => null);
    });
    return item;
  }

  function maybeInjectMenuItem() {
    const menu = document.querySelector(MENU_SELECTOR);
    if (
      !menu ||
      menu.querySelector("[data-snd-download]") ||
      !pendingTrack ||
      Date.now() - pendingTrack.capturedAt > 10_000
    ) {
      return;
    }
    const queueRow = findMenuItem(menu, "Add to queue");
    const shareRow = queueRow ? null : findMenuItem(menu, "Share");
    const anchor = queueRow || shareRow;
    if (!anchor) {
      return;
    }
    const item = createDownloadMenuItem(menu, pendingTrack, anchor);
    if (queueRow) {
      queueRow.after(item);
    } else {
      shareRow.before(item);
    }
  }

  for (const eventName of ["pointerdown", "contextmenu"]) {
    document.addEventListener(
      eventName,
      (ev) => captureTrackFromTarget(ev.target),
      true
    );
  }
  document.addEventListener(
    "keydown",
    (ev) => {
      const editable =
        ev.target instanceof Element &&
        ev.target.closest('input, textarea, select, [contenteditable="true"]');
      if (
        !editable &&
        !ev.ctrlKey &&
        !ev.metaKey &&
        !ev.altKey &&
        (ev.key === "d" || ev.key === "D")
      ) {
        const dlItem = document.querySelector(
          `${MENU_SELECTOR} [data-snd-download]`
        );
        if (dlItem) {
          ev.preventDefault();
          ev.stopPropagation();
          dlItem.click();
          return;
        }
      }
      if (ev.key === "Enter" || ev.key === " ") {
        captureTrackFromTarget(ev.target);
      }
    },
    true
  );

  new MutationObserver(maybeInjectMenuItem).observe(document.body, {
    childList: true,
    subtree: true,
  });
})();
