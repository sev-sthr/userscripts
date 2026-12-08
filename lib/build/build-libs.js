#!/usr/bin/env node

/**
 * Bundles minified browser IIFE `@require` libraries into `lib/` with upstream
 * version and license headers. Run `pnpm --dir lib/build run build`.
 */

import fs from "node:fs";
import path from "node:path";

import { rolldown } from "rolldown";

const BUILD_DIR = import.meta.dirname;
const OUT_DIR = path.resolve(BUILD_DIR, "..");
const REPO_URL = "https://github.com/sev-sthr/userscripts";

function readPkg(name) {
  return JSON.parse(
    fs.readFileSync(
      path.join(BUILD_DIR, "node_modules", name, "package.json"),
      "utf8"
    )
  );
}

function commentBlock(lines) {
  return [
    "/*!",
    ...lines.map((line) => (line ? ` * ${line}` : " *")),
    " */",
  ].join("\n");
}

function buildGoogleVideoBanner() {
  const pkg = readPkg("googlevideo");
  const license = fs
    .readFileSync(
      path.join(BUILD_DIR, "node_modules", "googlevideo", "LICENSE"),
      "utf8"
    )
    .trim()
    .split("\n");
  return commentBlock([
    `googlevideo@${pkg.version} (SABR stream browser bundle, global: GoogleVideoSabr)`,
    "Upstream: https://github.com/LuanRT/GoogleVideo",
    `Build: ${REPO_URL}/blob/main/lib/build/build-libs.js`,
    "",
    ...license,
  ]);
}

function buildMediabunnyBanner() {
  const pkg = readPkg("mediabunny");
  const patchPath = `lib/build/patches/mediabunny@${pkg.version}.patch`;
  return commentBlock([
    `mediabunny@${pkg.version} + tx3g MP4 subtitle patch (browser bundle, global: Mediabunny)`,
    "Upstream: https://github.com/Vanilagy/mediabunny",
    `Patch: ${REPO_URL}/blob/main/${patchPath}`,
    `Build: ${REPO_URL}/blob/main/lib/build/build-libs.js`,
    "",
    "Copyright (c) 2026-present, Vanilagy and contributors",
    "",
    "This Source Code Form is subject to the terms of the Mozilla Public",
    "License, v. 2.0. If a copy of the MPL was not distributed with this",
    "file, You can obtain one at https://mozilla.org/MPL/2.0/.",
  ]);
}

const BUNDLES = [
  {
    banner: buildGoogleVideoBanner,
    entry: [
      'export { SabrStream } from "googlevideo/sabr-stream";',
      'export { buildSabrFormat, EnabledTrackTypes } from "googlevideo/utils";',
    ].join("\n"),
    file: "googlevideo-sabr.min.js",
    globalName: "GoogleVideoSabr",
  },
  {
    banner: buildMediabunnyBanner,
    entry: [
      "export {",
      "  BufferSource,",
      "  BufferTarget,",
      "  EncodedAudioPacketSource,",
      "  EncodedPacketSink,",
      "  EncodedVideoPacketSource,",
      "  Input,",
      "  MP4,",
      "  Mp4OutputFormat,",
      "  Output,",
      "  TextSubtitleSource,",
      "  WEBM,",
      '} from "mediabunny";',
    ].join("\n"),
    file: "mediabunny-tx3g.min.js",
    globalName: "Mediabunny",
  },
];

async function buildBundle({ banner, entry, file, globalName }) {
  const virtualId = `\0virtual:${file}`;
  const bundle = await rolldown({
    cwd: BUILD_DIR,
    input: virtualId,
    platform: "browser",
    plugins: [
      {
        load(id) {
          return id === virtualId ? entry : null;
        },
        name: "virtual-entry",
        resolveId(id) {
          return id === virtualId ? virtualId : null;
        },
      },
    ],
  });
  try {
    const { output } = await bundle.generate({
      comments: false,
      format: "iife",
      minify: true,
      name: globalName,
    });
    const outPath = path.join(OUT_DIR, file);
    const content = `${banner()}\n${output[0].code}`;
    fs.writeFileSync(outPath, content);
    console.log(
      `[lib/build] ${file} (${(content.length / 1024).toFixed(1)} KB)`
    );
  } finally {
    await bundle.close();
  }
}

await Promise.all(BUNDLES.map(buildBundle));
