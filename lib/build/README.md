# Vendor Library Bundles

Builds the minified browser IIFE `@require` libraries in `lib/` used by `src/youtube-native-download.user.js`:

- `lib/googlevideo-sabr.min.js`: `googlevideo` (`SabrStream`, `buildSabrFormat`, `EnabledTrackTypes`) exposed as `GoogleVideoSabr`.
- `lib/mediabunny-tx3g.min.js`: `mediabunny` (patched for `tx3g`/`mov_text` MP4 subtitles) exposed as `Mediabunny`.

## Rebuild

```bash
pnpm --dir lib/build install
pnpm --dir lib/build run build
```

## Notes

- Violentmonkey MV3 runs scripts in the `USER_SCRIPT` world under YouTube's Trusted Types CSP (`eval`/`new Function` fail), so the userscript piggybacks on the live player's deciphered `videoplayback` (`n`) and `pot`-signed `/api/timedtext` URLs instead of bundling decipher or BotGuard libraries.
- `patches/mediabunny@1.66.5.patch` adds `tx3g` subtitle muxing with `hdlr = 'sbtl'` (required by macOS AVFoundation/QuickTime), timescale-snapped cue boundaries, and an `stts` delta fix so subtitle PTS and DTS stay aligned.
- macOS AVFoundation/Quick Look rejects VP9-in-MP4 (`isPlayable: false`), so H.264 (`avc1`) is the default video codec.
