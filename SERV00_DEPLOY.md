# Rooz 0.5.10: Arch AppImage publishing

The only CI job builds the Linux x86_64 AppImage inside `archlinux:base-devel` on GitHub's hosted Docker runner. No Ubuntu userland compilation, Windows installer, native Arch package or Actions Artifacts. Every push to main/master, v* tag or manual run builds, tests, verifies and attempts publication automatically. No publish checkbox is required. A tag must match package.json. A failed build or verifier prevents publication.

## Existing settings

- `SERV00_UPLOAD_URL`: HTTPS base URL or `ci.php` endpoint.
- `SERV00_UPLOAD_TOKEN`: existing bearer token.
- GitHub Releases uses the automatic `GITHUB_TOKEN` with workflow `contents: write`; no additional PAT required if repository policy permits release creation.

The same AppImage and SHA-256 sidecar are sent to both destinations using `scripts/publish-build.py`. GitHub release tag: `build-v<VERSION>-<RUN_ID>-<RUN_ATTEMPT>` (prerelease). This avoids overwriting bytes from previous builds. The Serv00 API receives a multipart file field named `file`, with existing repository, branch, commit, run, workflow, job, tag and sha256 metadata. HTTP 2xx plus JSON success is required. The sidecar must also be accepted by the server. Server-side checksums and public download availability are not established by the local client alone.

Each file/destination gets a separate Job Summary row. A missing secret, HTTP rejection or GitHub failure is reported, not treated as a failed compilation, and cannot block the other destination. An incomplete publication also raises a GitHub warning. No artifacts are retained by Actions. Check the release list or Serv00 dashboard if no direct safe URL is returned. If both destinations fail, rerun after correcting configuration; do not assume the runner's local binary can be recovered.

Troubleshooting: 401/403 check token or policy; 413 check PHP/proxy size limits; invalid JSON or 200 with ok:false is rejected. The client never prints bearer tokens or server response bodies. No production uploads are performed by local regression tests.
