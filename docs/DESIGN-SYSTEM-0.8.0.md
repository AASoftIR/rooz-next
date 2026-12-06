# OmniGet Studio 0.8.0 — Design and Interaction Engineering

## Goal and baseline

The release builds on the actual 0.7.0 OmniGet Tauri 2 + Rust/SQLite application and its Chromium/Firefox extensions. No download-engine rewrite is implied. Browser discovery, Telegram, HTTP transfers and yt-dlp continue to use the same backend commands and storage. The redesign addresses inconsistent visual language, cramped Media Lens actions, loss of selections on rescans, low discoverability of useful keyboard commands, and the broken toolbar → full-tab Media Lens path.

## Resource-to-implementation decisions

| Shared resource | Applied interpretation | Implementation |
| --- | --- | --- |
| Mobbin | Users should be able to understand the current job, next action, and error state | Clear hierarchy, larger status labels and CTA hierarchy in desktop and popup |
| Dark Design / Curated Design | Layered neutral surfaces and one restrained focal accent | `src/design-system.css`, UI design tokens |
| beUI | Controls should react to states, not animate indefinitely | Interactive focus mode, accent palette, subtle hover/active transitions |
| Kubai Icons | Consistent, expressive semantic icon geometry | **Original local** 24px line icons in `src/ui-icons.ts`; no third-party assets copied |
| 60fps.design / Motionin.design | Motion should communicate cause and state, and stop immediately under reduced-motion preferences | Short 150–270ms transitions, no continuous render loop; reduced-motion CSS |
| ThreeUI / 67.js / 3D references | Depth should add hierarchy without sacrificing speed | Layered CSS surfaces and inexpensive focal glows; **no WebGL, Three.js, shaders, or heavyweight motion runtime** in download-critical views |
| Lapa Ninja / Landingfolio / SaaS Landing Page | Clear product promise, primary actions and flow | Simple command bar, visible Media Lens launch, useful states over decorative landing-page structures |

References were consulted for patterns only; no proprietary code, trademarks, logos, screenshots, licensed fonts, or animation implementations were copied into the source.

## New functional changes

1. **Local Transfer Pulse** samples `job-update` events no more often than every 1.3 seconds, retaining 28 in-memory samples. It uses ordinary HTML/CSS bars, not a chart framework or background networking. It is descriptive telemetry, not a measured benchmark.
2. **Compact navigation** preserves access to all destinations and is persisted in local storage. Toggle through the topbar control; a keyboard accelerator is included.
3. **Mint/iris palette** changes surface accent locally and persists in local storage. This is UI-only; the downloader remains unaffected.
4. **Media Lens thumbnail-forward cards** make video previews visually dominant, with visible source, duration and direct action controls. Unknown previews retain a clear media-type fallback.
5. **Selection-preserving rescans** retain selected URLs still in the refreshed result set; cached refresh retains scroll position.
6. **Copy selected links** copies up to 100 currently filtered, selected URLs without collecting cookies or sensitive diagnostics.
7. **Keyboard controls**: `/` focus media search, Escape clear search/close diagnostics, Ctrl/Cmd+Enter queue selected files; existing desktop shortcuts remain active.
8. **Full-tab Lens launch** explicitly resolves the current browser tab from a toolbar popup, preventing a previously failing `No source tab` response. A separate source ID remains authoritative when supplied.
9. **Inline overlay** receives improved focus visibility, contrast, pressed/hover feedback and reduced-motion treatment, without introducing network assets or other injected frameworks.

## Component and performance constraints

- Tokens are defined in `src/design-system.css` (desktop) and `extensions/*/ui.css` (browser). Browser UI uses plain DOM, avoids dynamic `innerHTML`, and avoids external style libraries.
- Browser popup is bounded to 600px tall; the media list scrolls independently. Bottom-row selected actions remain visible.
- The desktop throughput graph touches only 28 bars at a throttled interval. It updates without a full dashboard redraw, using the preexisting event listener.
- Thumbnails are already obtained by v0.7.0 discovery. No new cross-origin canvas access or DRM workaround is introduced.
- Contrast and focus rings are present for keyboard usage. A `prefers-reduced-motion: reduce` media query removes transition/animation effects.
- No remote fonts, icons, imagery or trackers are added.

## Changed areas

- `src/main.ts`, `src/design-system.css`, `src/ui-icons.ts`: workspace shell, SVG icons, focus/theme modes, Transfer Pulse, visual tokens.
- `extensions/{chromium,firefox}/popup.html`, `popup.js`, `ui.css`: media-first result cards, selection actions, keyboard access, fixed layout and full-tab launch.
- `extensions/{chromium,firefox}/content.js`: localized video-control visual refinements.
- `extensions/{chromium,firefox}/background.js`: robust full-tab launch from toolbar or existing tab.
- `tests/browser-lifecycle.test.mjs`, `scripts/test-popup-dom.py`, `tests/design-ui.test.mjs`, `.github/workflows/build-arch.yml`: regression coverage.

## Verification performed

Run without network-dependent native dependencies:

```bash
python scripts/check-project.py
npm run check
node tests/design-ui.test.mjs
node tests/browser-bridge.test.mjs
node tests/browser-lifecycle.test.mjs
python scripts/test-popup-dom.py
python scripts/test-content-dom.py
python tests/test-browser-lab.py
python tests/test-telegram-safety.py
python tests/test-tauri-resources.py
python tests/test-arch-bootstrap.py
python scripts/smoke-web-lab.py
```

`python scripts/test-popup-dom.py` uses a real headless Chromium DOM with a mocked extension runtime; this **does not establish that a complete installed extension works with a compiled Tauri desktop**.

`npm run build` requires the Vite package installed. In the current environment, the `tsc --noEmit` step passed, but Vite was not installed; an attempt to install npm dependencies timed out. Full production frontend bundling and native Rust/Tauri packaging are therefore **not verified**. Likewise, web-ext's own Firefox lint needs the dependency installation. CI runs the source-level design test before native compilation, but the full GitHub build still needs to be run.

## Manual acceptance checklist

1. Install and start native desktop OmniGet; open Dashboard, Queue, YouTube, Telegram and Browser Media Radar. Verify all commands still route correctly.
2. Toggle compact navigation and accent tone, restart the app and confirm the preference persists.
3. Start a large authorized HTTP transfer; confirm the Transfer Pulse responds and no list selections/focus jump during job updates.
4. Load each browser extension and test `tests/browser-lab/server.py`. Verify thumbnails, scanning, selection preservation, copy links, full-tab expansion, native browser save, and queue capture.
5. Test offline/reconnected bridge behavior; no UI action should claim success when the desktop is unavailable.
6. Confirm focus rings and reduced-motion accessibility modes.
7. Build the Arch package, run Firefox `web-ext lint --warnings-as-errors`, and perform a native install smoke test before tagging a production release.

## Remaining engineering opportunities

The current change deliberately does not claim native speed gains, better Telegram transport throughput, or universal media capture. Those need separate benchmark-driven work: an HTTP throughput test harness with deterministic local range servers; telemetry-based connection tuning; true Telegram chunk-resume; and an installed-extension + compiled-desktop integration test.
