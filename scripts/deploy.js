#!/usr/bin/env node

/**
 * Serves userscripts from `src/` on a temporary local server, installs or reinstalls the
 * requested script(s) into Violentmonkey via Chromium CDP, and reloads any open tabs that
 * match the script's `@match`/`@include` rules. Run `pnpm run deploy <name...|all>` (with
 * optional `--reload <pattern>` flags for custom domains, and `CDP_PORT` to override 9222).
 */

import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";

const ROOT_DIR = path.resolve(import.meta.dirname, "..");
const SRC_DIR = path.join(ROOT_DIR, "src");
const LIB_DIR = path.join(ROOT_DIR, "lib");
const RAW_LIB_REQUIRE_RE =
  /^(\/\/\s*@require\s+)https:\/\/raw\.githubusercontent\.com\/sev-sthr\/userscripts\/main\/(lib\/[^\s]+)$/gm;
const CDP_BASE = `http://127.0.0.1:${process.env.CDP_PORT || 9222}`;
const BLANKET_PATTERN =
  /^(?:\*(?:\/\*)*|<all_urls>|(?:https?\*?|\*):\/\/\*(?:\/\*)?)$/i;
const FIND_BTN =
  '[...document.querySelectorAll("button")].find((b) => /(?:re-?)?install/i.test(b.textContent || ""))';
const CLICK_INSTALL_EXPR = `(() => { const b = ${FIND_BTN}; if (!b || b.disabled) return null; b.click(); return b.textContent.trim(); })()`;
const INSTALL_DONE_EXPR = `(() => { const b = ${FIND_BTN}; return !b || b.disabled; })()`;

const stripExt = (name) => name.toLowerCase().replace(/\.user\.js$/, "");
const escapeRegex = (str) =>
  str.replaceAll(/[.+?^${}()|[\]\\]/g, String.raw`\$&`);

async function poll(fn, timeoutMs = 5000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  const step = async () => {
    const result = await fn();
    if (result || Date.now() >= deadline) {
      return result;
    }
    await sleep(intervalMs);
    return step();
  };
  return step();
}

function patternToRegExp(pattern, allowSubstring = false) {
  const trimmed = pattern.trim();
  if (!trimmed || BLANKET_PATTERN.test(trimmed)) {
    return null;
  }
  const literal = /^\/(.+)\/([gimsuy]*)$/.exec(trimmed);
  if (literal) {
    try {
      return new RegExp(literal[1], literal[2]);
    } catch {
      return null;
    }
  }
  if (allowSubstring && !trimmed.includes("://") && !trimmed.includes("*")) {
    return new RegExp(escapeRegex(trimmed), "i");
  }
  const regexStr = escapeRegex(trimmed)
    .replaceAll(String.raw`://*\.`, String.raw`://(?:[^/]+\.)?`)
    .replaceAll(/\\\.tld(?=\/|$)/g, String.raw`\.[a-z.]+`)
    .replaceAll("*", ".*");
  return new RegExp(`^${regexStr}$`);
}

function parseMatchRegexes(filePath, extraReloads) {
  const header =
    fs
      .readFileSync(filePath, "utf8")
      .match(/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==/)?.[0] ?? "";
  return [
    ...[...header.matchAll(/^\/\/\s*@(?:match|include)\s+(.+)$/gm)].map((m) =>
      patternToRegExp(m[1])
    ),
    ...extraReloads.map((p) => patternToRegExp(p, true)),
  ].filter(Boolean);
}

function resolveTargets(queries) {
  const all = fs.existsSync(SRC_DIR)
    ? fs
        .readdirSync(SRC_DIR)
        .filter((f) => f.endsWith(".user.js"))
        .toSorted()
    : [];
  if (queries.length === 0) {
    return { all, error: "No target specified." };
  }
  if (queries.length === 1 && queries[0].toLowerCase() === "all") {
    return { all, targets: all };
  }
  const targets = new Set();
  for (const raw of queries) {
    const q = stripExt(raw);
    const preds = [
      (b) => b === q,
      (b) => b.startsWith(q),
      (b) => b.includes(q),
    ];
    const matches = preds
      .map((p) => all.filter((f) => p(stripExt(f))))
      .find((h) => h.length > 0);
    if (!matches || matches.length !== 1) {
      return {
        all,
        error: matches
          ? `Ambiguous target '${raw}': ${matches.join(", ")}`
          : `No matching userscript for '${raw}'.`,
      };
    }
    targets.add(matches[0]);
  }
  return { all, targets: [...targets] };
}

async function startDistServer() {
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    if (pathname.startsWith("/lib/")) {
      const name = path.basename(pathname);
      const filePath = path.join(LIB_DIR, name);
      if (
        !name.endsWith(".js") ||
        !fs.existsSync(filePath) ||
        !fs.statSync(filePath).isFile()
      ) {
        res.writeHead(404).end("Not found");
        return;
      }
      res.writeHead(200, {
        "Cache-Control": "no-cache, no-store, must-revalidate",
        "Content-Type": "text/javascript; charset=utf-8",
      });
      fs.createReadStream(filePath).pipe(res);
      return;
    }

    const name = path.basename(pathname);
    const filePath = path.join(SRC_DIR, name);
    if (
      !name.endsWith(".user.js") ||
      !fs.existsSync(filePath) ||
      !fs.statSync(filePath).isFile()
    ) {
      res.writeHead(404).end("Not found");
      return;
    }
    const { port } = server.address();
    const content = fs
      .readFileSync(filePath, "utf8")
      .replaceAll(RAW_LIB_REQUIRE_RE, `$1http://127.0.0.1:${port}/$2`);
    res.writeHead(200, {
      "Cache-Control": "no-cache, no-store, must-revalidate",
      "Content-Type": "text/javascript; charset=utf-8",
    });
    res.end(content);
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  return { port: server.address().port, server };
}

async function fetchJson(pathname, init) {
  const res = await fetch(`${CDP_BASE}${pathname}`, {
    signal: AbortSignal.timeout(3000),
    ...init,
  });
  if (!res.ok) {
    throw new Error(`CDP ${pathname} failed (${res.status})`);
  }
  return res.json();
}

const closeTab = (tabId) =>
  fetch(`${CDP_BASE}/json/close/${tabId}`, {
    signal: AbortSignal.timeout(2000),
  }).catch(() => null);

async function withCdpSession(wsUrl, fn) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("CDP connect timeout")),
      5000
    );
    const done = (error) => {
      clearTimeout(timer);
      return error ? reject(error) : resolve();
    };
    ws.addEventListener("open", () => done(), { once: true });
    ws.addEventListener("error", () => done(new Error("CDP connect failed")), {
      once: true,
    });
    ws.addEventListener(
      "close",
      () => done(new Error("CDP closed before open")),
      { once: true }
    );
  });

  const pending = new Map();
  let nextId = 1;
  const finish = (id, error, value) => {
    const entry = pending.get(id);
    if (!entry) {
      return;
    }
    pending.delete(id);
    clearTimeout(entry.timer);
    if (error) {
      entry.reject(error);
    } else {
      entry.resolve(value);
    }
  };

  ws.addEventListener("message", ({ data }) => {
    const msg = JSON.parse(data);
    finish(
      msg.id,
      msg.error && new Error(msg.error.message || "CDP error"),
      msg.result
    );
  });
  ws.addEventListener("close", () => {
    for (const id of pending.keys()) {
      finish(id, new Error("CDP connection closed"));
    }
  });

  const send = (method, params = {}, timeoutMs = 5000) =>
    new Promise((resolve, reject) => {
      const id = nextId;
      nextId += 1;
      const timer = setTimeout(
        () => finish(id, new Error(`CDP timeout on ${method}`)),
        timeoutMs
      );
      pending.set(id, { reject, resolve, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });

  try {
    return await fn(send);
  } finally {
    ws.close();
  }
}

const evalInTab = (send, expression) =>
  send("Runtime.evaluate", { expression, returnByValue: true }).then(
    (r) => r?.result?.value
  );

async function installUserscript(scriptName, port, browserWsUrl) {
  const existingConfirmIds = new Set(
    (await fetchJson("/json").catch(() => []))
      .filter((t) => t.url?.includes("confirm/index.html"))
      .map((t) => t.id)
  );
  const url = `http://127.0.0.1:${port}/${scriptName}`;
  const { targetId } = await withCdpSession(browserWsUrl, (send) =>
    send("Target.createTarget", { background: true, url })
  );
  let confirmTabId = targetId;

  try {
    const confirmTab = await poll(async () =>
      (await fetchJson("/json").catch(() => [])).find(
        (t) =>
          t.url?.includes("confirm/index.html") &&
          t.webSocketDebuggerUrl &&
          (t.id === targetId || !existingConfirmIds.has(t.id))
      )
    );
    if (!confirmTab) {
      throw new Error("Timed out waiting for Violentmonkey confirm tab");
    }
    confirmTabId = confirmTab.id;

    const label = await withCdpSession(
      confirmTab.webSocketDebuggerUrl,
      async (send) => {
        const clicked = await poll(
          () => evalInTab(send, CLICK_INSTALL_EXPR),
          6000
        );
        if (!clicked) {
          throw new Error("Install button not found or stayed disabled");
        }
        await poll(
          () => evalInTab(send, INSTALL_DONE_EXPR).catch(() => true),
          2500
        );
        await sleep(250);
        return clicked;
      }
    );
    console.log(`[deploy] ${scriptName}: ${label}`);
  } finally {
    await Promise.all([...new Set([targetId, confirmTabId])].map(closeTab));
  }
}

async function reloadMatchingTabs(scriptName, extraReloads) {
  const regexes = parseMatchRegexes(
    path.join(SRC_DIR, scriptName),
    extraReloads
  );
  if (regexes.length === 0) {
    return;
  }
  const matched = (await fetchJson("/json")).filter(
    (t) =>
      t.type === "page" &&
      t.url &&
      t.webSocketDebuggerUrl &&
      regexes.some((rx) => rx.test(t.url))
  );
  await Promise.allSettled(
    matched.map(async (tab) => {
      try {
        await withCdpSession(tab.webSocketDebuggerUrl, (send) =>
          send("Page.reload")
        );
        console.log(`[deploy] reloaded: ${tab.title || tab.url}`);
      } catch (error) {
        console.warn(`[deploy] failed to reload ${tab.url}: ${error.message}`);
      }
    })
  );
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { reload: { multiple: true, type: "string" } },
  });
  const { all, error, targets } = resolveTargets(positionals);
  if (error) {
    console.error(`[deploy] ${error}`);
    console.log("Usage: pnpm run deploy [--reload <pattern>]... <name...|all>");
    console.log(
      `Available: ${all.length > 0 ? all.join(", ") : "(none in src/)"}`
    );
    process.exitCode = 1;
    return;
  }

  let browserWsUrl;
  try {
    ({ webSocketDebuggerUrl: browserWsUrl } = await fetchJson("/json/version"));
  } catch {
    console.error(`[deploy] CDP not reachable at ${CDP_BASE}`);
    process.exitCode = 1;
    return;
  }

  const { port, server } = await startDistServer();
  try {
    await targets.reduce(
      (chain, target) =>
        chain.then(async () => {
          await installUserscript(target, port, browserWsUrl);
          await reloadMatchingTabs(target, values.reload ?? []);
        }),
      Promise.resolve()
    );
  } finally {
    server.close();
  }
}

await main().catch((error) => {
  console.error(`[deploy] ${error.message}`);
  process.exitCode = 1;
});
