#!/usr/bin/env bash
set -euo pipefail
python3 tests/test_routines_db.py
python3 tests/test_routine_checklists.py
python3 tests/test_ai_storage.py
python3 tests/test_packaging.py
python3 tests/test_desktop_voice.py
python3 tests/test_local_stt.py
python3 tests/test_fast_voice.py
python3 tests/test_natural_voice.py
python3 tests/test_v0410_recovery.py
python3 tests/test_v0411_features.py
python3 tests/test_v0412_core.py
python3 tests/test_v0413_core.py
python3 tests/test_v0414_voice.py
python3 tests/test_v050_native_contract.py
python3 tests/test_v051_stream.py
python3 tests/test_v052_ledger.py
node tests/test_v052_planner.mjs
node tests/test_v053_resize.mjs
TZ=UTC node tests/test_v054_day_lab.mjs
python3 tests/test_v055_browser.py
TZ=UTC node tests/test_v055_briefing.mjs
TZ=America/New_York node tests/test_v055_briefing.mjs
node tests/test_v051_day_tools.mjs
node tests/test_v050_briefing.mjs
python3 tests/test_appimage_runtime.py
python3 tests/test_kde_install.py
python3 tests/test_appimage_updater.py
python3 tests/test_serv00_deploy.py
node tests/test_kwin_anchor.js
node tests/test_transfer.mjs
node tests/test_v0412.mjs
node tests/test_v0412_preview.mjs
node tests/test_v0413.mjs
node tests/test_v0413_preview.mjs
node tests/test_v0413_render.mjs
node tests/test_v057_commands.mjs
python3 tests/test_v057_publish.py
node tests/test_v058_reliability.mjs
python3 tests/test_v058_import_sql.py
python3 tests/test_v059_encoding.py
python3 tests/test_v0510_arch_publish.py
node tests/test_v0511_tasks.mjs
python3 tests/test_v0511_circleci.py
