#!/usr/bin/env python3
"""DOM/media overlay smoke test in system Chromium without installing an extension.
Requires playwright Python and /usr/bin/chromium. Mocks only extension messaging.
"""
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
with sync_playwright() as pw:
  browser=pw.chromium.launch(headless=True,executable_path='/usr/bin/chromium',args=['--no-sandbox'])
  try:
   for extension in ('chromium','firefox'):
    P=ROOT/'extensions'/extension/'content.js'
    page=browser.new_page(viewport={'width':1200,'height':750})
    # Sample URLs are fixtures, not endpoints. Prevent remote media loading from
    # stalling an otherwise deterministic DOM test.
    page.route('**/*', lambda route: route.abort())
    page.add_init_script('''window.__sent=[]; window.browser={
      storage:{local:{get:async()=>({inlineButtons:true})}},
      runtime:{onMessage:{addListener(f){window.__listener=f}},sendMessage:async message=>{window.__sent.push(message);return {ok:true}}}
    };''')
    page.goto('about:blank')
    page.set_content('''<!doctype html><base href="https://cdn.example/watch/">
    <h1>Test media</h1><video width="640" height="300" poster="https://cdn.example/poster.jpg" src="https://cdn.example/video.mp4" controls></video>
    <a href="https://cdn.example/syllabus.pdf" download>PDF</a>
    <img src="https://cdn.example/noise.png">
    <script type="application/ld+json">{"contentUrl":"https://cdn.example/show.m3u8"}</script>''', wait_until='domcontentloaded', timeout=5000)
    # Inspect the otherwise closed ShadowRoot without changing production code.
    page.evaluate('''() => {
      const original = Element.prototype.attachShadow;
      Element.prototype.attachShadow = function(options) {
        const root = original.call(this, options);
        if (this.id === 'omniget-media-lens-host') window.__lensRoot = root;
        return root;
      };
    }''')
    page.add_script_tag(path=str(P))
    page.wait_for_timeout(750)
    host=page.locator('#omniget-media-lens-host')
    assert host.count()==1, 'overlay not mounted'
    scan=page.evaluate('''() => new Promise(resolve => window.__listener({type:"omnigetScan"},null,resolve))''')
    kinds={new['kind'] for new in scan['resources']}
    assert {'video','file','manifest'}.issubset(kinds),scan
    assert all('noise.png' not in x['url'] for x in scan['resources']),scan
    video_row=next(r for r in scan['resources'] if r['url']=='https://cdn.example/video.mp4')
    assert video_row.get('thumbnail')=='https://cdn.example/poster.jpg',f'{extension}: HTML video poster was not discovered: {video_row}'
    radar = page.evaluate('''() => {
      const button = window.__lensRoot?.getElementById('radar');
      return { label: button?.textContent, count: button?.querySelector('small')?.textContent,
               childCount: button?.querySelectorAll('small').length };
    }''')
    assert radar['count']=='3 found',f"{extension}: {radar}"
    assert radar['childCount']==1 and 'Media Lens' in radar['label'],radar
    page.evaluate('''() => {
      const link = document.createElement('a');
      link.href='https://cdn.example/bonus.mp3'; link.textContent='Audio';
      document.body.appendChild(link);
    }''')
    page.wait_for_timeout(100)
    badge = page.evaluate("window.__lensRoot.getElementById('radar').querySelector('small').textContent")
    assert badge=='4 found',f"{extension}: dynamic badge did not update: {badge}"
    page.locator('video').hover()
    page.wait_for_timeout(100)
    rect = page.locator('video').bounding_box()
    page.mouse.click(min(1200-185,rect['x']+rect['width']-170)+40, rect['y']+12+15)
    page.wait_for_timeout(150)
    messages=page.evaluate('window.__sent')
    assert any(x.get('type')=='omnigetCaptureMedia' and x['resource']['url'].endswith('video.mp4') for x in messages),messages
    # A second injection must be idempotent (old tabs use on-demand reinjection).
    page.add_script_tag(path=str(P))
    assert page.locator('#omniget-media-lens-host').count()==1, 'double-injection created extra overlay'
    # Players often put clickable controls over the video. Hovering that cover
    # should still reveal the inline button via the video's geometry.
    page.evaluate("""() => {
      const video = document.querySelector('video');
      const parent = document.createElement('div');
      parent.style.cssText = 'position:relative;width:640px;height:300px';
      video.before(parent);parent.append(video);
      const overlay=document.createElement('div');overlay.id='player-cover';
      overlay.style.cssText='position:absolute;inset:0;pointer-events:auto';
      parent.append(overlay);
    }""")
    page.locator('#player-cover').hover()
    page.wait_for_timeout(130)
    pill = page.evaluate('window.__lensRoot.getElementById("video").style.display')
    assert pill=='block', f'{extension}: on-page overlay blocked download control'
    print(f'{extension} DOM PASS: media kinds, poster thumbnail, no noise, safe badge, direct click, reinjection, overlay player')
    page.close()
  finally: browser.close()
