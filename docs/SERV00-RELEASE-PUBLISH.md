# OmniGet: publish GitHub CI builds directly to Serv00

## Why the old workflow failed

`actions/upload-artifact@v4` failed with `Artifact storage quota has been hit` *after* the package build had produced seven files. Since the old workflow tried GitHub artifact storage before Serv00, the later PHP upload was never executed.

This release removes the GitHub artifact action entirely. The trusted push/dispatch build calls `scripts/publish-serv00.sh ci-dist` and publishes every file in the folder, including the checksums, to the existing Serv00 multipart endpoint. Upload failure correctly fails publishing. Pull requests never receive upload secrets or publish files.

## Existing Serv00 uploader

If your current PHP endpoint accepts:

- `POST https://<your-Serv00-host>/<path-to-uploader>.php?api=upload`
- Header `Authorization: Bearer <your-token>`
- Multipart field `file=@<filename>`

then **you do not need to replace your PHP code**. The new CI uploader preserves that contract and adds optional `sha256`, `size`, and `run_attempt` fields, along with the existing repository, branch, commit, run ID, workflow and tag fields. Your endpoint may ignore unknown extra fields.

In the GitHub repository's **Settings → Secrets and variables → Actions**, define:

| Secret | Value |
| --- | --- |
| `SERV00_UPLOAD_URL` | HTTPS URL of the PHP script, **without** `?api=upload` |
| `SERV00_UPLOAD_TOKEN` | A long random Bearer token also configured on the Serv00 PHP endpoint |

Example URL shape, replace with your real existing path:

`https://api.aasoft-com.serv00.net/omniget/upload.php`

Do not commit the token, put it in the URL, add it to an Actions artifact, or paste it into a public issue.

## Optional reference PHP receiver

If you do not have a working uploader, use `deployment/serv00/upload.php` as a drop-in receiver:

1. Upload it into a public PHP-served folder such as `public_html/omniget/upload.php`.
2. Set a server-side `OMNIGET_UPLOAD_TOKEN` environment variable, or create a file named `.omniget-upload-token` in the path defined by `dirname(__DIR__, 2)` in the PHP script. With the example deployment directory, this file is **outside** `public_html`.
3. Generate a high-entropy token, for example `openssl rand -hex 32`, and protect the token file with permissions restricting it to your account. Store the **same token** in GitHub `SERV00_UPLOAD_TOKEN`.
4. Ensure the PHP process can create and write the `releases/` subfolder alongside `upload.php`; it will store each attempt under `releases/<run_id>-<run_attempt>/`.
5. Set the exact HTTPS URL of this `upload.php` in `SERV00_UPLOAD_URL`.

The reference receiver verifies Bearer authentication, release filename allowlists, declared file size, SHA-256, run identity and target-path safety. It is idempotent for repeated uploads of identical bytes. It does not accept PHP/code files as release outputs. This sample is not installed or deployed to your Serv00 host automatically.

## Large Arch packages: PHP limits

For files larger than the default PHP upload limits, adjust Serv00's PHP configuration. Serv00's published documentation says PHP settings can be controlled from `/usr/home/LOGIN/.user.ini` for your actual `LOGIN`.

Example values **only if your host account permits them**:

```ini
upload_max_filesize = 1024M
post_max_size = 1100M
max_execution_time = 1800
max_input_time = 1800
```

PHP configuration and web-server request-size limits are separate: a `413 Request Entity Too Large` may be emitted before PHP starts, and changing `.user.ini` cannot necessarily override an upstream reverse-proxy limit. If your hosting account cannot accept files this large, use an appropriately sized external object store or implement a chunked upload protocol on both sender and receiver. Do not split a tar/ZIP into parts and publish them as if they were complete packages.

## What the workflow publishes

All regular files at the top level of `ci-dist/`, currently including:

- Arch `.pkg.tar.zst` package
- Chromium ZIP
- Firefox unsigned XPI
- Optional Firefox signed XPI if signing secrets are configured
- `omniget-<version>-complete-build.zip`
- `SHA256SUMS.txt`
- `BROWSER-EXTENSIONS.md`

The server's storage availability, HTTP limits, TLS configuration and current endpoint behavior still require a live deployment test. This environment does **not** have Serv00 credentials, so none of the above changes were uploaded to the host.

## Local preflight (does not contact Serv00)

```bash
python3 tests/test-serv00-publish.py
python3 scripts/check-project.py
```

The tests substitute a fake `curl` executable to verify correct multipart arguments and failure propagation without uploading anything.

## If publishing fails again

- **Missing secrets:** verify both names exactly, under the repository's Actions secrets.
- **401:** the Bearer token stored in GitHub differs from what the PHP receiver expects, or the Authorization header is not forwarded to PHP.
- **413:** PHP's `post_max_size`/`upload_max_filesize` or the web server's request limit is too small.
- **409:** the same run and attempt already contains a file with a different SHA-256. Re-run with a new attempt or inspect the existing output before replacing it.
- **500:** check Serv00 disk quota, `releases/` permissions and the PHP error log.
- **Timeout:** check HTTPS connectivity and shared-host execution limits. The CI uploader retries transient failures up to three times.

### Storage policy

This workflow is intentionally **Serv00-only**. GitHub Actions stores logs and job execution metadata, but it no longer creates downloadable GitHub Actions build artifacts. Do not use `actions/upload-artifact` elsewhere in the same job if the aim is to avoid the artifact-storage quota entirely.
