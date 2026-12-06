#!/usr/bin/env python3
"""Fast CI invariants for OmniGet before expensive native builds."""
from __future__ import annotations
import json, py_compile, re, sys
from pathlib import Path
from tauri_resource_checks import missing_resource_globs
from tauri_versions import validate_project as validate_tauri_versions

ROOT=Path(__file__).resolve().parents[1]
errors:list[str]=[]
required=[
  "package.json","index.html","src/main.ts","src/styles.css","src/env.d.ts",
  "src-tauri/Cargo.toml","src-tauri/tauri.conf.json","src-tauri/resources/bin/README.md","src-tauri/src/lib.rs","src-tauri/src/models.rs",
  "src-tauri/src/engine/http.rs","src-tauri/src/youtube.rs","src-tauri/src/social.rs","src-tauri/src/proxy_core.rs","src-tauri/src/telegram.rs","src-tauri/src/media.rs",
  "src-tauri/src/bridge.rs","src-tauri/src/capture_window.rs","src-tauri/src/web_lab.rs","src-tauri/src/postprocess.rs",
  "src-tauri/python/telegram_worker.py","src-tauri/python/web_lab_worker.py",
  "extensions/chromium/manifest.json","extensions/chromium/background.js","extensions/chromium/content.js",
  "extensions/firefox/manifest.json","extensions/firefox/background.js","extensions/firefox/content.js",
  "extensions/chromium/icon-128.png","extensions/firefox/icon-128.png",
  "scripts/smoke-web-lab.py","tests/browser-bridge.test.mjs","scripts/test-content-dom.py","scripts/test-popup-dom.py",
  "scripts/bootstrap-arch.sh","tests/test-arch-bootstrap.py",
  "scripts/tauri_versions.py","tests/test-tauri-versions.py",
  "tests/test-scheduler-performance.py",
  "scripts/publish-serv00.sh","tests/test-serv00-publish.py","deployment/serv00/upload.php","docs/SERV00-RELEASE-PUBLISH.md",
  "tests/browser-lifecycle.test.mjs","tests/social-studio.test.mjs","tests/test-telegram-safety.py","tests/test-telegram-operations.py","tests/test-browser-lab.py","tests/browser-lab/server.py","tests/browser-lab/index.html",
  "docs/INTELLIGENCE-0.10.0.md",
  "docs/SCHEDULER-0.11.0.md",
  ".github/workflows/build-arch.yml","src-tauri/icons/icon.png","packaging/BROWSER-EXTENSIONS.md","docs/PRODUCT-VISION.md",
]
for rel in required:
  if not (ROOT/rel).is_file(): errors.append(f"missing required file: {rel}")

for rel in ["package.json","tsconfig.json","src-tauri/tauri.conf.json","src-tauri/capabilities/default.json","extensions/chromium/manifest.json","extensions/firefox/manifest.json"]:
  try: json.loads((ROOT/rel).read_text())
  except Exception as exc: errors.append(f"invalid JSON {rel}: {exc}")

icon=ROOT/"src-tauri/icons/icon.png"
if icon.is_file() and (not icon.read_bytes().startswith(b"\x89PNG\r\n\x1a\n") or icon.stat().st_size<128): errors.append("invalid Tauri PNG icon")
try:
  package=json.loads((ROOT/"package.json").read_text())
  conf=json.loads((ROOT/"src-tauri/tauri.conf.json").read_text())
  cargo=(ROOT/"src-tauri/Cargo.toml").read_text()
  ff=json.loads((ROOT/"extensions/firefox/manifest.json").read_text())
  ch=json.loads((ROOT/"extensions/chromium/manifest.json").read_text())
  if "icons/icon.png" not in conf.get("bundle",{}).get("icon",[]): errors.append("bundle.icon must contain icons/icon.png")
  for pattern in missing_resource_globs(ROOT / "src-tauri", conf.get("bundle", {}).get("resources", [])):
    errors.append(f"Tauri bundle.resources glob has no matching file (cargo test will fail): {pattern}")
  asset=conf.get("app",{}).get("security",{}).get("assetProtocol",{})
  if asset.get("enable") is not True: errors.append("Tauri asset protocol must be enabled for Telegram previews")
  if "$APPDATA/telegram/previews/**/*" not in asset.get("scope",[]): errors.append("Tauri asset protocol must scope Telegram preview cache")
  cargo_ver=re.search(r'^version\s*=\s*"([^"]+)"',cargo,re.M)
  versions={package["version"],conf["version"],ff["version"],ch["version"],cargo_ver.group(1) if cargo_ver else "missing"}
  if versions != {package["version"]}: errors.append(f"release version mismatch: {versions}")
except Exception as exc: errors.append(f"version/config check failed: {exc}")

try:
  errors.extend(validate_tauri_versions(ROOT))
except Exception as exc:
  errors.append(f"Tauri version alignment check failed: {exc}")

for rel in ["src-tauri/python/telegram_worker.py","src-tauri/python/web_lab_worker.py"]:
  try: py_compile.compile(str(ROOT/rel),doraise=True)
  except Exception as exc: errors.append(f"python compile failed {rel}: {exc}")

workflow=(ROOT/".github/workflows/build-arch.yml").read_text()
serv00_uploader=(ROOT/"scripts/publish-serv00.sh").read_text()
for bad in ["run: cargo build --release --manifest-path src-tauri/Cargo.toml", "uses: actions/upload-artifact@v4"]:
  if bad in workflow: errors.append(f"forbidden workflow token: {bad}")
for token in [
  "cargo fmt --manifest-path src-tauri/Cargo.toml --all","cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check",
  "npm run tauri -- build --no-bundle","makepkg --noconfirm --cleanbuild --clean --nodeps","pacman -Qip",
  "bash scripts/bootstrap-arch.sh","python tests/test-arch-bootstrap.py","python tests/test-serv00-publish.py",
  "SERV00_UPLOAD_URL","SERV00_UPLOAD_TOKEN","bash scripts/publish-serv00.sh ci-dist",
  "deno-x86_64-unknown-linux-gnu.zip","usr/lib/omniget/resources/bin/deno",
  "--name web-lab-worker","--collect-all playwright","usr/lib/omniget/resources/bin/web-lab-worker",
  "depends=('webkit2gtk-4.1' 'gtk3' 'ffmpeg' 'libarchive')",
  "node --check extensions/chromium/content.js","node --check extensions/firefox/content.js",
  "python scripts/smoke-web-lab.py","node tests/browser-lifecycle.test.mjs","python tests/test-browser-lab.py",
  "python tests/test-tauri-resources.py",
  "python tests/test-tauri-versions.py","python scripts/tauri_versions.py --installed",
  "python tests/test-scheduler-performance.py",
  "omniget-firefox-extension-${VERSION}-unsigned.xpi","AMO_JWT_ISSUER","AMO_JWT_SECRET",
]:
  if token not in workflow: errors.append(f"workflow missing: {token}")
for token in ['${SERV00_UPLOAD_URL}?api=upload','Authorization: Bearer ${SERV00_UPLOAD_TOKEN}',
              'sha256=', 'size=', '--proto', '--tlsv1.2', 'sort -z']:
  if token not in serv00_uploader: errors.append(f"Serv00 uploader missing: {token}")
serv00_php=(ROOT/"deployment/serv00/upload.php").read_text()
for token in ["hash_equals", "hash_file('sha256'", "is_uploaded_file", "move_uploaded_file", "flock", ".omniget-upload-token"]:
  if token not in serv00_php: errors.append(f"Serv00 receiver missing safety check: {token}")

cargo_toml=(ROOT/"src-tauri/Cargo.toml").read_text()
if '"protocol-asset"' not in cargo_toml: errors.append("Tauri protocol-asset Cargo feature is required for Telegram previews")
build_rs=(ROOT/"src-tauri/build.rs").read_text()
for token in ["PROFILE","tauri_build::is_dev()","npm run tauri -- build --no-bundle"]:
  if token not in build_rs: errors.append(f"release guard missing: {token}")

try:
  ff=json.loads((ROOT/"extensions/firefox/manifest.json").read_text()); ch=json.loads((ROOT/"extensions/chromium/manifest.json").read_text())
  for m in [ff,ch]:
    if m.get("manifest_version")!=3 or m.get("name")!="OmniGet Integration": errors.append("unexpected browser manifest identity")
    scripts=m.get("content_scripts",[])
    if not any("content.js" in x.get("js",[]) for x in scripts): errors.append("browser manifest must inject content.js")
    if "webRequest" not in m.get("permissions",[]): errors.append("browser manifest must allow webRequest discovery")
    if "alarms" not in m.get("permissions",[]): errors.append("browser manifest must allow heartbeat alarms")
    if not any(x.get("all_frames") is True for x in scripts): errors.append("browser content discovery must run in all frames")
  if any(str(v).lower().endswith(".svg") for v in ch.get("icons",{}).values()): errors.append("Chromium manifest icons must be raster PNG")
  if any("127.0.0.1:" in str(x) for m in [ff,ch] for x in m.get("host_permissions",[])): errors.append("localhost permission must not pin a bridge port")
  gecko=ff["browser_specific_settings"]["gecko"]
  if float(gecko.get("strict_min_version","0"))<142: errors.append("Firefox min version must be >=142")
  required_data=set(gecko.get("data_collection_permissions",{}).get("required",[]))
  if not {"authenticationInfo","browsingActivity"}.issubset(required_data): errors.append("Firefox data collection disclosure incomplete")
except Exception as exc: errors.append(f"browser manifest check failed: {exc}")

frontend=(ROOT/"src/main.ts").read_text(); lib=(ROOT/"src-tauri/src/lib.rs").read_text(); css=(ROOT/"src/styles.css").read_text()
commands=set(re.findall(r'call(?:<[^>]+>)?\(\s*["\']([a-zA-Z0-9_]+)["\']',frontend))
handlers=set(re.findall(r"commands::([a-zA-Z0-9_]+)",lib))
missing=sorted(commands-handlers)
if missing: errors.append("frontend invokes unregistered commands: "+", ".join(missing))

source_names=[
 "src-tauri/src/youtube.rs","src-tauri/src/bridge.rs","src-tauri/src/capture_window.rs","src-tauri/src/web_lab.rs","src-tauri/src/media.rs","src-tauri/src/engine/http.rs",
 "src-tauri/src/automation.rs","src-tauri/src/queue.rs","src-tauri/src/postprocess.rs","src-tauri/src/commands.rs","src-tauri/src/db.rs","src-tauri/src/state.rs","src-tauri/src/social.rs","src-tauri/src/proxy_core.rs",
 "src-tauri/python/telegram_worker.py","src-tauri/python/web_lab_worker.py",
 "extensions/chromium/background.js","extensions/chromium/content.js","extensions/firefox/background.js","extensions/firefox/content.js","src/main.ts"
]
sources={p:(ROOT/p).read_text() for p in source_names}
# Firefox AMO lint treats dynamic innerHTML assignments as warnings, and CI
# correctly makes warnings fatal. Keep browser UI built with safe DOM APIs.
for browser in ("firefox", "chromium"):
  extension_js=sources[f"extensions/{browser}/content.js"]
  if re.search(r"\.(?:innerHTML|outerHTML)\s*=|\binsertAdjacentHTML\s*\(", extension_js):
    errors.append(f"{browser} content script uses an unsafe HTML injection sink; use textContent / createElement")
if sources["extensions/firefox/content.js"] != sources["extensions/chromium/content.js"]:
  errors.append("Firefox and Chromium media overlay implementations differ; review parity")
checks={
  "scrollable WebKit shell": all(x in css for x in [".main{min-width:0;min-height:0;height:100%;overflow:hidden", ".view{min-width:0;min-height:0;overflow-y:auto"]),
  "profile-aware YouTube cookies": all(x in sources["src-tauri/src/youtube.rs"] for x in ["cookies.sqlite","Network/Cookies","--cookies-from-browser","preferred_sources"]),
  "YouTube channel lens": all(x in sources["src-tauri/src/youtube.rs"] for x in ["videos","shorts","streams","playlists","collect_playlist_entries","dedupe_entries"]),
  "separate focused capture window": all(x in sources["src-tauri/src/capture_window.rs"] for x in ["WebviewWindowBuilder","always_on_top(true)","focused(true)","set_focus","WindowEvent::Destroyed","rejected"]),
  "browser ask takeover": all(x in sources["src-tauri/src/bridge.rs"] for x in ["/offer","/status","capture_window::show"]),
  "browser resource radar": all(x in sources["src-tauri/src/bridge.rs"] for x in ["/discover","browser-resources"]) and "PerformanceObserver" in sources["extensions/chromium/content.js"],
  "selected-link scanner": "omniget-selection" in sources["extensions/chromium/background.js"] and "omnigetSelection" in sources["extensions/chromium/content.js"],
  "stream manifests use media engine": '"youtube" | "media"' in sources["src-tauri/src/queue.rs"] and "generic_media" in sources["src-tauri/src/commands.rs"] and "--add-headers" in sources["src-tauri/src/youtube.rs"],
  "Playwright smart browser": all(x in sources["src-tauri/python/web_lab_worker.py"] for x in ["playwright.async_api","network-response","Smart interaction","max_depth","Merged shallow crawler results"]),
  "Telegram global search": "method_global_search" in sources["src-tauri/python/telegram_worker.py"] and "Saved Messages" in frontend,
  "Telegram conditional responder": "method_scan_reply_rule" in sources["src-tauri/python/telegram_worker.py"] and "render_reply_template" in sources["src-tauri/src/automation.rs"],
  "Telegram responder fresh cursor guard": "date.timestamp() < created" in sources["src-tauri/python/telegram_worker.py"] and "created_at" in sources["src-tauri/src/automation.rs"] and "reply_candidate" in sources["src-tauri/python/telegram_worker.py"],
  "rich media lab": all(x in sources["src-tauri/src/media.rs"] for x in ["compress-av1","burn-subtitles","watermark","concat-two","normalize-audio","waveform"]),
  "bandwidth modes": "bandwidth_mode" in sources["src-tauri/src/engine/http.rs"] and "Traffic mode" in frontend,
  "smart categories": "smart_output_dir" in sources["src-tauri/src/commands.rs"] and "Smart organization" in frontend,
  "checksum/archive postprocess": "Sha256" in sources["src-tauri/src/postprocess.rs"] and "auto_extract_archives" in sources["src-tauri/src/postprocess.rs"],
  "duplicate URL policy": "duplicate_policy" in sources["src-tauri/src/bridge.rs"] and "Duplicate URL behavior" in frontend,
  "command palette": "showCommandPalette" in frontend and "Ctrl/⌘ K" in frontend,
  "persistent YouTube draft": "youtubeUrl" in frontend and "saveDrafts" in frontend,
  "queue Tauri runtime": "tauri::async_runtime::spawn(async move" in sources["src-tauri/src/queue.rs"],
  "automation Tauri runtime": "tauri::async_runtime::spawn(async move" in sources["src-tauri/src/automation.rs"],
  "bridge Tauri runtime": "tauri::async_runtime::spawn(async move" in sources["src-tauri/src/bridge.rs"],
  "HTTP has no total transfer timeout": ".timeout(Duration::from_secs(180))" not in sources["src-tauri/src/engine/http.rs"] and "BODY_IDLE_TIMEOUT" in sources["src-tauri/src/engine/http.rs"],
  "HTTP loopback proxy fails fast": all(x in sources["src-tauri/src/engine/http.rs"] for x in ["ensure_proxy_reachable", "TcpStream::connect", "within 900 ms"]),
  "HTTP single-stream recovery": all(x in sources["src-tauri/src/engine/http.rs"] for x in ["stream_download_once", "is_retryable_stream_error", "Restarting the stream automatically"]),
  "HTTP streams range progress": all(x in sources["src-tauri/src/engine/http.rs"] for x in ["fetch_range_into_file","write_all_at","downloaded.fetch_add","RANGE_UNSUPPORTED"]),
  "HTTP mirror failover": all(x in sources["src-tauri/src/engine/http.rs"] for x in ["candidate_urls","All {} download source(s) failed","mirrors"]),
  "Download Doctor": "diagnose_url" in frontend and "commands::diagnose_url" in lib and "pub async fn diagnose" in sources["src-tauri/src/engine/http.rs"],
  "YouTube dual-stream progress": all(x in sources["src-tauri/src/youtube.rs"] for x in ["OMNIGET_PROGRESS","err_lines.next_line()","out_lines.next_line()","--no-simulate"]),
  "YouTube targeted cookie fallback": all(x in sources["src-tauri/src/youtube.rs"] for x in ["cookie_fallback_error", "!cookie_fallback_error(&message)", "ensure_proxy_reachable"]),
  "browser approved pairing heartbeat": all(x in sources["src-tauri/src/bridge.rs"] for x in ["/pair","/heartbeat","chrome-extension","moz-extension","pairing_until.compare_exchange"]) and all(x in sources["extensions/chromium/background.js"] for x in ["ensurePair","omniget-heartbeat","/heartbeat"]),
  "browser offer metadata hydration": all(x in sources["extensions/chromium/background.js"] for x in ["hydrateDownload", "hasUsefulMeta", "safePause(created.id)"]) and "hydrateDownload" in sources["extensions/firefox/background.js"],
  "browser all-frame discovery": all(json.loads((ROOT/m).read_text()).get("content_scripts", [{}])[0].get("all_frames") is True for m in ["extensions/chromium/manifest.json","extensions/firefox/manifest.json"]),
  "Playwright deep visibility": all(x in sources["src-tauri/python/web_lab_worker.py"] for x in ['accept_downloads=True','service_workers="block"','page.on("download"','page.frames']),
  "dashboard counts starting jobs": "status IN ('starting','downloading')" in sources["src-tauri/src/db.rs"],
  "live queue errors surface immediately": all(x in frontend for x in ["insertAdjacentHTML(\"beforeend\"", "Download error", "Preparing / authenticating"]),
  "browser requested filename is honored": "requested_filename" in sources["src-tauri/src/engine/http.rs"] and sources["src-tauri/src/commands.rs"].count("requested_filename") >= 2,
  "postprocess failures are terminal": "!matches!(status,\"paused\"|\"cancelled\"|\"failed\")" in sources["src-tauri/src/queue.rs"] and "completed_at:Some(None)" in sources["src-tauri/src/queue.rs"],
  "social URL routes via media engine": all(x in sources["src-tauri/src/commands.rs"] for x in ["social::platform(url)","social::platform(&raw)","social::platform(&item.url)","social::platform(&capture.url)"]) and '"youtube" | "media"' in sources["src-tauri/src/queue.rs"],
  "social inspection and preview": "pub async fn inspect" in sources["src-tauri/src/social.rs"] and "renderSocial" in frontend and "social-post" in sources["extensions/chromium/content.js"],
  "bot token only in RPC": 'method_login_bot' in sources["src-tauri/python/telegram_worker.py"] and 'sign_in(bot_token=token)' in sources["src-tauri/python/telegram_worker.py"] and 'telegram_login_bot' in sources["src-tauri/src/commands.rs"],
  "managed Xray loopback": all(x in sources["src-tauri/src/proxy_core.rs"] for x in ['"listen":"127.0.0.1"','mode(0o600)','impl Drop for RunningCore','pub fn sanitize_config']),
  "batch UI coalescing": 'scheduleAddedJobsRefresh' in frontend and '},220);' in frontend,
}
for label,ok in checks.items():
  if not ok: errors.append(f"product invariant failed: {label}")

# Axum Router::with_state owns its argument. Moving bridge here breaks
# the later fallback-port and listener-status operations in spawn().
bridge_source = sources["src-tauri/src/bridge.rs"]
if re.search(r"\.with_state\s*\(\s*bridge\s*\)", bridge_source):
  errors.append("Rust E0382: bridge state moved into Axum router; use .with_state(bridge.clone())")
if not re.search(r"\.with_state\s*\(\s*bridge\.clone\(\)\s*\)", bridge_source):
  errors.append("Rust bridge must retain its state after constructing the Axum router")

# Rust regressions caught by the first v0.3.0 native compile. Keep these
# source-level guards so the same ownership/lifetime mistakes cannot be
# reintroduced before the expensive Arch cargo job runs.
postprocess=sources["src-tauri/src/postprocess.rs"]
web_lab=sources["src-tauri/src/web_lab.rs"]
capture_window=sources["src-tauri/src/capture_window.rs"]
youtube=sources["src-tauri/src/youtube.rs"]
if "Command::new(tool)" in postprocess:
  errors.append("Rust regression: archive tool PathBuf is moved while its file-name borrow is alive")
if "Command::new(&tool)" not in postprocess or "let is_7z" not in postprocess:
  errors.append("Rust regression: archive extractor must borrow the resolved tool path after owning the 7z decision")
if not all(token in web_lab for token in ['let message = value', 'unwrap_or("Smart Browser failed")', '.to_owned();', 'anyhow!(message)']):
  errors.append("Rust regression: Smart Browser error must be owned before anyhow! requires a 'static error")
if "let mut captures = state.pending_captures.lock();" not in capture_window:
  errors.append("Rust regression: capture close handler must bind the MutexGuard before get_mut")
if "path::{Path, PathBuf}" in youtube:
  errors.append("Rust regression: youtube.rs contains the removed unused PathBuf import")


# The old legacy manifest caused nine Dependabot alerts, despite not being used
# by the production Telegram sidecar. Catch accidental reintroduction.
legacy_reqs=(ROOT/"legacy/telegram-cli/requirements.txt").read_text()
if re.search(r"^\s*urllib3\s*[=<>]", legacy_reqs, re.M):
  errors.append("legacy CLI must not reintroduce the unused urllib3 dependency")
if "python-dotenv==1.2.2" not in legacy_reqs:
  errors.append("legacy python-dotenv must remain on the patched version")
if "archlinux:base-devel" not in workflow: errors.append("Arch CI must use the base-devel image")
if "if: github.event_name != 'pull_request'" not in workflow: errors.append("Serv00 release upload must never run on untrusted pull requests")
if "Set both SERV00_UPLOAD_URL and SERV00_UPLOAD_TOKEN" not in serv00_uploader: errors.append("Serv00 release must require both upload secrets")
bootstrap=(ROOT/"scripts/bootstrap-arch.sh").read_text()
if not all(token in bootstrap for token in ["-Syyu", "--noconfirm", "geo.mirror.pkgbuild.com", "mirrors.kernel.org", "mirror.rackspace.com", "noto-fonts", "pipewire-jack"]):
  errors.append("Arch bootstrap must perform full upgrades with independent mirror failover and explicit providers")
if "omnigetCaptureMedia" not in (ROOT/"extensions/chromium/content.js").read_text():
  errors.append("Media Lens inline download control missing")
if "omnigetGetCandidates" not in (ROOT/"extensions/chromium/popup.js").read_text():
  errors.append("Media Lens resource-list popup missing")

# Never retain passive discovery credentials on disk (including pre-0.6 upgrades).
db_text=(ROOT/"src-tauri/src/db.rs").read_text()
if "UPDATE browser_resources SET cookies='' WHERE cookies<>''" not in db_text:
  errors.append("DB migration must purge old passive-discovery cookies")
if "cookies=CASE WHEN excluded.cookies" in db_text or "cookies:item.cookies.clone()" in db_text:
  errors.append("passive browser-resource database must not retain browsing cookies")

if errors:
  print("OmniGet static checks FAILED",file=sys.stderr)
  for e in errors: print("  -",e,file=sys.stderr)
  raise SystemExit(1)
print(f"OmniGet static checks passed ({len(required)} files, {len(commands)} frontend commands, {len(checks)} product invariants).")
