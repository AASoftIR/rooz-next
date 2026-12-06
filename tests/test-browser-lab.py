#!/usr/bin/env python3
"""Test the browser fixture using a clean checkout with no sample.zip asset."""
from http.server import ThreadingHTTPServer
from importlib.util import spec_from_file_location, module_from_spec
from pathlib import Path
from threading import Thread
from io import BytesIO
from zipfile import ZipFile
import urllib.error
import urllib.request

root = Path(__file__).resolve().parent / 'browser-lab'
spec = spec_from_file_location('omniget_lab_server', root / 'server.py')
module = module_from_spec(spec)
spec.loader.exec_module(module)
# The synthetic ZIP route must work with or without a local sample.zip file.

with ThreadingHTTPServer(('127.0.0.1', 0), module.Handler) as server:
    thread = Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        base = f'http://127.0.0.1:{server.server_port}'
        paths = (
            ('/', 'text/html'), ('/sample.mp4', 'video/mp4'),
            ('/sample.mp3', 'audio/mpeg'), ('/master.m3u8', 'application/vnd.apple.mpegurl'),
            ('/sample.zip', 'application/zip'), ('/api/media', 'video/mp4'),
            ('/api/attachment', 'application/octet-stream'),
        )
        for route, mime in paths:
            with urllib.request.urlopen(base + route, timeout=4) as response:
                assert response.status == 200, route
                actual = response.headers.get_content_type()
                # System MIME maps differ between Linux distributions for HLS.
                if route not in ('/master.m3u8',):
                    assert actual == mime, (route, actual)
                payload = response.read()
                assert payload, route
                if route in ('/sample.zip', '/api/attachment'):
                    assert payload == module.ZIP_BYTES, (route, 'route must use generated fixture')
                    assert payload.startswith(b'PK\x03\x04'), route
                    with ZipFile(BytesIO(payload)) as archive:
                        assert archive.testzip() is None
                        assert archive.read('omniget-test.txt').startswith(b'OmniGet browser lab')
                    assert response.headers['Content-Disposition'].startswith('attachment;')
                if route == '/api/media':
                    assert response.headers['Accept-Ranges'] == 'bytes'

        # HEAD must work for both the archive and the extensionless media URL.
        for route in ('/sample.zip', '/api/attachment', '/api/media'):
            req = urllib.request.Request(base + route, method='HEAD')
            with urllib.request.urlopen(req, timeout=4) as response:
                assert response.status == 200
                assert int(response.headers['Content-Length']) > 0
                assert response.read() == b''

        # Download engines must receive accurate 206 bodies and 416 for bad ranges.
        request = urllib.request.Request(base + '/api/media', headers={'Range': 'bytes=0-15'})
        with urllib.request.urlopen(request, timeout=4) as response:
            assert response.status == 206
            assert response.headers['Content-Range'].startswith('bytes 0-15/')
            assert len(response.read()) == 16
        request = urllib.request.Request(base + '/sample.zip', headers={'Range': 'bytes=-8'})
        with urllib.request.urlopen(request, timeout=4) as response:
            assert response.status == 206
            assert len(response.read()) == 8
        try:
            urllib.request.urlopen(urllib.request.Request(base + '/api/media', headers={'Range': 'bytes=99999999-'}), timeout=4)
            raise AssertionError('Out-of-range request must produce 416')
        except urllib.error.HTTPError as exc:
            assert exc.code == 416
            assert exc.headers['Content-Range'].startswith('bytes */')
        print('Browser lab HTTP PASS: 7 routes, valid generated ZIP, HEAD, 206/416 byte ranges and no gitignored fixture')
    finally:
        server.shutdown()
        thread.join(timeout=4)
