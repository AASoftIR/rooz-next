#!/usr/bin/env python3
"""Render actual compiled TypeScript frontend in Chromium with mocked Tauri RPC.
No live Telegram, YouTube, or Rust claims. Needs tsc and Playwright + Chromium.
"""
import re, subprocess, tempfile, shutil
from pathlib import Path
from playwright.sync_api import sync_playwright
root=Path(__file__).resolve().parents[1]
tsc=root/'node_modules/.bin/tsc'
if not tsc.exists(): tsc=shutil.which('tsc')
assert tsc, 'tsc unavailable'
with tempfile.TemporaryDirectory() as tmp:
    subprocess.run([str(tsc),'--project',str(root/'tsconfig.json'),'--noEmit','false','--outDir',tmp],check=True,cwd=root)
    js=(Path(tmp)/'main.js').read_text()
    js=re.sub(r'^import .*?;\s*$', '',js,flags=re.M)
    js=js[:js.rfind('bootstrap().catch(')]
    # Actual UI handlers, no generated mockup. Tauri bridge mocked at boundary.
    harness='''
window.calls=[]; window.rules=[]; window.queue=[]; window.pages=0; window.failScan=false; window.failCatalog=false; window.catalogDelay=20;
window.confirm=()=>true;
const fixture = [
 {id:91,source_kind:'message',asset_index:0,state:'locked',stars:10,media_size:0},
 {id:91,source_kind:'message',asset_index:1,state:'available',media_type:'video',media_name:'<img src=x onerror=alert(1)>',media_id:'9223372036854775807',media_size:123},
 {id:90,source_kind:'message',asset_index:-1,state:'protected',media_size:0}
];
async function invoke(cmd,args){window.calls.push({cmd,args});
 if(cmd==='telegram_accounts')return [{id:'acc',label:'Account'},{id:'acc2',label:'Account 2'}];
 if(cmd==='telegram_rpc'){
  if(args.method==='catalog_page'){await new Promise(r=>setTimeout(r,window.catalogDelay));if(window.failCatalog)throw Error('catalog connection failed');const off=args.params.offset;const rows=Array.from({length:Math.min(60,145-off)},(_,i)=>({id:off+i+1,title:off+i===144?'Deep archive match':'Chat '+(off+i+1),username:'user'+(off+i+1),is_user:true,archived:off+i===144,unread_count:0}));return {items:rows,next_offset:off+rows.length,has_more:off+rows.length<145};}
  if(args.method==='search_page'){const off=args.params.offset;return {items:[{id:off+1,peer_id:77,peer_title:'Fixture',text:'needle',paid_stars:25,paid_available:1,paid_locked:1}],next_offset:off+1,has_more:off===0};}
  if(args.method==='list_messages')return {items:[]};
  if(args.method==='resolve_peer')return {id:77,title:'Fixture'};
  if(args.method==='archive_page'){window.pages++;if(window.failScan)throw Error('test scan failed');return args.params.offset_id===0?{items:fixture,scanned:2,next_offset_id:90,has_more:true}:{items:[{id:80,source_kind:'message',asset_index:-1,state:'available',media_type:'photo',media_name:'second.jpg',media_id:'101',media_size:45}],scanned:1,next_offset_id:80,has_more:false};}
  if(args.method==='story_page')return {items:[{id:12,source_kind:'story',asset_index:-1,state:'available',media_type:'video',media_name:'story.mp4',media_id:'102',media_size:20}],scanned:1,next_offset_id:12,has_more:false};
  if(args.method==='test_reply_rule')return {matched:args.params.text.includes(args.params.pattern),response:args.params.response_text.replace('{message}',args.params.text),sends_message:false};
 }
 if(cmd==='telegram_enqueue_messages'){window.queue.push(...args.items);return args.items.map((x,i)=>({id:String(i)}));}
 if(cmd==='save_telegram_reply_rule'){window.rules.push(args.rule);return args.rule;}
 if(cmd==='enqueue_youtube_batch'){window.ytRequests=args.requests;return [];}
 if(['list_jobs','telegram_reply_rules','telegram_automations','schedules'].includes(cmd))return [];
 throw Error('unexpected mock command '+cmd);
}
const listen=async()=>()=>{}, open=async()=>'/tmp/downloads', save=async()=>null, convertFileSrc=x=>x, uiIcon=()=>'', importProxyProfiles=()=>[];
'''
    expose='''
state.accounts=[{id:'acc',label:'Account'}];state.activeAccount='acc';state.settings={download_dir:'/tmp/downloads',youtube_cookie_mode:'none',proxy_enabled:false};
window.telegramView=(section)=>{state.page='telegram';state.tgSection=section;return renderTelegram();};
window.archive=()=>archiveTelegramModal();window.responder=()=>replyRuleModal();
window.youtube=()=>{state.yt={title:'Fixture',source_type:'video',entries:[{id:'v',title:'Video',webpage_url:'https://www.youtube.com/watch?v=fixture',entry_type:'video'},{id:'p',title:'Playlist',webpage_url:'https://www.youtube.com/playlist?list=fixture',entry_type:'playlist'}]};state.ytSelected.clear();renderYouTube();};
'''
    with sync_playwright() as pw:
        browser=pw.chromium.launch(headless=True,executable_path=shutil.which('chromium') or '/usr/bin/chromium',args=['--no-sandbox'])
        page=browser.new_page(viewport={'width':1200,'height':900});errors=[];page.on('pageerror',lambda exc:errors.append(str(exc)))
        page.route('https://omniget.test/**',lambda r:r.fulfill(status=200,content_type='text/html',body='<html><body><div id="app"></div><div id="view"></div><div id="modal-root"></div></body></html>'))
        page.goto('about:blank');page.set_content('<html><body><div id="app"></div><div id="view"></div><div id="modal-root"></div></body></html>');page.evaluate("Object.defineProperty(window,'localStorage',{value:{getItem:()=>null,setItem:()=>{},removeItem:()=>{}}})");page.add_style_tag(path=str(root/'src/styles.css'));page.add_style_tag(path=str(root/'src/design-system.css'));page.add_script_tag(content=harness+js+expose)
        page.evaluate('archive()');page.locator('#arc-peer').fill('@fixture');page.locator('#arc-scan').click();page.wait_for_function("document.getElementById('arc-status').textContent.includes('1 locked')")
        assert page.locator('[data-arc-key]').count()==3 and page.locator('[data-arc-key]:disabled').count()==2
        assert page.locator('#arc-results img').count()==0
        page.locator('#arc-queue-all').click();page.wait_for_function('window.queue.length===2');page.wait_for_function("document.getElementById('arc-status').textContent.includes('End of collection')")
        assert page.evaluate('window.queue.map(x=>[x.message_id,x.asset_index,x.expected_media_id])')==[[91,1,'9223372036854775807'],[80,-1,'101']]
        page.locator('#modal-x').click();page.evaluate('archive()');page.locator('#arc-peer').fill('@fixture');page.locator('#arc-mode').select_option('active');page.locator('#arc-scan').click();page.wait_for_function("document.getElementById('arc-status').textContent.includes('1 selected')");page.locator('#modal-ok').click();page.wait_for_function('window.queue.length===3');assert page.evaluate('window.queue[2].source_kind')=='story'
        page.locator('#modal-x').click();page.evaluate('archive()');page.locator('#arc-peer').fill('@fixture');page.evaluate('window.failScan=true;window.pages=0');page.locator('#arc-queue-all').click();page.wait_for_function('window.pages===1');page.wait_for_timeout(350);assert page.evaluate('window.pages')==1,'infinite retry on scan failure';page.locator('#modal-x').click()
        page.evaluate('responder()');page.locator('#ar-pattern').fill('price');page.locator('#ar-response').fill('Received {message}');page.locator('#ar-test').click();page.wait_for_function("document.getElementById('ar-preview').textContent.includes('MATCH')");assert page.evaluate('window.rules.length')==0;page.locator('#modal-ok').click();page.wait_for_function('window.rules.length===1');assert page.evaluate('window.rules[0].only_private')
        page.evaluate('youtube()');page.locator('#yt-select-all').click();assert page.locator('.selection-count strong').inner_text()=='1';page.locator('.yt-advanced summary').click();page.locator('#yt-archive').uncheck();page.locator('#yt-clip-start').fill('3');page.locator('#yt-clip-end').fill('8');page.locator('#yt-container').select_option('mp4');page.locator('#yt-thumbnail').check();page.locator('#yt-info').check();page.locator('#yt-subformat').select_option('srt');page.locator('#yt-download').click();page.wait_for_function('window.ytRequests?.length===1');req=page.evaluate('window.ytRequests[0]');assert req['clip_start']==3 and req['clip_end']==8 and req['merge_container']=='mp4' and req['subtitle_format']=='srt' and req['write_thumbnail'] and req['write_info_json']
        page.evaluate("telegramView('downloads')");page.locator('#tg-chat-filter').fill('Deep archive match');page.locator('#tg-load-chats').click();page.wait_for_function("document.querySelector('#tg-catalog-status')?.textContent.includes('145 dialogs loaded')");assert page.locator('[data-catalog-chat]').count()==1;assert page.locator('[data-catalog-chat]').inner_text().find('Deep archive match')>=0
        page.locator('#tg-chat-filter').fill('');page.wait_for_function("document.querySelectorAll('[data-catalog-chat]').length===80");page.locator('#tg-catalog-visible').click();assert page.locator('[data-catalog-chat]').count()==145
        page.evaluate("telegramView('chats')");page.locator('#tg-chat-search').fill('@user145');page.wait_for_function("document.querySelectorAll('[data-catalog-chat]').length===1");assert page.locator('[data-catalog-chat]').get_attribute('data-catalog-chat')=='145'
        page.locator('#tg-catalog-kind').select_option('archived');assert page.locator('[data-catalog-chat]').count()==1
        page.evaluate('window.failCatalog=true');page.locator('#tg-catalog-refresh').click();page.wait_for_function("document.querySelector('#tg-catalog-status')?.textContent.includes('catalog connection failed')");page.evaluate('window.failCatalog=false;window.catalogDelay=300');page.locator('#tg-catalog-kind').select_option('all');page.locator('#tg-chat-search').fill('');page.locator('#tg-chat-load').click();page.locator('#tg-catalog-stop').click();page.wait_for_function("document.querySelector('#tg-catalog-status')?.textContent.includes('60 dialogs loaded')");assert page.locator('[data-catalog-chat]').count()==60
        page.evaluate("telegramView('search')");assert page.locator('#tg-global-scope').input_value()=='all';page.locator('#tg-global-query').fill('needle');page.locator('#tg-global-go').click();page.wait_for_function("document.querySelector('#tg-global-results')?.textContent.includes('1 accessible')");page.locator('#tg-global-next').click();page.wait_for_function("document.querySelectorAll('[data-global-open]').length===2");page.locator('[data-global-archive]').first.click();assert page.locator('#arc-mode').input_value()=='post';page.locator('#modal-x').click()
        assert not errors,errors
        browser.close()
print('Telegram Studio Chromium DOM PASS: protected rows, paid asset identity, full archive pagination, stories, scan failure stop, no-send responder preview, YouTube options, both chat catalogs, deep match, stop/error, global paging, paid post inspector')
