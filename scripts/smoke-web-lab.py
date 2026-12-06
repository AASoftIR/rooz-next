#!/usr/bin/env python3
"""Offline regression smoke test for OmniGet's static/deep page discovery."""
from __future__ import annotations
import http.server, json, socketserver, subprocess, sys, tempfile, threading
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
WORKER = ROOT / "src-tauri/python/web_lab_worker.py"

class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *_args):
        pass

with tempfile.TemporaryDirectory() as raw:
    root = Path(raw)
    (root / "sub").mkdir()
    for name, content in {
        "file.zip": b"zip", "movie.mp4": b"video", "audio.mp3": b"audio",
        "sub/inside.pdf": b"pdf", "sub/inside.ogg": b"ogg",
    }.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    (root / "sub/frame.html").write_text('<a href="inside.pdf">PDF</a><audio src="inside.ogg"></audio>')
    (root / "index.html").write_text('''<html><head>
      <meta property="og:video" content="movie.mp4">
      <script type="application/ld+json">{"contentUrl":"audio.mp3"}</script>
      </head><body><a href="file.zip">ZIP</a><video src="movie.mp4"></video>
      <iframe src="sub/frame.html"></iframe></body></html>''')

    handler = lambda *a, **kw: QuietHandler(*a, directory=str(root), **kw)
    with socketserver.TCPServer(("127.0.0.1", 0), handler) as server:
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        port = server.server_address[1]
        request = {
            "url": f"http://127.0.0.1:{port}/index.html",
            "dynamic": False,
            "max_depth": 1,
            "timeout_seconds": 8,
        }
        proc = subprocess.run(
            [sys.executable, str(WORKER)],
            input=json.dumps(request) + "\n", text=True, capture_output=True, timeout=15,
        )
        server.shutdown()

    if proc.returncode != 0:
        raise SystemExit(f"worker exited {proc.returncode}: {proc.stderr}")
    response = json.loads(proc.stdout.strip())
    if not response.get("ok"):
        raise SystemExit(f"worker failed: {response}")
    urls = "\n".join(str(row.get("url", "")) for row in response["result"].get("resources", []))
    expected = ["file.zip", "movie.mp4", "audio.mp3", "inside.pdf", "inside.ogg"]
    missing = [name for name in expected if name not in urls]
    if missing:
        raise SystemExit(f"Smart Browser smoke test missing {missing}:\n{urls}")
    print(f"Smart Browser smoke PASS ({len(response['result'].get('resources', []))} resources)")
