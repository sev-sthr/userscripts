// ==UserScript==
// @name        AdGuard Home Auto-Refresh
// @version     0.1.0
// @description Auto-refresh query logs and dashboard stats in AdGuard Home
// @match       http://127.0.0.1:3000/*
// @grant       none
// @run-at      document-idle
// ==/UserScript==

(function () {
  "use strict";

  const REFRESH_INTERVAL_MS = 500;
  const SCROLL_IDLE_MS = 250;
  const QUERY_LOG_LIMIT = "80";

  let storeInstance = null;
  let isFetching = false;
  let timerId = null;
  let lastTopLogKey = null;
  let lastFilterKey = null;
  let lastScrollAt = Number.NEGATIVE_INFINITY;

  const trackerCache = new Map();
  const clientInfoCache = new Map();

  window.addEventListener(
    "scroll",
    () => {
      lastScrollAt = performance.now();
    },
    { passive: true }
  );

  // Keep infinite scroll seamless on #logs without flashing the loading bar or footer
  const style = document.createElement("style");
  style.textContent = `
    #root:has(.logs__table) > .footer { display: none !important; }
    .logs__loading { min-height: 100vh; transform: translateY(-100vh); visibility: hidden; }
  `;
  document.head.append(style);

  function isBrowsingLogs() {
    return (
      window.scrollY > 100 || performance.now() - lastScrollAt < SCROLL_IDLE_MS
    );
  }

  function isUserInteracting() {
    const active = document.activeElement;
    return Boolean(
      active?.matches?.("input, textarea") ||
      active?.isContentEditable ||
      document.querySelector(".ReactModal__Overlay")
    );
  }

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

  function formatAnswers(answers) {
    return answers
      ? answers.map((res) => `${res.type}: ${res.value} (ttl=${res.ttl})`)
      : [];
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

  function normalizeTopStats(stats) {
    if (!Array.isArray(stats)) {
      return [];
    }
    return stats.map((item) => {
      const [entry] = Object.entries(item);
      return { count: entry?.[1] ?? 0, name: entry?.[0] ?? "" };
    });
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
        const res = await fetch("/control/clients/search", {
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
    const res = await fetch(`/control/querylog?${buildQueryLogParams(filter)}`);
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
      requestAnimationFrame(() => {
        document
          .querySelector(".logs__table .logs__row")
          ?.animate([{ opacity: 0.25 }, { opacity: 1 }], {
            duration: 200,
            easing: "ease-out",
          });
      });
    }
  }

  async function pollDashboardStats(store) {
    const statsState = store.getState().stats;
    if (statsState?.processingStats) {
      return;
    }

    const res = await fetch("/control/stats");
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
        top_upstrems_avg_time: normalizeTopStats(stats.top_upstreams_avg_time),
      },
      type: "GET_STATS_SUCCESS",
    });
  }

  async function tick() {
    if (document.hidden || isFetching) {
      return;
    }

    const store = findReduxStore();
    if (!store || isUserInteracting()) {
      return;
    }

    const hash = window.location.hash || "";
    const isLogsView =
      hash.startsWith("#logs") ||
      Boolean(document.querySelector(".logs__table"));
    const isDashboardView =
      !hash || hash === "#" || hash.startsWith("#dashboard");

    if (!isLogsView && !isDashboardView) {
      return;
    }

    isFetching = true;
    try {
      await (isLogsView ? pollQueryLogs(store) : pollDashboardStats(store));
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
