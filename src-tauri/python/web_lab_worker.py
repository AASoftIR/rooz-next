#!/usr/bin/env python3
"""OmniGet Smart Browser / Page Grabber worker.

The worker analyzes a user-requested page without driving OmniGet's UI thread.
It prefers Playwright with an installed Chromium-family browser, records network
responses, DOM links/media, performance resources and shallow same-origin pages,
and falls back to a static urllib/HTML parser when no usable browser exists.

It does not bypass DRM or access controls. It only observes resources the page
can request in the launched browser context.
"""
from __future__ import annotations

import asyncio
import json
import mimetypes
import os
import re
import shutil
import sys
import time
from html.parser import HTMLParser
from pathlib import Path
from typing import Any
from urllib.parse import urljoin, urlparse
from urllib.request import ProxyHandler, Request, build_opener

DOWNLOAD_EXTS = {
    "7z","aac","apk","appimage","avi","avif","bin","bz2","csv","deb","doc","docx","dmg","epub","exe","flac","gif","gz","iso","jpeg","jpg","json","m4a","m4v","mkv","mov","mp3","mp4","mpeg","mpg","msi","ogg","opus","pdf","pkg","png","ppt","pptx","rar","rpm","svg","tar","tgz","txt","wav","webm","webp","xls","xlsx","xz","zip","zst"
}
STREAM_EXTS = {"m3u8","mpd","m4s","ts","aac","webm","mp4"}
MEDIA_MIMES = ("video/", "audio/", "image/", "application/octet-stream", "application/pdf", "application/zip", "application/x-")
BROWSER_CANDIDATES = [
    "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome-stable", "/usr/bin/google-chrome",
    "/usr/bin/brave", "/usr/bin/brave-browser", "/usr/bin/vivaldi-stable", "/usr/bin/microsoft-edge-stable"
]


def filename_from_url(url: str) -> str:
    try:
        part = Path(urlparse(url).path).name
        return part or "resource"
    except Exception:
        return "resource"


def classify(url: str, mime: str = "", source: str = "") -> str:
    p = urlparse(url)
    ext = Path(p.path).suffix.lower().lstrip(".")
    m = (mime or "").lower()
    if ext in {"m3u8", "mpd"} or "mpegurl" in m or "dash+xml" in m:
        return "manifest"
    if m.startswith("video/") or ext in {"mp4","mkv","webm","mov","avi","m4v","m4s","ts"}:
        return "video"
    if m.startswith("audio/") or ext in {"mp3","m4a","aac","flac","ogg","opus","wav"}:
        return "audio"
    if m.startswith("image/") or ext in {"jpg","jpeg","png","gif","webp","svg","avif"}:
        return "image"
    if ext in DOWNLOAD_EXTS or m.startswith("application/"):
        return "file"
    return "link" if source == "dom-link" else "resource"


def score_resource(r: dict[str, Any], query: str) -> int:
    score = 0
    ext = Path(urlparse(r.get("url", "")).path).suffix.lower().lstrip(".")
    kind = r.get("kind", "")
    mime = (r.get("mime") or "").lower()
    if kind in {"manifest","video","audio","file"}: score += 45
    if ext in DOWNLOAD_EXTS: score += 25
    if mime.startswith(MEDIA_MIMES): score += 20
    if int(r.get("size") or 0) > 1_000_000: score += 10
    q = query.casefold().strip()
    if q:
        hay = f"{r.get('filename','')} {r.get('url','')} {r.get('mime','')} {r.get('kind','')}".casefold()
        if q in hay: score += 50
        for token in re.findall(r"[\w.-]+", q):
            if token and token in hay: score += 8
    return score


def normalize_resource(url: str, page_url: str, page_title: str, kind: str = "", mime: str = "", filename: str = "", size: int = 0, source: str = "browser", referrer: str = "", user_agent: str = "") -> dict[str, Any] | None:
    if not url or not re.match(r"^https?://", url, re.I):
        return None
    return {
        "url": url,
        "page_url": page_url,
        "page_title": page_title,
        "tab_id": 0,
        "kind": kind or classify(url, mime, source),
        "mime": mime or mimetypes.guess_type(urlparse(url).path)[0] or "",
        "filename": filename or filename_from_url(url),
        "size": int(size or 0),
        "source": source,
        "referrer": referrer or page_url,
        "cookies": "",
        "user_agent": user_agent,
    }


class LinkParser(HTMLParser):
    def __init__(self, base: str):
        super().__init__()
        self.base = base
        self.title = ""
        self.in_title = False
        self.resources: list[tuple[str, str]] = []
    def handle_starttag(self, tag: str, attrs):
        d = dict(attrs)
        if tag == "title": self.in_title = True
        attr = None
        source = None
        if tag == "a": attr, source = "href", "dom-link"
        elif tag in {"video","audio","img","source","embed","iframe","script"}: attr, source = "src", f"dom-{tag}"
        elif tag == "object": attr, source = "data", "dom-object"
        elif tag == "link": attr, source = "href", "dom-link"
        if attr and d.get(attr): self.resources.append((urljoin(self.base, d[attr]), source))
        for data_attr in ("data-src", "data-url", "data-file", "data-download"):
            if d.get(data_attr): self.resources.append((urljoin(self.base, d[data_attr]), f"dom-{data_attr}"))
        if tag == "meta" and d.get("content") and (d.get("property") in {"og:video","og:video:url","og:audio"} or d.get("name") == "twitter:player:stream"):
            self.resources.append((urljoin(self.base, d["content"]), "meta-media"))
        if d.get("srcset"):
            for bit in d["srcset"].split(","):
                u = bit.strip().split(" ")[0]
                if u: self.resources.append((urljoin(self.base, u), f"dom-{tag}-srcset"))
    def handle_endtag(self, tag: str):
        if tag == "title": self.in_title = False
    def handle_data(self, data: str):
        if self.in_title: self.title += data


def json_ld_urls(html: str, base: str) -> list[str]:
    out: list[str] = []
    blocks = re.findall(r'<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>', html, re.I | re.S)
    def walk(value: Any, depth: int = 0, url_hint: bool = False):
        if depth > 7 or value is None:
            return
        if isinstance(value, str):
            raw = value.strip()
            if re.match(r'^https?://', raw, re.I):
                out.append(urljoin(base, raw))
            elif url_hint and raw and not re.match(r'^(?:data|javascript|mailto|tel):', raw, re.I):
                # Schema.org commonly uses relative contentUrl/downloadUrl
                # values.  Resolve them only when the owning key is URL-like
                # so ordinary names/descriptions are not mistaken for files.
                out.append(urljoin(base, raw))
            return
        if isinstance(value, list):
            for item in value[:500]:
                walk(item, depth + 1, url_hint)
            return
        if isinstance(value, dict):
            for key, item in value.items():
                key_is_url = bool(re.search(r'(?:url|contenturl|embedurl|downloadurl|thumbnailurl|src|file)', str(key), re.I))
                if key_is_url or depth < 3:
                    walk(item, depth + 1, key_is_url)
    for raw in blocks:
        try:
            walk(json.loads(raw))
        except Exception:
            pass
    return out


def opener_for(proxy: str):
    handlers = []
    if proxy:
        handlers.append(ProxyHandler({"http": proxy, "https": proxy}))
    return build_opener(*handlers)


def static_fetch(url: str, proxy: str, timeout: int) -> tuple[str, str, str]:
    req = Request(url, headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 OmniGet-SmartBrowser/0.3"})
    with opener_for(proxy).open(req, timeout=timeout) as response:
        ctype = response.headers.get("content-type", "")
        final = response.geturl()
        body = response.read(5_000_000).decode("utf-8", "replace") if "html" in ctype.lower() else ""
    return final, ctype, body


async def static_analyze(params: dict[str, Any]) -> dict[str, Any]:
    url = params["url"]
    proxy = params.get("proxy_url") or ""
    timeout = int(params.get("timeout_seconds") or 35)
    max_depth = max(0, min(int(params.get("max_depth") or 0), 2))
    same_origin = bool(params.get("same_origin", True))
    origin = urlparse(url).netloc
    queue: list[tuple[str,int]] = [(url, 0)]
    seen_pages: set[str] = set()
    resources: list[dict[str, Any]] = []
    title = ""
    final_url = url
    while queue and len(seen_pages) < 40:
        current, depth = queue.pop(0)
        if current in seen_pages: continue
        seen_pages.add(current)
        try:
            final, ctype, html = await asyncio.to_thread(static_fetch, current, proxy, timeout)
        except Exception as exc:
            if depth == 0: raise
            continue
        final_url = final if depth == 0 else final_url
        if "html" not in ctype.lower():
            r = normalize_resource(final, current, title, mime=ctype, source="static-response")
            if r: resources.append(r)
            continue
        parser = LinkParser(final)
        parser.feed(html)
        for candidate in json_ld_urls(html, final):
            parser.resources.append((candidate, "json-ld"))
        if depth == 0: title = parser.title.strip()
        for candidate, source in parser.resources:
            r = normalize_resource(candidate, final, title, source=source)
            if r: resources.append(r)
            if depth < max_depth and source in {"dom-link", "dom-iframe"}:
                p = urlparse(candidate)
                if p.scheme in {"http","https"} and (not same_origin or p.netloc == origin):
                    ext = Path(p.path).suffix.lower().lstrip(".")
                    if not ext or ext in {"html","htm","php","asp","aspx"}:
                        queue.append((candidate, depth + 1))
    return {"title": title or urlparse(final_url).netloc, "final_url": final_url, "mode":"static", "browser":None, "resources":resources, "notes":[f"Static scanner visited {len(seen_pages)} page(s)"]}


def find_browser(preference: str) -> str | None:
    if preference and preference not in {"auto","chromium"}:
        if os.path.isabs(preference) and os.path.exists(preference): return preference
        found = shutil.which(preference)
        if found: return found
    for path in BROWSER_CANDIDATES:
        if os.path.exists(path): return path
    for name in ("chromium","google-chrome-stable","brave","brave-browser","vivaldi-stable"):
        found = shutil.which(name)
        if found: return found
    return None


async def dynamic_analyze(params: dict[str, Any]) -> dict[str, Any]:
    try:
        from playwright.async_api import async_playwright
    except Exception as exc:
        raise RuntimeError(f"Playwright runtime is unavailable: {exc}")
    browser_path = find_browser(str(params.get("browser") or "auto"))
    if not browser_path:
        raise RuntimeError("No Chromium-family browser was found. Install chromium/brave, or use Static mode.")
    timeout_s = max(8, min(int(params.get("timeout_seconds") or 35), 120))
    proxy_url = str(params.get("proxy_url") or "").strip()
    url = params["url"]
    network: dict[str, dict[str, Any]] = {}
    browser_downloads: list[dict[str, Any]] = []
    notes: list[str] = []
    launch_kwargs: dict[str, Any] = {
        "headless": True,
        "executable_path": browser_path,
        "args":["--disable-background-networking","--disable-default-apps","--no-first-run"]
    }
    if proxy_url:
        launch_kwargs["proxy"] = {"server": proxy_url}
    async with async_playwright() as p:
        browser = await p.chromium.launch(**launch_kwargs)
        context = await browser.new_context(
            ignore_https_errors=False,
            accept_downloads=True,
            service_workers="block",
            viewport={"width":1440,"height":900},
        )
        page = await context.new_page()
        user_agent = await page.evaluate("navigator.userAgent")

        def on_response(response):
            try:
                headers = response.headers
                u = response.url
                mime = headers.get("content-type", "").split(";",1)[0]
                size = int(headers.get("content-length", "0") or 0)
                network[u] = normalize_resource(
                    u, page.url or url, "", mime=mime, size=size,
                    source="network-response", referrer=page.url or url,
                    user_agent=user_agent
                ) or {}
            except Exception:
                pass

        def on_download(download):
            try:
                r = normalize_resource(
                    download.url, page.url or url, "", kind="file",
                    filename=download.suggested_filename,
                    source="playwright-download", referrer=page.url or url,
                    user_agent=user_agent,
                )
                if r:
                    browser_downloads.append(r)
            except Exception:
                pass

        page.on("response", on_response)
        page.on("download", on_download)
        await page.goto(url, wait_until="domcontentloaded", timeout=timeout_s*1000)
        try:
            await page.wait_for_load_state("networkidle", timeout=min(timeout_s*1000, 10000))
        except Exception:
            notes.append("Page did not become fully network-idle; captured available traffic.")

        if params.get("smart_interact"):
            patterns = [re.compile(x, re.I) for x in (r"^load more$",r"^show more$",r"^see more$",r"^more results$",r"^view more$")]
            try:
                buttons = page.locator("button, [role=button]")
                count = min(await buttons.count(), 120)
                clicks = 0
                for i in range(count):
                    if clicks >= 5:
                        break
                    b = buttons.nth(i)
                    try:
                        text = (await b.inner_text(timeout=300)).strip()
                        if any(rx.search(text) for rx in patterns) and await b.is_visible():
                            await b.click(timeout=1000)
                            clicks += 1
                            await page.wait_for_timeout(500)
                    except Exception:
                        pass
                if clicks:
                    notes.append(f"Smart interaction expanded {clicks} passive 'more' control(s).")
            except Exception:
                pass

        if params.get("auto_scroll", True):
            for _ in range(7):
                await page.evaluate("window.scrollBy(0, Math.max(700, window.innerHeight * 0.85))")
                await page.wait_for_timeout(300)
            await page.evaluate("window.scrollTo(0, 0)")

        title = await page.title()
        resources = [r for r in network.values() if r]
        dom_script = r'''() => {
          const out=[]; const push=(u,s,n='')=>{try{if(u)out.push({url:new URL(u,location.href).href,source:s,filename:n})}catch{}};
          document.querySelectorAll('a[href]').forEach(x=>push(x.href,'dom-link',(x.getAttribute('download')||x.textContent||'').trim().slice(0,180)));
          document.querySelectorAll('video[src],audio[src],img[src],source[src],embed[src],object[data],iframe[src]').forEach(x=>push(x.src||x.data,'dom-'+x.tagName.toLowerCase(),''));
          document.querySelectorAll('[data-src],[data-url],[data-file],[data-download]').forEach(x=>['data-src','data-url','data-file','data-download'].forEach(a=>push(x.getAttribute(a),'dom-'+a,'')));
          document.querySelectorAll('[srcset]').forEach(x=>(x.srcset||'').split(',').forEach(v=>push(v.trim().split(/\s+/)[0],'dom-srcset','')));
          document.querySelectorAll('meta[property="og:video"],meta[property="og:video:url"],meta[property="og:audio"],meta[name="twitter:player:stream"]').forEach(x=>push(x.content,'meta-media',''));
          performance.getEntriesByType('resource').forEach(e=>push(e.name,'performance',''));
          return out;
        }'''
        frame_count = 0
        for frame in page.frames:
            try:
                dom_items = await frame.evaluate(dom_script)
                frame_count += 1
                frame_url = frame.url or page.url
                for item in dom_items:
                    r = normalize_resource(
                        item.get("url",""), frame_url, title,
                        filename=item.get("filename", ""), source=item.get("source","dom"),
                        referrer=frame_url, user_agent=user_agent
                    )
                    if r:
                        resources.append(r)
            except Exception:
                pass
        resources.extend(browser_downloads)
        final_url = page.url
        await context.close()
        await browser.close()
    notes.append(f"Captured {len(network)} network response(s), {len(browser_downloads)} browser download event(s), and DOM/performance candidates across {frame_count} frame(s).")
    notes.append("Service workers were blocked during analysis so hidden worker traffic cannot mask page requests.")
    return {"title":title or urlparse(final_url).netloc,"final_url":final_url,"mode":"dynamic","browser":browser_path,"resources":resources,"notes":notes}

def filter_and_rank(result: dict[str, Any], params: dict[str, Any]) -> dict[str, Any]:
    include = str(params.get("include_regex") or "").strip()
    exclude = str(params.get("exclude_regex") or "").strip()
    query = str(params.get("query") or "").strip()
    irx = re.compile(include, re.I) if include else None
    erx = re.compile(exclude, re.I) if exclude else None
    dedup: dict[str, dict[str, Any]] = {}
    for r in result.get("resources") or []:
        u = r.get("url", "")
        if not u: continue
        hay = f"{u} {r.get('filename','')} {r.get('mime','')} {r.get('kind','')}"
        if irx and not irx.search(hay): continue
        if erx and erx.search(hay): continue
        r["kind"] = r.get("kind") or classify(u, r.get("mime",""), r.get("source",""))
        r["score"] = score_resource(r, query)
        prev = dedup.get(u)
        if prev is None or r["score"] > prev.get("score", 0) or int(r.get("size") or 0) > int(prev.get("size") or 0): dedup[u] = r
    rows = sorted(dedup.values(), key=lambda x:(-int(x.get("score",0)),-int(x.get("size",0)),x.get("filename", "")))
    result["resources"] = rows[:2000]
    result.setdefault("notes", []).append(f"Ranked {len(rows)} unique resource(s).")
    return result


async def run(params: dict[str, Any]) -> dict[str, Any]:
    if not re.match(r"^https?://", str(params.get("url") or ""), re.I):
        raise ValueError("Page URL must start with http:// or https://")
    dynamic = bool(params.get("dynamic", True))
    if dynamic:
        try:
            result = await asyncio.wait_for(dynamic_analyze(params), timeout=max(15, int(params.get("timeout_seconds") or 35)+15))
            # Playwright gives the richest view of the current page. When the
            # user explicitly asks for crawl depth, supplement it with the safe
            # same-origin static crawler so depth=1/2 actually means something
            # instead of being silently ignored in dynamic mode.
            if int(params.get("max_depth") or 0) > 0:
                try:
                    extra = await static_analyze(params)
                    result.setdefault("resources", []).extend(extra.get("resources") or [])
                    result.setdefault("notes", []).extend(extra.get("notes") or [])
                    result["notes"].append("Merged shallow crawler results with Playwright network/DOM capture.")
                except Exception as crawl_exc:
                    result.setdefault("notes", []).append(f"Shallow crawler supplement skipped: {crawl_exc}")
        except Exception as exc:
            result = await static_analyze(params)
            result.setdefault("notes", []).insert(0, f"Dynamic browser fallback: {exc}")
    else:
        result = await static_analyze(params)
    return filter_and_rank(result, params)


def main():
    raw = sys.stdin.readline()
    if not raw: return
    try:
        params = json.loads(raw)
        result = asyncio.run(run(params))
        print(json.dumps({"ok":True,"result":result}, ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"ok":False,"error":str(exc)}, ensure_ascii=False))

if __name__ == "__main__":
    main()
