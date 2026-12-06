#!/usr/bin/env python3
"""Pure local smoke tests for mandatory Serv00 publishing; never contacts a host."""
from pathlib import Path
import os
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = (ROOT / ".github/workflows/build-arch.yml").read_text()
SCRIPT = ROOT / "scripts/publish-serv00.sh"

assert "uses: actions/upload-artifact@v4" not in WORKFLOW, "GitHub storage quota still blocks releases"
assert "bash scripts/publish-serv00.sh ci-dist" in WORKFLOW, "uploader not called by CI"
assert "if: github.event_name != 'pull_request'" in WORKFLOW, "untrusted PR must not use release secrets"
assert "continue-on-error: true" not in WORKFLOW.split("name: Publish release files to Serv00")[-1], "failed publish cannot be ignored"
assert "SERV00_UPLOAD_URL: ${{ secrets.SERV00_UPLOAD_URL }}" in WORKFLOW
assert "SERV00_UPLOAD_TOKEN: ${{ secrets.SERV00_UPLOAD_TOKEN }}" in WORKFLOW
assert subprocess.run(["bash", "-n", str(SCRIPT)], check=False).returncode == 0

with tempfile.TemporaryDirectory(prefix="omniget-serv00-test-") as temp:
    base = Path(temp)
    output = base / "ci-dist"
    output.mkdir()
    for name, data in {
        "omniget-0.9.0.pkg.tar.zst": b"test package content",
        "browser extension.zip": b"test extension content",
        "SHA256SUMS.txt": b"test checksums",
        "BROWSER-EXTENSIONS.md": b"test readme",
    }.items():
        (output / name).write_bytes(data)

    fake_bin = base / "bin"
    fake_bin.mkdir()
    log = base / "curl-argv.log"
    fake_curl = fake_bin / "curl"
    fake_curl.write_text("#!/bin/sh\nprintf '%s\\n' \"$@\" >> \"$OMNIGET_CURL_TEST_LOG\"\nexit \"${OMNIGET_CURL_TEST_EXIT:-0}\"\n")
    fake_curl.chmod(0o755)

    env = os.environ.copy()
    env.update({
        "PATH": str(fake_bin) + os.pathsep + env.get("PATH", ""),
        "SERV00_UPLOAD_URL": "https://example.invalid/api/uploader.php",
        "SERV00_UPLOAD_TOKEN": "fake-unit-test-token",
        "GITHUB_REPOSITORY": "test/omniget",
        "GITHUB_RUN_ID": "25",
        "GITHUB_SHA": "abcdef12345",
        "GITHUB_REF_NAME": "main",
        "GITHUB_WORKFLOW": "Test",
        "OMNIGET_CURL_TEST_LOG": str(log),
    })

    def execute(overrides=None):
        settings = {**env, **(overrides or {})}
        return subprocess.run(["bash", str(SCRIPT), str(output)], env=settings,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, check=False)

    success = execute()
    assert success.returncode == 0, success.stderr
    args = log.read_text()
    assert args.count("--fail-with-body") == 4, "every file in ci-dist must be sent"
    for file in output.iterdir():
        assert "file=@" + str(file) in args, f"missing upload: {file.name}"
    assert "sha256=" in args and "size=" in args, "no integrity metadata"
    assert "?api=upload" in args, "incompatible with previous PHP upload endpoint"
    assert "Authorization: Bearer fake-unit-test-token" in args
    assert execute({"SERV00_UPLOAD_URL": ""}).returncode != 0, "missing secret went unnoticed"
    assert execute({"SERV00_UPLOAD_URL": "http://example.invalid"}).returncode != 0, "plaintext upload allowed"
    assert execute({"OMNIGET_CURL_TEST_EXIT": "22"}).returncode != 0, "HTTP failures were ignored"

print("Serv00 publish PASS: no artifact quota, trusted-run gate, all files, integrity, secret/HTTPS checks, failure propagation")
