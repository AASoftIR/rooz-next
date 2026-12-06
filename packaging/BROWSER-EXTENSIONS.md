# OmniGet 0.14.1 browser integration

OmniGet's extension is designed around two IDM-like workflows: **normal download takeover** and **live page/media discovery**.

## Setup — desktop-approved pairing

1. Start OmniGet.
2. Install/load the browser extension.
3. In desktop Web / IDM → Extension / pairing, click **Allow one pairing (60s)**. Open Media Lens → Connection Doctor → Re-pair (or Pair now in extension settings). Alternatively copy the token to the extension settings and save it with the exact desktop bridge URL.
4. In OmniGet → **Web / IDM**, the header should change from **Waiting for extension** to **Extension connected**.

The extension discovers candidate loopback ports, but sends a saved token only to the configured port. Pairing is closed outside the one-use approval window. A stale token or changed port may require a new approval. Upgrading from 0.11 rotates the old token. Revoke all clients from the desktop if necessary; the token is a password.

Capture modes:

- **Ask** — the browser pauses a new download immediately. OmniGet opens a separate focused, always-on-top **Download File Info** window with filename, folder, list, cookies/referrer state and start/later choices. Rejecting/closing it resumes the browser download.
- **Auto** — successfully handed-off browser downloads are cancelled in the browser and queued in OmniGet.
- **Off** — normal downloads remain in the browser, while context-menu/page discovery can still feed Media Radar.

## Media Radar

Discovery combines multiple signals instead of relying on one DOM scan:

- `webRequest` request/response URLs and MIME/content-disposition headers;
- all-frame DOM links, media/source/embed/object/iframe elements;
- lazy `data-*` URLs and `srcset`;
- OpenGraph/Twitter media metadata and JSON-LD URL fields;
- Performance API resources and mutation-observer updates;
- explicit page/selection scanning;
- Smart Page Grabber results from Playwright network/download events and all frames.

The popup now offers Media Lens with live resource cards, selection and per-resource capture even while the desktop app is offline. Hover over an HTML5 video or directly downloadable link for an inline control (toggle it in Extension settings). DRM and `blob:` players do not expose a direct media URL. The extension badge shows the unique candidate count in the current tab. HLS/DASH manifests are queued through the media engine, not saved as tiny text files. DRM/protected playback is intentionally not bypassed.

## Chromium / Chrome / Brave

The generated `omniget-chromium-extension-0.14.1.zip` is an unpacked-extension bundle:

1. Extract it to a permanent directory.
2. Open `chrome://extensions` (or the equivalent page in Brave/Chromium).
3. Enable **Developer mode**.
4. Choose **Load unpacked** and select the extracted directory.
5. Follow the desktop-approved pairing steps above.

After upgrading OmniGet's extension files, use **Reload** on the browser extensions page so the service worker/content scripts are replaced.

## Firefox

`omniget-firefox-extension-0.14.1-source.zip` can be tested from `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → select `manifest.json`. Temporary add-ons disappear when Firefox exits.

The workflow also creates `omniget-firefox-extension-0.14.1-unsigned.xpi`. Normal release Firefox requires Mozilla signing for permanent installation. With `AMO_JWT_ISSUER` and `AMO_JWT_SECRET`, CI signs an unlisted/self-distributed XPI.

## Troubleshooting

If Media Radar remains empty, first check the **Extension connected** health chip. Then reload the extension and the target page. Use the popup's **Find downloads on this page** to force an all-frame scan. If a site hides requests behind service workers or dynamic interaction, use **Smart Page Grabber**. Direct files that require a browser session should be added through the extension so referrer/user-agent are carried into OmniGet. Enable cookie forwarding in extension settings only if necessary and authorized.

The bridge binds only to `127.0.0.1`; approved token bootstrap rejects normal web-page origins and privileged endpoints still require the random token. The bootstrap is convenience-oriented: other installed extensions or local processes should not be treated as untrusted peers on a multi-user/shared host. Browser cookies in explicitly authenticated jobs remain sensitive; protect the app data directory. The complete packaged integration requires a browser-specific release test.

## Real browser test lab and Connection Doctor (0.6.2)

1. Start a deterministic local test page with `python tests/browser-lab/server.py` and open <http://127.0.0.1:8765/> in the browser. The fixtures contain original MP4, MP3, ZIP and HLS assets plus an iframe player and media response headers without file extensions.
2. Ensure the **correct extension variant** is loaded and click **Reload** after replacing its files. Refresh the page: static content scripts are not installed retroactively on already-open tabs, but OmniGet attempts on-demand reinjection during a scan.
3. Open Media Lens. It should list playable MP4 and audio, a ZIP, and the HLS manifest. You can also click the radar badge to open a **full browser-tab workspace** for that original tab.
4. Click **Connection Doctor** (+ beside settings): **Desktop offline** means discovery still works but cannot be queued into OmniGet. **Connected** means an authenticated heartbeat reached the Rust loopback bridge. Open a new approval window in the desktop, then press **Re-pair** if the port/token changed.
5. Underlying webRequest MIME observation catches extensionless `/api/media` when you press the lab button. Hover player overlays and the iframe to validate video buttons. Choose ↧ to save ordinary files in the browser even when OmniGet is offline. This mode deliberately refuses `.m3u8`/`.mpd` as a complete video.

### Privacy

Passively detected media URLs are kept in browser session storage (bounded, expire after 90 minutes) and sent to the desktop **without cookies**. Only an explicit capture with cookie forwarding enabled obtains cookies for that download, and job metadata may still include authentication headers for the transfer to work. On startup, the v0.6.2 database migration clears cookies held in old passive browser-resource records, and new discovery writes store no cookies. Explicit download jobs can still contain credentials and should be protected. The extension's diagnostic copy intentionally excludes tokens and cookies. Protected content and DRM remain unsupported unless the file is accessible through the normal authorized HTTP pipeline.
