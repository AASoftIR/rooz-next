# OmniGet Browser Lab

**CI reliability:** `sample.zip` is generated in memory by `server.py` and is not stored on disk or in Git, since the repository ignores `*.zip`. Both `/sample.zip` and `/api/attachment` serve the generated archive. The fixture also supports `HEAD` and byte-range requests, so the HTTP downloader can be exercised against reliable local endpoints.

This is a **local diagnostic fixture** with original, synthetic MP4/MP3/HLS media, an archive, a covering player UI layer, an iframe, and extensionless HTTP media endpoints. Nothing is fetched from a third party.

Start the server from the repo root:

```bash
python tests/browser-lab/server.py
```

Open <http://127.0.0.1:8765/> in Chromium or Firefox **after installing the matching OmniGet 0.6.2 extension**. Refresh once after enabling the extension. The desktop app is optional for detection; start it to test capture and transfer. Check the `Connection Doctor` (+ icon) when it says offline.

Click **Fetch extensionless MP4** and **Fetch HLS manifest**, then scan in Media Lens to test network response-header discovery. Hover both videos to test direct controls over overlays and within an iframe. Click **Trigger browser download** to test the Ask/Auto download takeover. For browser-only fallback use the small ↧ button in Media Lens. Streaming manifests need OmniGet's media engine; a direct browser download of `.m3u8` is not a complete video. No DRM or login bypass.

Run the offline HTTP fixture unit test: `python tests/test-browser-lab.py`. On Chromium/Firefox, inspect the extension's background console to diagnose disabled site permissions, runtime errors, or blocked loopback requests. A blank Media Lens on this deterministic fixture indicates a genuine extension integration problem, not a site's playback restrictions.
