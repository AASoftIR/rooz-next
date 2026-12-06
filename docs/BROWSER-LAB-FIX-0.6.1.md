# OmniGet 0.6.1 — Browser Lab CI Failure / Root Cause / Fix

## GitHub Actions failure

The invariant job passed the static checks, Arch bootstrap tests, Smart Browser smoke, 14 Bridge regression assertions, and both browser lifecycle suites. It then failed in `tests/test-browser-lab.py` at `GET /sample.zip` with `HTTP Error 404: File not found`.

## Reproduced root cause

The v0.6.0 source ZIP contained `tests/browser-lab/sample.zip`, but the repository's `.gitignore` includes `*.zip`, so a newly added test asset wasn't present in a normal GitHub checkout. `SimpleHTTPRequestHandler` responded with 404 for `/sample.zip`. `/api/attachment` was also broken because it read the same unavailable file from disk. This was a build-test fixture issue, not evidence that the Rust downloader or browser extension failed to compile.

## Fix

`tests/browser-lab/server.py` now uses `io.BytesIO` plus `zipfile.ZipFile` to generate a real, valid ZIP in memory, at runtime. `GET /sample.zip` serves it as `application/zip`; `/api/attachment` serves it as an attachment with `application/octet-stream`. No binary ZIP file needs to be committed; the global `*.zip` ignore rule can remain in place.

The same local fixture server now supports `HEAD` and HTTP single-byte-range requests on those endpoints and `/api/media`, including 206 responses and 416 for unsatisfiable ranges. This is more representative of a downloader probing a resource before downloading.

`tests/test-browser-lab.py` additionally verifies the ZIP structure with Python `zipfile`, archive content, HEAD responses, 206 responses and 416 error status. The CI workflow already runs this test in the early Repository invariant checks step, so no extra CI action or dependency is required.

## Validation

- Reproduced v0.6.0 404 by removing the ignored `sample.zip` from the extracted archive and running the original test.
- Fixed test: 7 local HTTP routes, ZIP integrity, HEAD, partial ranges and invalid-range behavior all pass **with no file on disk**.
- Existing tests: `scripts/check-project.py`, `tests/browser-bridge.test.mjs`, `tests/browser-lifecycle.test.mjs`, `scripts/smoke-web-lab.py`, and `tests/test-arch-bootstrap.py` pass on the patched source.
- These checks do **not** prove completion of the full Tauri native build or installed browser-to-desktop integration.

## Apply to your repo

If you are already on 0.6.0, copy only `tests/browser-lab/server.py` and `tests/test-browser-lab.py` from the hotfix into the corresponding tracked paths. Commit and push. You do not need to force-add `sample.zip`, disable CI, relax browser extension lint, or change the production downloader.

For a complete patched source release, use 0.6.1, which also increments version metadata consistently.
