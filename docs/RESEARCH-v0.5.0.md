# Rooz 0.5.0 — Iran daily briefing and desktop workbench

## Source research

* User-supplied Time.ir saved homepage (December 2, 2026). It includes `currentDateTime`, `event_list` and `defaultEphemeris` in Next.js flight data; city `234`, province `17`, title `قم`. Test fixture preserves the exact dates and six times from that snapshot, with an unrelated event substituted to exercise date filtering.
* https://www.time.ir/ — source of daily dates/occasions and Qom prayer-time data. Iran clock is derived from the user's system clock with the Asia/Tehran time zone. It is not a synchronized server clock.
* https://github.com/sepehr071/time-ir-mcp — independently documented browser-facing read-only Next.js city-selector action and request fields; Rooz uses its own native Rust implementation. This is an **unofficial, deployment-dependent interface**, not an authorized public API contract. The fallback uses the observed deployment ID `time-20261022-01`; changes upstream can require an update. The HTML parser and city/date guard fail closed. Neither another city nor the previous day's times are substituted. No site login, secret API key, or user data is sent to Time.ir. Requests are cached; manual refresh is available. The existing optional AI proxy is used if enabled.
* https://github.com/super-productivity/super-productivity — inspiration for quick task context actions, keyboard-centered workflows, and local-first task/focus integration.
* https://github.com/joplin/plugin-templates — inspiration for note templates and reusable structured capture. Rooz's journal/meeting/study templates are implemented directly, with no dependency on Joplin.
* https://docs.rs/tauri/latest/tauri/webview/struct.WebviewWindow.html — native set_size/resizable methods. Rooz uses coalesced window sizing rather than relying on an undocumented resize-drag API. KWin determines exact placement under Wayland.

## Implementation

- Today: collapsible Iran briefing, three calendars, six Qom times, next upcoming event, calendar occasions and official holiday marker when present. Opens once per process/day if today's view is active when fetch completes. System notification once per Iran day when verified timetable is available; turn both off in Settings. No individual adhan alarms in this release.
- Context menus: task move/duplicate/edit/toggle/focus/delete; routine history/edit/pause/resume/delete; check-in toggle; note duplicate/copy/to-task/AI summary/delete. AI summary requires explicit confirmation before submitting selected note text.
- Notes: journal, meeting, study templates; category and sort controls; additional formatting, ordered lists, code block, quotation, undo and redo. Saves are serialized to avoid duplicate first-save IDs.
- Window: resize from edges, coalesced IPC, normal window remains non-topmost. Saved in-session size before fullscreen restored on exit. KWin observes geometry without continuously forcing fixed dimensions. Resizing across display scale factors, actual Wayland geometry and tray behavior require manual testing; KDE tray APIs still may show the native menu on left click.
- Voice: only local Vosk and optional local Piper. Worker startup has an 8-second deadline, write 3 seconds, response 5 seconds; on timeout the failed process is killed, not silently retried in a tight loop. Recorder requests 50 ms buffering and retains 1 second pre-roll. This still decodes captured audio per utterance, **not a fully streaming STT architecture**. Confidence filtering pauses for correction; corrected transcript stays in the voice-command context. Status checks are off the UI thread, bounded, cached when successful; compact layout avoids generating an invisible side rail; Vosk not preloaded at app startup. Accuracy and actual end-to-end latency depend on device, model, audio server and provider. No claim of real mic benchmark.
- Persian: main labels, briefing, editor, menus, alerts and accessibility labels substantially extended. RTL and Jalali remain available; Persian/Arabic digits accepted for recurrence lists. Native tray labels change after app restart. Some legacy messages, user-created category names, OS dialogs, and provider errors can still appear in English.
- AI: local answers for Iran/Qom questions using same-day fetched data only; local week prompt; opt-in note summary. Existing OpenRouter/Groq/NVIDIA and proxy remain; no new external provider is required.

## Testing and limitations

`npm run typecheck`, `npm run build:web`, all 26 Python/JS workflow test commands, and KWin simulation passed in the authoring environment. Node tests are rendering/logic tests, not a screenshot test. Chromium integration attempt timed out. Cargo/Rust toolchain was unavailable; the fixture-based Rust test, native compile, actual network request, audio accuracy/latency and KDE geometry still require verification on GitHub Actions and the installed AppImage. No successful live POST to Time.ir was verified here. Keep the existing AppImage-only workflow and its two serv00 secrets. No schema-breaking data migration.

## Real-device acceptance test

1. Quit old Rooz. Back up `~/.local/share/rooz/rooz.db`, then install the new AppImage via `scripts/install-appimage.sh`. Verify `~/.local/bin/rooz --version` reports 0.5.0.
2. On Today, confirm Iran/Qom card and startup notification; compare times directly with Qom selected on Time.ir. Disable network, re-open the same day, then test after Iran midnight; outdated data must not display.
3. Resize the compact window, F11 in/out, move it and show/hide it. Check no forced topmost state and no resize reset. If KDE is still using an older script, run `~/.local/bin/rooz --install-kde-anchor` and log out/in.
4. Right-click a task/routine/note/checklist row; verify safe actions and keyboard Escape. Create journal and study notes, type while saving, verify no duplicate notes.
5. Set Persian, check RTL labels and Shamsi. Restart app for native tray localization. Try routine dates written with Persian digits.
6. Voice → test mic, choose the correct model/language, compare capture and recognition times. Then use a series of local commands (show routines, today's tasks, Qom prayer times), with and without optional Piper speech. Inspect transcript before accepting writes.
7. Confirm existing GitHub workflow uploads only the AppImage via SERV00_UPLOAD_URL + SERV00_UPLOAD_TOKEN.
