#!/usr/bin/env python3
"""Reproducible localhost-only media fixture, with no checked-in ZIP binaries."""
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from io import BytesIO
from pathlib import Path
from urllib.parse import urlparse
from zipfile import ZIP_DEFLATED, ZipFile
import re
import sys

DIR = Path(__file__).resolve().parent


def make_sample_zip() -> bytes:
    """Construct a valid, deterministic ZIP even after a clean git checkout.

    In v0.6.0 sample.zip was present in the distributed source archive but was
    omitted from Git because .gitignore contains '*.zip'. Both the test route
    and /api/attachment therefore returned 404/500 in GitHub Actions.
    """
    stream = BytesIO()
    with ZipFile(stream, 'w', compression=ZIP_DEFLATED) as archive:
        archive.writestr('omniget-test.txt', 'OmniGet browser lab synthetic ZIP fixture\n')
    return stream.getvalue()


ZIP_BYTES = make_sample_zip()


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(DIR), **kwargs)

    def _serve_synthetic(self, body: bool) -> bool:
        target = urlparse(self.path).path
        if target == '/sample.zip':
            binary, mime, disposition = ZIP_BYTES, 'application/zip', 'attachment; filename="sample.zip"'
        elif target == '/api/attachment':
            binary, mime, disposition = ZIP_BYTES, 'application/octet-stream', 'attachment; filename="test-attachment.zip"'
        elif target == '/api/media':
            binary, mime, disposition = (DIR / 'sample.mp4').read_bytes(), 'video/mp4', 'inline; filename="captured-video.mp4"'
        else:
            return False

        # A real downloader probes with HEAD or byte-range GET. The extensionless
        # media route must honor ranges rather than only advertising support.
        total = len(binary)
        range_header = self.headers.get('Range')
        start, end = 0, total - 1
        partial = False
        if range_header:
            match = re.fullmatch(r'bytes=(\d*)-(\d*)', range_header.strip())
            if not match or (not match.group(1) and not match.group(2)):
                self.send_response(416)
                self.send_header('Content-Range', f'bytes */{total}')
                self.send_header('Content-Length', '0')
                self.end_headers()
                return True
            first, last = match.groups()
            if first:
                start = int(first)
                end = min(int(last), total - 1) if last else total - 1
            else:
                suffix = int(last)
                start = max(0, total - suffix)
            if start >= total or end < start or (not first and int(last) == 0):
                self.send_response(416)
                self.send_header('Content-Range', f'bytes */{total}')
                self.send_header('Content-Length', '0')
                self.end_headers()
                return True
            partial = True

        self.send_response(206 if partial else 200)
        self.send_header('Content-Type', mime)
        self.send_header('Content-Disposition', disposition)
        self.send_header('Content-Length', str(end - start + 1))
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        if partial:
            self.send_header('Content-Range', f'bytes {start}-{end}/{total}')
        self.end_headers()
        if body:
            self.wfile.write(binary[start:end + 1])
        return True

    def do_GET(self):
        if not self._serve_synthetic(body=True):
            super().do_GET()

    def do_HEAD(self):
        if not self._serve_synthetic(body=False):
            super().do_HEAD()


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    with ThreadingHTTPServer(('127.0.0.1', port), Handler) as server:
        print(f'OmniGet browser lab: http://127.0.0.1:{port}/ (Ctrl+C to stop)', flush=True)
        server.serve_forever()
