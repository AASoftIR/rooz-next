#!/usr/bin/env python3
"""Render the real Chromium and Firefox popup in headless Chromium with a mocked
extension runtime. Does not claim a full installed-browser / Rust-bridge test.
Run: python scripts/test-popup-dom.py (needs Playwright and /usr/bin/chromium).
"""
from pathlib import Path
import base64
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
for ext in ('chromium', 'firefox'):
    assert (ROOT/'extensions'/ext/'popup.html').exists()

MOCK = """
window.__calls=[];
window.__saved=[];
window.__clipboard='';
Object.defineProperty(navigator, 'clipboard', {configurable:true, value:{
  writeText:async text => {window.__clipboard=text;}
}});
const candidates = [
  {url:'https://static.example/test.mp4',kind:'video',filename:'<img src=x onerror=alert(1)>.mp4',mime:'video/mp4',size:1048576,thumbnail:'https://static.example/poster.png',duration:133},
  {url:'https://static.example/music.mp3',kind:'audio',filename:'music.mp3',mime:'audio/mpeg',size:9000},
  {url:'https://static.example/movie.m3u8',kind:'manifest',filename:'movie.m3u8',mime:'application/vnd.apple.mpegurl',size:0},
  {url:'https://static.example/guide.zip',kind:'file',filename:'guide.zip',mime:'application/zip',size:2000}
];
window.browser={
  storage:{local:{get:async ()=>({captureMode:'ask'})}},
  runtime:{getManifest:()=>({version:'0.8.0'}),openOptionsPage:()=>{},
    sendMessage:async msg=>{
      window.__calls.push(msg);
      if(msg.type==='ping')return {ok:false};
      if(msg.type==='omnigetGetCandidates')return {ok:true,resources:candidates,pending:4,respondingFrames:2};
      if(msg.type==='omnigetDoctor')return {ok:true,connected:false,bridge:'http://127.0.0.1:17991',mode:'ask',
        discoveryEnabled:true,inlineButtons:true,candidates:4,undelivered:4,reason:'Offline: test token=NEVER-COPY'};
      if(msg.type==='omnigetBrowserDownload') {window.__saved.push(msg.resource.url);return {ok:true};}
      if(msg.type==='omnigetCaptureMedia')return {ok:false,error:'Desktop offline'};
      if(msg.type==='pair')return {ok:false,error:'Desktop unavailable'};
      return {ok:true};
    }}
};
"""

with sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True, executable_path='/usr/bin/chromium', args=['--no-sandbox'])
    try:
        for ext in ('chromium','firefox'):
            page = browser.new_page(viewport={'width':1050,'height':770})
            problems=[]
            page.on('pageerror',lambda exc: problems.append(str(exc)))
            page.route('**/*',lambda route:route.abort())
            fixture_png=base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScL/nwAAAABJRU5ErkJggg==')
            page.route('https://static.example/poster.png', lambda route:route.fulfill(status=200,content_type='image/png',body=fixture_png))
            page.add_init_script(MOCK)
            page.goto('about:blank')
            html=(ROOT/'extensions'/ext/'popup.html').read_text().replace('<script src="popup.js"></script>','')
            page.set_content(html,wait_until='domcontentloaded')
            page.add_style_tag(path=str(ROOT/'extensions'/ext/'ui.css'))
            page.add_script_tag(path=str(ROOT/'extensions'/ext/'popup.js'))
            page.wait_for_function("document.getElementById('countAll').textContent === '4'",timeout=3000)
            assert page.locator('.lens-item').count()==4
            assert page.locator('img.lens-thumb').count()==1, 'video thumbnail did not render'
            assert page.locator('img[onerror]').count()==0, 'escaped page filenames executed as HTML'
            assert '2:13' in page.locator('.lens-item').filter(has_text='onerror=alert').inner_text(), 'video duration missing'
            assert 'Desktop offline' in page.locator('#connection').inner_text()
            assert '2 frame(s)' in page.locator('#message').inner_text()
            # The compact popup must keep batch actions visible below a scrollable result list.
            footer = page.locator('.lens-footer').bounding_box()
            assert footer and footer['y'] + footer['height'] <= 600.5, 'popup footer clipped by browser maximum height'
            assert page.locator('.lens-item').first.locator('.lens-thumb').count() == 1, 'video preview should rank first'
            first = page.locator('.lens-item').first
            first.locator('input[type=checkbox]').check()
            page.locator('#copySelected').click()
            assert page.evaluate('window.__clipboard') == 'https://static.example/test.mp4', 'selected-link copy incorrect'
            page.locator('#scan').click()
            assert page.locator('#chosen').inner_text() == '1 selected', 'rescanning should preserve a still-present selection'
            page.locator('#openLens').click()
            assert page.evaluate("window.__calls.some(c=>c.type==='omnigetOpenMediaLens')"), 'full-tab view not wired'
            # Keyboard access to filter without a pointer.
            page.locator('body').click(position={'x': 2, 'y': 2})
            page.keyboard.press('/')
            assert page.evaluate("document.activeElement.id") == 'search', 'slash should focus search'
            page.locator('#search').fill('music')
            page.keyboard.press('Escape')
            assert page.locator('#search').input_value() == '', 'Escape should clear search'
            page.locator('[data-filter=video]').click()
            assert page.locator('.lens-item').count()==1
            page.locator('[data-filter=all]').click()
            page.locator('#search').fill('guide')
            assert page.locator('.lens-item').count()==1
            page.locator('#search').fill('')
            manifest = page.locator('.lens-item').filter(has_text='movie.m3u8')
            assert manifest.locator('button[title^="Save directly"]').is_disabled()
            video = page.locator('.lens-item').filter(has_text='onerror=alert')
            video.locator('button[title^="Save directly"]').click()
            assert page.evaluate('window.__saved')==['https://static.example/test.mp4']
            page.locator('#doctor').click()
            page.wait_for_function("document.getElementById('doctorDetail').textContent.includes('Local candidates: 4')")
            assert 'Undelivered: 4' in page.locator('#doctorDetail').inner_text()
            page.locator('#copyDiagnostics').click()
            copied=page.evaluate('window.__clipboard')
            assert 'NEVER-COPY' not in copied, 'diagnostics must redact all raw error details'
            assert 'cookies' not in copied and 'token=' not in copied, 'sensitive doctor exception copied'
            assert not problems, (ext, problems)
            print(f'{ext} popup DOM PASS: offline list, 4 types, XSS-safe filenames, filtering, native save, doctor')
            page.close()
    finally:
        browser.close()
