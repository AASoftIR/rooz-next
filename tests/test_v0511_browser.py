"""Chromium test with disposable browser storage, not the native WebView."""
from pathlib import Path
from playwright.sync_api import sync_playwright
ROOT=Path(__file__).resolve().parents[1]
with sync_playwright() as p:
    browser=p.chromium.launch(headless=True,executable_path='/usr/bin/chromium',args=['--no-sandbox'])
    page=browser.new_page(viewport={'width':1000,'height':800},timezone_id='America/New_York');page.set_default_timeout(5000)
    errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
    page.set_content('<style>'+(ROOT/'web/style.css').read_text(encoding='utf-8')+'</style><div id="app"></div>')
    page.evaluate("""()=>{const store=new Map();Object.defineProperty(window,'localStorage',{configurable:true,value:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)}})}""")
    page.add_script_tag(content='(()=>{'+(ROOT/'tests/browser-bundle.js').read_text(encoding='utf-8')+'})()')
    page.locator('#quick-title').wait_for()
    for title in ['كتاب معماري ۵','Second task']:
        field=page.locator('#quick-title');field.fill(title);field.press('Enter');form=page.locator('#task-form');form.wait_for();form.locator('button[type=submit]').click();form.wait_for(state='hidden')
    field=page.locator('#task-search');field.fill('کتاب معماری 5')
    card=page.locator('#tasks-list .task-row');assert card.count()==1;assert card.get_attribute('draggable') is None
    task_id=card.get_attribute('data-task-id');assert field.evaluate('e=>e===document.activeElement')
    page.locator('#task-status').select_option('done');assert card.count()==0
    page.locator('[data-action=reset-task-filters]').click();assert card.count()>=2
    target=page.locator(f'#tasks-list [data-task-id="{task_id}"]');target.locator('[data-action=toggle-task]').click();page.wait_for_function("document.querySelector('#tasks-list .is-done')!==null")
    page.locator('#task-status').select_option('done');assert target.count()==1
    page.locator('#task-sort').select_option('priority');assert card.first.get_attribute('draggable') is None
    page.locator('#quick-title').fill('unsaved draft');page.locator('[data-action=navigate][data-view=tomorrow]').click();assert page.locator('#quick-title').input_value()=='unsaved draft'
    page.set_viewport_size({'width':320,'height':700});assert page.locator('.task-tools').evaluate('e=>e.scrollWidth<=e.clientWidth+2')
    assert not errors,errors;print('PASS Chromium: search normalization, status, sort, reset, draft preservation, narrow UI, no JS errors');browser.close()
