// ==UserScript==
// @name        AdGuard Home Auto-Refresh
// @version     0.1.0
// @description Auto-refresh query logs and dashboard stats in AdGuard Home
// @match       http://127.0.0.1:3000/*
// @grant       none
// @run-at      document-start
// ==/UserScript==

(function () {
  "use strict";

  const REFRESH_INTERVAL_MS = 500;
  const SCROLL_IDLE_MS = 250;
  const origFetch = window.fetch.bind(window);

  let isFetching = false;
  let timerId = null;
  let lastScrollAt = Number.NEGATIVE_INFINITY;

  window.addEventListener(
    "scroll",
    () => {
      lastScrollAt = performance.now();
    },
    { passive: true }
  );

  function isBrowsingLogs() {
    return (
      window.scrollY > 100 || performance.now() - lastScrollAt < SCROLL_IDLE_MS
    );
  }

  function animateFirstLogRow(getRow) {
    requestAnimationFrame(() => {
      getRow()?.animate([{ opacity: 0.25 }, { opacity: 1 }], {
        duration: 200,
        easing: "ease-out",
      });
    });
  }

  function formatAnswers(answers) {
    return answers
      ? answers.map((res) => `${res.type}: ${res.value} (ttl=${res.ttl})`)
      : [];
  }

  function normalizeTopStats(stats) {
    if (!Array.isArray(stats)) {
      return [];
    }
    return stats.map((item) => {
      const [entry] = Object.entries(item);
      return { count: entry?.[1] ?? 0, name: entry?.[0] ?? "" };
    });
  }

  function makeJsonResponse(bodyText) {
    return new Response(bodyText, {
      headers: { "Content-Type": "application/json" },
      status: 200,
    });
  }

  function resolveUrl(input) {
    const raw =
      typeof input === "string"
        ? input
        : input instanceof Request
          ? input.url
          : String(input);
    return new URL(raw, window.location.href);
  }

  function getRequestMethod(input, init) {
    const method =
      init?.method ?? (input instanceof Request ? input.method : "GET");
    return method.toUpperCase();
  }

  function computeLogSig(rawJson) {
    const list = Array.isArray(rawJson?.data) ? rawJson.data : [];
    const newest = list[0];
    const oldest = rawJson?.oldest ?? "";
    if (!newest) {
      return `empty|${oldest}`;
    }
    return `${newest.time ?? ""}|${newest.question?.name ?? ""}|${newest.client ?? ""}|${list.length}|${oldest}`;
  }

  function findVisibleButton(buttons) {
    return (
      buttons.find((btn) => !btn.disabled && btn.offsetParent !== null) ||
      buttons.find((btn) => !btn.disabled) ||
      null
    );
  }

  function createLegacyAdapter() {
    const QUERY_LOG_LIMIT = "80";
    const trackerCache = new Map();
    const clientInfoCache = new Map();
    let storeInstance = null;
    let lastTopLogKey = null;
    let lastFilterKey = null;

    function findReduxStore() {
      if (storeInstance) {
        return storeInstance;
      }
      const store =
        document.getElementById("root")?._reactRootContainer?._internalRoot
          ?.current?.child?.memoizedProps?.store;
      if (store?.getState && store?.dispatch) {
        storeInstance = store;
      }
      return storeInstance;
    }

    function normalizeLog(log) {
      const { answer, original_answer, question = {}, ...rest } = log;
      const { name: domain, type, unicode_name: unicodeName } = question;
      const rules =
        rest.rule !== undefined &&
        rest.filterId !== undefined &&
        rest.rules?.length === 0
          ? { filter_list_id: rest.filterId, text: rest.rule }
          : rest.rules;

      return {
        ...rest,
        domain,
        originalAnswer: original_answer,
        originalResponse: formatAnswers(original_answer),
        response: formatAnswers(answer),
        rules,
        tracker: trackerCache.get(domain),
        type,
        unicodeName,
      };
    }

    async function resolveTopClients(rawTopClients, existingClients) {
      for (const client of existingClients ?? []) {
        if (client?.name && client.info && !clientInfoCache.has(client.name)) {
          clientInfoCache.set(client.name, client.info);
        }
      }

      const normalized = normalizeTopStats(rawTopClients);
      const missing = normalized
        .map((entry) => entry.name)
        .filter((name) => name && !clientInfoCache.has(name));

      if (missing.length > 0) {
        try {
          const res = await origFetch("/control/clients/search", {
            body: JSON.stringify({ clients: missing.map((id) => ({ id })) }),
            headers: { "Content-Type": "application/json" },
            method: "POST",
          });
          if (res.ok) {
            for (const item of await res.json()) {
              for (const [id, info] of Object.entries(item)) {
                clientInfoCache.set(id, info);
              }
            }
          }
        } catch {
          // Retry resolving missing client info on a future tick
        }
      }

      return normalized.map((entry) => ({
        count: entry.count,
        info: clientInfoCache.get(entry.name) ?? { name: "" },
        name: entry.name,
      }));
    }

    function seedTrackerCache(logs) {
      for (const entry of logs ?? []) {
        if (entry?.domain && entry.tracker) {
          trackerCache.set(entry.domain, entry.tracker);
        }
      }
    }

    function buildQueryLogParams(filter) {
      const params = new URLSearchParams({ limit: QUERY_LOG_LIMIT });
      if (filter.search) {
        params.set("search", filter.search);
      }
      if (filter.response_status) {
        params.set("response_status", filter.response_status);
      }
      return params;
    }

    async function pollQueryLogs(store) {
      const queryLogsState = store.getState().queryLogs;
      if (isBrowsingLogs() || queryLogsState?.processingGetLogs) {
        return;
      }

      seedTrackerCache(queryLogsState?.logs);

      const filter = queryLogsState?.filter || {};
      const res = await origFetch(
        `/control/querylog?${buildQueryLogParams(filter)}`
      );
      if (!res.ok) {
        return;
      }
      const raw = await res.json();
      if (isBrowsingLogs()) {
        return;
      }

      const normalized = Array.isArray(raw.data)
        ? raw.data.map(normalizeLog)
        : [];
      const newest = normalized[0];
      const filterKey = `${filter.search ?? ""}|${filter.response_status ?? ""}`;
      const currentTopKey = newest
        ? `${newest.time}_${newest.domain}_${newest.client}`
        : null;
      const isNewEntry =
        currentTopKey !== null &&
        lastFilterKey === filterKey &&
        lastTopLogKey !== null &&
        currentTopKey !== lastTopLogKey;

      store.dispatch({
        payload: { filter, logs: normalized, oldest: raw.oldest },
        type: "SET_FILTERED_LOGS_SUCCESS",
      });

      lastFilterKey = filterKey;
      lastTopLogKey = currentTopKey;

      if (isNewEntry) {
        animateFirstLogRow(() =>
          document.querySelector(".logs__table .logs__row")
        );
      }
    }

    async function pollDashboardStats(store) {
      const statsState = store.getState().stats;
      if (statsState?.processingStats) {
        return;
      }

      const res = await origFetch("/control/stats");
      if (!res.ok) {
        return;
      }
      const stats = await res.json();
      const topClients = await resolveTopClients(
        stats.top_clients,
        statsState?.topClients
      );

      store.dispatch({
        payload: {
          ...stats,
          avg_processing_time: stats.avg_processing_time
            ? stats.avg_processing_time * 1000
            : 0,
          top_blocked_domains: normalizeTopStats(stats.top_blocked_domains),
          top_clients: topClients,
          top_queried_domains: normalizeTopStats(stats.top_queried_domains),
          top_upstreams_responses: normalizeTopStats(
            stats.top_upstreams_responses
          ),
          // Upstream AGH stats reducer expects this exact key spelling
          top_upstrems_avg_time: normalizeTopStats(
            stats.top_upstreams_avg_time
          ),
        },
        type: "GET_STATS_SUCCESS",
      });
    }

    return {
      interactiveSelectors: [".ReactModal__Overlay"],
      isActive: () => Boolean(findReduxStore()),
      resolveRunner() {
        const store = findReduxStore();
        if (!store) {
          return null;
        }
        const hash = window.location.hash || "";
        const isLogsView =
          hash.startsWith("#logs") ||
          Boolean(document.querySelector(".logs__table"));
        const isDashboardView =
          !hash || hash === "#" || hash.startsWith("#dashboard");

        if (isLogsView) {
          return () => pollQueryLogs(store);
        }
        if (isDashboardView) {
          return () => pollDashboardStats(store);
        }
        return null;
      },
      styleCss: `
        #root:has(.logs__table) > .footer { display: none !important; }
        .logs__loading { min-height: 100vh; transform: translateY(-100vh); visibility: hidden; }
      `,
    };
  }

  function findLogsRefreshButton() {
    return findVisibleButton([
      ...document.querySelectorAll(
        '[data-testid="query-log-refresh-button-desktop"], [data-testid="query-log-refresh-button-mobile"]'
      ),
    ]);
  }

  function findDashboardRefreshButton() {
    const buttons = [
      ...document.querySelectorAll(
        'button[type="button"]:not([data-testid="footer-check-updates"])'
      ),
    ].filter((btn) => btn.querySelector('use[href="#refresh"]'));
    return findVisibleButton(buttons);
  }

  function startAutoRefreshVisualGuard(button) {
    const root = document.documentElement;
    const computed = getComputedStyle(button);
    root.style.setProperty("--agh-btn-color", computed.color);
    root.style.setProperty("--agh-btn-border", computed.borderColor);
    root.dataset.aghAutoRefresh = "1";

    let done = false;
    const observer = new MutationObserver(() => {
      if (!button.disabled) {
        cleanup();
      }
    });
    const fallbackId = setTimeout(() => cleanup(), 2000);

    function cleanup() {
      if (done) {
        return;
      }
      done = true;
      observer.disconnect();
      clearTimeout(fallbackId);
      delete root.dataset.aghAutoRefresh;
    }

    observer.observe(button, {
      attributeFilter: ["disabled"],
      attributes: true,
    });
  }

  function createV2Adapter({ isPaused, isSuspended }) {
    const QUERY_LOGS_LIMIT = "20";
    const DEFAULT_STATS_PERIOD_MS = 24 * 60 * 60 * 1000;
    const FETCH_CACHE_TTL_MS = 1500;
    const TOAST_SUPPRESS_TTL_MS = 3000;

    const oneShotCache = new Map();
    let lastLogsUrl = null;
    let lastLogSig = null;
    let lastStatsUrl = null;
    let lastStatsBody = null;
    let suppressUpdatedToastCount = 0;
    let toastObserver = null;

    function getLogsPollUrl() {
      return (
        lastLogsUrl ||
        `/control/querylog?search=&older_than=&limit=${QUERY_LOGS_LIMIT}`
      );
    }

    function getStoredStatsPeriod() {
      try {
        const parsed = JSON.parse(
          localStorage.getItem("stats_period") || "null"
        );
        if (
          typeof parsed === "number" &&
          Number.isFinite(parsed) &&
          parsed > 0
        ) {
          return parsed;
        }
      } catch {
        // Ignore malformed localStorage value
      }
      return DEFAULT_STATS_PERIOD_MS;
    }

    function getStatsPollUrl() {
      return lastStatsUrl || `/control/stats?recent=${getStoredStatsPeriod()}`;
    }

    function observeApiResponse(method, url, response) {
      if (!response.ok || method !== "GET" || isSuspended()) {
        return;
      }

      if (
        url.pathname === "/control/querylog" &&
        !url.searchParams.get("older_than")
      ) {
        lastLogsUrl = `${url.pathname}${url.search}`;
        void response
          .clone()
          .text()
          .then((text) => {
            try {
              lastLogSig = computeLogSig(JSON.parse(text));
            } catch {
              // Ignore non-JSON body
            }
          });
        return;
      }

      if (url.pathname === "/control/stats") {
        lastStatsUrl = `${url.pathname}${url.search}`;
        void response
          .clone()
          .text()
          .then((text) => {
            lastStatsBody = text;
          });
      }
    }

    window.fetch = async function patchedFetch(input, init) {
      const url = resolveUrl(input);
      const method = getRequestMethod(input, init);
      const cacheKey = `${method}:${url.pathname}${url.search}`;

      const cached = oneShotCache.get(cacheKey);
      if (cached) {
        oneShotCache.delete(cacheKey);
        if (performance.now() < cached.expiresAt) {
          return makeJsonResponse(cached.body);
        }
      }

      const response = await origFetch(input, init);
      observeApiResponse(method, url, response);
      return response;
    };

    function ensureToastObserver() {
      if (toastObserver) {
        return;
      }
      const container = document.querySelector(".toasts");
      if (!container) {
        return;
      }
      toastObserver = new MutationObserver((mutations) => {
        if (suppressUpdatedToastCount <= 0) {
          return;
        }
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (
              node instanceof HTMLElement &&
              node.dataset?.toastCode === "notify_updated" &&
              suppressUpdatedToastCount > 0
            ) {
              suppressUpdatedToastCount -= 1;
              node.style.setProperty("display", "none", "important");
            }
          }
        }
      });
      toastObserver.observe(container, { childList: true });
    }

    function queueUpdatedToastSuppression() {
      ensureToastObserver();
      suppressUpdatedToastCount += 1;
      setTimeout(() => {
        if (suppressUpdatedToastCount > 0) {
          suppressUpdatedToastCount -= 1;
        }
      }, TOAST_SUPPRESS_TTL_MS);
    }

    async function pollQueryLogs() {
      if (
        isBrowsingLogs() ||
        document.querySelector('[data-testid="query-log-initial-loader"]')
      ) {
        return;
      }

      const refreshBtn = findLogsRefreshButton();
      if (!refreshBtn) {
        return;
      }

      const pollUrl = getLogsPollUrl();
      const res = await origFetch(pollUrl);
      if (
        !res.ok ||
        pollUrl !== getLogsPollUrl() ||
        isBrowsingLogs() ||
        isPaused()
      ) {
        return;
      }

      const bodyText = await res.text();
      let raw;
      try {
        raw = JSON.parse(bodyText);
      } catch {
        return;
      }

      const currentSig = computeLogSig(raw);
      if (lastLogSig === null) {
        lastLogSig = currentSig;
        return;
      }

      if (currentSig === lastLogSig) {
        return;
      }

      const isNewEntry =
        !currentSig.startsWith("empty|") && !lastLogSig.startsWith("empty|");

      oneShotCache.set(`GET:${pollUrl}`, {
        body: bodyText,
        expiresAt: performance.now() + FETCH_CACHE_TTL_MS,
      });

      lastLogSig = currentSig;
      queueUpdatedToastSuppression();
      startAutoRefreshVisualGuard(refreshBtn);
      refreshBtn.click();

      if (isNewEntry) {
        animateFirstLogRow(
          () =>
            document
              .querySelector('[data-testid="query-log-request-cell"]')
              ?.closest('[style*="--table-columns"]') ||
            document.querySelector('[data-testid="query-log-card"]')
        );
      }
    }

    async function pollDashboardStats() {
      const refreshBtn = findDashboardRefreshButton();
      if (!refreshBtn) {
        return;
      }

      const pollUrl = getStatsPollUrl();
      const res = await origFetch(pollUrl);
      if (!res.ok || pollUrl !== getStatsPollUrl() || isPaused()) {
        return;
      }

      const bodyText = await res.text();
      if (lastStatsBody === null) {
        lastStatsBody = bodyText;
        return;
      }

      if (bodyText === lastStatsBody) {
        return;
      }

      oneShotCache.set(`GET:${pollUrl}`, {
        body: bodyText,
        expiresAt: performance.now() + FETCH_CACHE_TTL_MS,
      });

      lastStatsBody = bodyText;
      startAutoRefreshVisualGuard(refreshBtn);
      refreshBtn.click();
    }

    return {
      interactiveSelectors: [
        ".dialog-overlay:not([hidden])",
        '[role="dialog"]:not([hidden]):not([data-state="closed"])',
        '[data-state="open"][data-scope="dialog"]',
        '[data-state="open"][data-scope="popover"]',
        '[data-state="open"][data-scope="select"]',
        '[data-state="open"][data-scope="combobox"]',
      ],
      isActive: () => !isSuspended(),
      resolveRunner() {
        const hash = window.location.hash || "";
        const isLogsView =
          hash.startsWith("#/logs") && Boolean(findLogsRefreshButton());
        const isDashboardView =
          (!hash ||
            hash === "#" ||
            hash === "#/" ||
            hash.startsWith("#/dashboard")) &&
          Boolean(findDashboardRefreshButton());

        if (isLogsView) {
          return pollQueryLogs;
        }
        if (isDashboardView) {
          return pollDashboardStats;
        }
        return null;
      },
      styleCss: `
        #root:has([data-testid="query-log-search-input"]) > footer { display: none !important; }
        :root[data-agh-auto-refresh] :has(> [data-testid="query-log-search-input"]) svg:has(> use[href="#loader"]) { display: none !important; }
        :root[data-agh-auto-refresh] button[disabled]:has(svg > use[href="#refresh"]) {
          color: var(--agh-btn-color) !important;
          border-color: var(--agh-btn-border) !important;
          cursor: pointer !important;
        }
      `,
    };
  }

  let interactiveSelector = "";

  function isUserInteracting() {
    const active = document.activeElement;
    return Boolean(
      active?.matches?.("input, textarea") ||
      active?.isContentEditable ||
      (interactiveSelector && document.querySelector(interactiveSelector))
    );
  }

  const legacyAdapter = createLegacyAdapter();
  const v2Adapter = createV2Adapter({
    isPaused: isUserInteracting,
    isSuspended: legacyAdapter.isActive,
  });
  const adapters = [legacyAdapter, v2Adapter];

  interactiveSelector = adapters
    .flatMap((adapter) => adapter.interactiveSelectors)
    .join(", ");

  const style = document.createElement("style");
  style.textContent = adapters.map((adapter) => adapter.styleCss).join("\n");
  function injectStyle() {
    const target = document.head || document.documentElement;
    if (target && !style.isConnected) {
      target.append(style);
    }
  }
  injectStyle();
  if (!style.isConnected) {
    document.addEventListener("DOMContentLoaded", injectStyle, { once: true });
  }

  async function tick() {
    if (document.hidden || isFetching || isUserInteracting()) {
      return;
    }

    const runner = adapters
      .find((adapter) => adapter.isActive())
      ?.resolveRunner();
    if (!runner) {
      return;
    }

    isFetching = true;
    try {
      await runner();
    } catch {
      // Transient network errors retry on the next tick
    } finally {
      isFetching = false;
    }
  }

  function runTick() {
    clearTimeout(timerId);
    void tick().finally(scheduleNext);
  }

  function scheduleNext() {
    clearTimeout(timerId);
    if (!document.hidden) {
      timerId = setTimeout(runTick, REFRESH_INTERVAL_MS);
    }
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      runTick();
    }
  });

  scheduleNext();
})();
