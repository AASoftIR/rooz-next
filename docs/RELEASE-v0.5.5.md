# Rooz 0.5.5 — frameless restoration and Time.ir recovery

## Window

The KDE decoration introduced in 0.5.4 is removed by default. The migration
`window_frame_v055` resets the old frame preference once, while preserving an
explicit choice of native frame after upgrading. The Tauri window also starts
undecorated, avoiding a flash of the native title bar. Resize handles now sit
outside the clipped rounded shell, cover all eight edges/corners and delegate
to Tauri's directional window API. No attempt is made to emulate a directional
resize using just width/height. Actual KDE edge behavior still needs hardware
verification; KDE's own configurable window-resize mouse modifier or Alt+F8
is an alternative without adding a title bar.

## Time.ir retrieval and optional browser fallback

The existing native crawler remains first by default. It checks the Tehran
calendar day and Qom city ID/title and refuses other cities or stale data.
Action discovery handles more minified export forms; raw JSON and referenced
Flight action results are accepted only when they satisfy the same checks.
The crawler requests identity content encoding and reports failures.

When native direct and proxy requests fail, the optional browser helper opens
a fresh, headless Chromium context, selects قم in the province and city
controls, and captures completed same-origin POST responses. The same Rust
validator checks the response (or an already verified Qom homepage payload).
The helper has a hard timeout, does not use the user's browser profile, and
cannot send planner information or AI credentials. It needs a system Chromium
binary and an isolated Python environment; it is not bundled in the AppImage.

On Arch/EndeavourOS, from the extracted project directory:

```bash
bash scripts/setup-timeir-browser.sh
bash scripts/setup-timeir-browser.sh --check
```

If both native paths failed for you, select **Settings → Network & crawler →
Use browser fallback** and **Prefer browser before native crawler**. The
existing direct/proxy/automatic route preference and configurable proxy URL
remain active. Direct mode explicitly disables proxying in the browser;
proxy mode uses the supplied proxy (SOCKS5h is mapped to Chromium SOCKS5).
Automatic mode tries direct, then the configured proxy. The helper uses the
same validation regardless of route. Each browser attempt is bounded to
30 seconds plus a short termination grace period. Native discovery remains
bounded but multiple routes/attempts may take longer than one request timeout.

Run the new installed AppImage with `~/.local/bin/rooz --briefing-check` for
detailed diagnostics. The briefing card also has a Copy diagnostics button.

If no automated route works, save a same-day Time.ir HTML page with the Qom
timetable and use **Import saved Time.ir page**. The import does not execute
HTML. It accepts only a page whose embedded structured data identifies the
current date and Qom; a save that retains Tehran's original embedded data
will be rejected even if the visible DOM was changed. Imported information is
marked as such; it is user-supplied, not a new live retrieval.

## New local planning features

- Occasion Radar: remaining occasions from the current Iranian calendar
  month, ordered by date with days remaining and next listed official holiday.
- Calendar occasion markers and selected-date occasion cards. Open a date or
  draft a task from an occasion. No artificial events when the source has no data.
- Batch remaining Fajr/Dhuhr/Maghrib reminders: preview/confirm local due dates,
  convert from Tehran time, skip existing signatures and elapsed events.
  Each reminder is saved separately; the result reports the number saved if
  a later save fails. No automatic insertion without confirmation.
- Copy connection diagnostics and same-day saved-page cache recovery.
- Calendar markers and briefing update in place without a complete UI refresh.

## Verification and limits

35 configured Python/JS regression commands and TypeScript compilation passed
in the development container. Browser routing and selection tests use mocks;
no successful live Qom browser session was possible here (container DNS failed).
Native Rust/AppImage build and physical KDE resizing have not been tested here.
Native parser tests are retained in GitHub CI. The workflow still builds one
AppImage and uploads using SERV00_UPLOAD_URL and SERV00_UPLOAD_TOKEN only.
No new planner schema tables or AI/voice changes. This version restores the
frame preference through an additive settings migration, not a database reset.
