# Userscripts

Personal collection of plain userscripts tested on Chromium based browser and Violentmonkey.

Most scripts are tuned for my own setup, so you may want to adjust defaults or add custom domains to `@match` rules, for example.

## Scripts

Scripts live in [`src`](src) with no build step and can be installed directly from here:

- [`agh-auto-refresh.user.js`](src/agh-auto-refresh.user.js) ([install](https://raw.githubusercontent.com/sev-sthr/userscripts/main/src/agh-auto-refresh.user.js)) - Auto-refresh query logs and dashboard stats in AdGuard Home.
- [`gemini-tweaks.user.js`](src/gemini-tweaks.user.js) ([install](https://raw.githubusercontent.com/sev-sthr/userscripts/main/src/gemini-tweaks.user.js)) - Gemini shortcuts (sidebar, temp chat, delete chat), thinking level persistence, and Run Command auto-allow.
- [`github-file-icons.user.js`](src/github-file-icons.user.js) ([install](https://raw.githubusercontent.com/sev-sthr/userscripts/main/src/github-file-icons.user.js)) - Add file & folder icons on GitHub using any VS Code icon theme manifest.
- [`github-image-preview.user.js`](src/github-image-preview.user.js) ([install](https://raw.githubusercontent.com/sev-sthr/userscripts/main/src/github-image-preview.user.js)) - Preview GitHub Markdown images in-page instead of opening a new tab.
- [`leave-my-binds-alone.user.js`](src/leave-my-binds-alone.user.js) ([install](https://raw.githubusercontent.com/sev-sthr/userscripts/main/src/leave-my-binds-alone.user.js)) - Prevent sites from hijacking browser shortcuts and two-finger back/forward trackpad gestures.
- [`lens-exacto.user.js`](src/lens-exacto.user.js) ([install](https://raw.githubusercontent.com/sev-sthr/userscripts/main/src/lens-exacto.user.js)) - Auto-switch Google Lens to full-picture Exact matches, default SafeSearch to Off, and dim duplicate language/region mirrors.
- [`media-quick-actions.user.js`](src/media-quick-actions.user.js) ([install](https://raw.githubusercontent.com/sev-sthr/userscripts/main/src/media-quick-actions.user.js)) - Instant keybinds to save (`S`), view in a new tab (`V`), or Google Lens search (`G`) hovered full-resolution images (via Image Max URL) and video frames.
- [`open-all.user.js`](src/open-all.user.js) ([install](https://raw.githubusercontent.com/sev-sthr/userscripts/main/src/open-all.user.js)) - Paste a bunch of links and open them all in background tabs.
- [`session-loader.user.js`](src/session-loader.user.js) ([install](https://raw.githubusercontent.com/sev-sthr/userscripts/main/src/session-loader.user.js)) - Save (`Ctrl+Alt+S`) and restore (`Ctrl+Alt+L`) site session cookies with refresh while logged in.
- [`spotify-native-download.user.js`](src/spotify-native-download.user.js) ([install](https://raw.githubusercontent.com/sev-sthr/userscripts/main/src/spotify-native-download.user.js)) - Download Spotify track from YouTube Music.
- [`youtube-native-download.user.js`](src/youtube-native-download.user.js) ([install](https://raw.githubusercontent.com/sev-sthr/userscripts/main/src/youtube-native-download.user.js)) - Makes YouTube's native Download button save the active video (`.mp4` with metadata and `tx3g` subtitles) or YouTube Music song (`.m4a` with metadata, lyrics, and cover art) directly to disk.
- [`youtube-prefer-vp9-1080p.user.js`](src/youtube-prefer-vp9-1080p.user.js) ([install](https://raw.githubusercontent.com/sev-sthr/userscripts/main/src/youtube-prefer-vp9-1080p.user.js)) - Select up to 1080p on YouTube and prefer VP9, falling back to H.264 then AV1.
- [`youtube-transcript-shortcuts.user.js`](src/youtube-transcript-shortcuts.user.js) ([install](https://raw.githubusercontent.com/sev-sthr/userscripts/main/src/youtube-transcript-shortcuts.user.js)) - Keyboard shortcuts to toggle and copy YouTube video transcripts.
- [`youtube-ubo-mv2-helper.user.js`](src/youtube-ubo-mv2-helper.user.js) ([install](https://raw.githubusercontent.com/sev-sthr/userscripts/main/src/youtube-ubo-mv2-helper.user.js)) - Neutralizes YouTube's early `window.fetch` lock script on Chromium MV2 so uBlock Origin scriptlets can hook `fetch` (requires Violentmonkey's Synchronous page mode).
