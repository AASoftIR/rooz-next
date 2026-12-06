# Contributing

Use feature branches and pull requests. Keep `src-tauri`, the TypeScript frontend, and Chromium/Firefox behavior consistent. Do not commit local databases, sessions, `.env` files, proxy profiles, signed URLs or build output.

Local checks (from the project root):

```sh
python3 scripts/check-public-safety.py
python3 scripts/check-project.py
python3 tests/test-public-safety.py
node tests/browser-security.test.mjs
node tests/browser-lifecycle.test.mjs
node tests/media-intelligence.test.mjs
npm install
npm run check
npm run build
cargo test --manifest-path src-tauri/Cargo.toml
npx web-ext lint --source-dir extensions/firefox --warnings-as-errors
```

Use the browser lab (`python3 tests/browser-lab/server.py`) and synthetic data for bugs. Do not disable warnings, relax security gates, or submit real session data to make tests pass. For security issues follow [SECURITY.md](SECURITY.md). Native test results, limitations and performance measurements should be included with changes.
