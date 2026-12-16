"""Headless visual DOM check for the refreshed Voice controls, no microphone."""
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT=Path(__file__).resolve().parents[1]


def main():
    if not Path('/usr/lib/chromium/chromium').is_file():
        print('SKIP v0.4.14 browser UI: Chromium executable is not installed')
        return
    with sync_playwright() as pw:
        browser=pw.chromium.launch(executable_path='/usr/bin/chromium',headless=True,args=['--no-sandbox'])
        page=browser.new_page(viewport={'width':428,'height':680})
        errors=[]
        page.on('pageerror',lambda error:errors.append(str(error)))
        page.set_content('<style>'+(ROOT/'web/style.css').read_text(encoding="utf-8")+'</style><div id="app"></div>')
        page.evaluate('''() => {const store=new Map();Object.defineProperty(window,'localStorage',{
            configurable:true,value:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,String(v))}})}''')
        page.add_script_tag(content=(ROOT/'tests/browser-bundle.js').read_text(encoding="utf-8"))
        page.locator('[data-action="open-ai"]').first.click()
        page.locator('[data-ai-action="voice"]').click()
        assert page.locator('.ai-voice-test').is_visible()
        assert page.locator('.ai-direct-command').is_visible()
        assert page.locator('.ai-voice-diagnostics').is_visible()
        assert page.locator('.ai-voice-tools button').count()==2
        assert page.locator('.ai-speech-toggle').get_attribute('aria-pressed')=='false'
        assert page.locator('.ai-voice-stage').evaluate('el=>getComputedStyle(el).overflowY')=='auto'
        page.locator('[data-ai-action="toggle-speech"]').click()
        assert page.locator('.ai-speech-toggle').get_attribute('aria-pressed')=='true'
        page.locator('[data-ai-action="settings"]').click()
        page.locator('select[name="ai_voice_sensitivity"]').select_option('high')
        page.locator('#ai-settings-form button[type="submit"]').click()
        assert page.locator('select[name="ai_voice_sensitivity"]').input_value()=='high'
        page.locator('[data-ai-action="voice"]').click()
        assert page.locator('.ai-speech-toggle').get_attribute('aria-pressed')=='true'
        assert not errors,errors
        browser.close()
    print('PASS v0.4.14 voice controls, persisted sensitivity, scrolling and Piper toggle')


if __name__=='__main__':
    main()
