"""Actual Chromium UI, not a Tauri/WebKit or hardware test. No user data or network."""
from pathlib import Path
from playwright.sync_api import sync_playwright
import os
ROOT=Path(__file__).resolve().parents[1]
with sync_playwright() as p:
 browser=p.chromium.launch(headless=True,executable_path=os.environ.get('ROOZ_CHROMIUM','/usr/bin/chromium'),args=['--no-sandbox','--allow-file-access-from-files'])
 page=browser.new_page(viewport={'width':1000,'height':800},timezone_id='America/New_York')
 page.set_default_timeout(4000)
 errors=[];page.on('pageerror',lambda e:errors.append(str(e)))
 def load():
  page.set_content('<style>'+ (ROOT/'web/style.css').read_text(encoding="utf-8")+'</style><div id="app"></div>')
  page.evaluate("""() => { window.__testStorage ||= new Map(); Object.defineProperty(window,'localStorage',{configurable:true,value:{getItem:k=>window.__testStorage.get(k)||null,setItem:(k,v)=>window.__testStorage.set(k,String(v)),removeItem:k=>window.__testStorage.delete(k)}}); }""")
  page.add_script_tag(content='(()=>{'+(ROOT/'tests/browser-bundle.js').read_text(encoding="utf-8")+'})()')
 load()
 page.locator('#quick-title').wait_for()
 page.locator('#quick-title').fill('مرور معماری فردا ساعت ۵')
 page.locator('#quick-title').press('Enter')
 form=page.locator('#task-form');form.wait_for()
 assert form.locator('[name=command_time_confirm]').count()==1,'missing confirmation in task form'
 assert form.locator('[name=command_time_choice]').count()==2,'missing AM/PM choices'
 assert form.locator('[name=due_time]').is_disabled()
 form.locator('button[type=submit]').click();assert form.is_visible(),'saved without explicit confirmation'
 form.locator('[name=command_time_choice][value="17:00"]').check()
 form.locator('[name=command_time_confirm]').check()
 form.locator('button[type=submit]').click();form.wait_for(state='hidden')
 assert page.locator('#quick-title').input_value()==''
 page.locator('[data-action=navigate][data-view=tomorrow]').click()
 card=page.locator('.task-row').filter(has_text='مرور معماری');assert card.count()==1
 card.locator('[data-action=edit-task]').click();assert page.locator('#task-form [name=due_time]').input_value()=='17:00'
 page.locator('#task-form button[data-action=dismiss-modal]').click()
 page.locator('[data-action=navigate][data-view=calendar]').click()
 page.locator('[data-action=calendar-mode][data-mode=week]').click()
 saved=page.evaluate('Array.from(window.__testStorage.entries())');page.close();page=browser.new_page(viewport={'width':1000,'height':800},timezone_id='America/New_York');page.set_default_timeout(4000);page.on('pageerror',lambda e:errors.append(str(e)));page.evaluate('(entries)=>window.__testStorage=new Map(entries)',saved);load();page.locator('[data-action=navigate][data-view=calendar]').click()
 assert page.locator('[data-action=calendar-mode][data-mode=week]').evaluate("e=>e.classList.contains('active')")
 assert not errors,errors
 print('PASS actual Chromium: Persian task preview, confirmation, 17:00, one task, cleared capture, persistent calendar view; America/New_York')
 browser.close()
