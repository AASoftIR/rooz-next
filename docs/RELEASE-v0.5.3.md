# Rooz 0.5.3 — directional resize build hotfix

The 0.5.2 native compilation failed because `tauri::ResizeDirection` and `WebviewWindow::start_resize_dragging` are not exposed by the API used by the project. The corrected frontend calls Tauri's documented `window.getCurrentWindow().startResizeDragging(direction)` API via the enabled global Tauri object. The capability `main-resize` permits just that native operation on the main window. The backend `prepare_resize` command prevents dragging during fullscreen and cancels stale restoration requests.

Reference: https://v2.tauri.app/reference/javascript/api/namespacewindow/#startresizedragging

## Verification
- `npm run typecheck` and `npm run build:web` passed.
- All 31 configured Python/JavaScript regression commands passed, including the new eight-direction API mock and KWin geometry simulation.
- The actual Rust toolchain and native KDE session are unavailable here. The GitHub Actions cargo test and AppImage build remain mandatory gates; no tests were disabled.

## Install
Use the unchanged AppImage-only workflow with existing SERV00_UPLOAD_URL and SERV00_UPLOAD_TOKEN secrets. After successful upload, quit the old instance and run `bash scripts/install-appimage.sh ~/Downloads/Rooz_0.5.3_amd64.AppImage`.

Test left and top edges, all corners, then enter and exit fullscreen. Confirm the saved compact size and that other windows are not kept below Rooz. This is a build/API hotfix, not a measured desktop or voice performance release. Existing data and Nova are unchanged.
