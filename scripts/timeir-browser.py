#!/usr/bin/env python3
"""Read-only browser fallback. Emits the site's own response; Rust validates date/city."""
import argparse
import json
import sys
import shutil
from urllib.parse import urlparse


def run(proxy, province_name="قم", city_name="قم"):
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        options = {'headless': True, 'timeout': 7000}
        binary = shutil.which('chromium') or shutil.which('chromium-browser')
        if binary:
            options['executable_path'] = binary
        if proxy:
            options['proxy'] = {'server': proxy.replace('socks5h://', 'socks5://', 1)}
        else:
            options['args'] = ['--no-proxy-server']
        browser = p.chromium.launch(**options)
        try:
            page = browser.new_page(locale='fa-IR', timezone_id='Asia/Tehran')
            page.set_default_timeout(5000)
            responses = []
            def collect(request):
                response = request.response()
                if (response is not None and request.method == 'POST' and urlparse(response.url).hostname == 'www.time.ir'
                        and response.ok and len(responses) < 12):
                    try:
                        text = response.text()
                        if len(text.encode()) <= 1_000_000:
                            responses.append(text)
                    except Exception:
                        pass
            page.on('requestfinished', collect)
            page.goto('https://www.time.ir/', wait_until='domcontentloaded', timeout=10000)
            if urlparse(page.url).hostname != 'www.time.ir':
                raise RuntimeError('Unexpected browser destination')
            home = page.content()
            if len(home.encode()) > 5_000_000:
                raise RuntimeError('Time.ir page too large')
            try:
                province = page.locator('#selectProvinceInput')
                city = page.locator('#selectCityInput')
                for control, name in ((province, province_name), (city, city_name)):
                    control.click()
                    control.fill(name)
                    page.get_by_role('option', name=name, exact=True).first.click()
                # Capture the actual server response, not a potentially stale DOM timetable.
                page.wait_for_timeout(1200)
                try:
                    page.wait_for_load_state('networkidle', timeout=3500)
                except Exception:
                    pass
            except Exception as exc:
                # Native code can still accept a Qom-labelled original page.
                return {'home': home, 'responses': responses, 'detail': str(exc)[:300]}
            return {'home': home, 'responses': responses, 'detail': 'Selected province and city dropdowns'}
        finally:
            browser.close()

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--proxy', default='')
    parser.add_argument('--province', default='قم')
    parser.add_argument('--city', default='قم')
    args = parser.parse_args()
    try:
        print(json.dumps(run(args.proxy, args.province, args.city), ensure_ascii=False))
    except Exception as exc:
        print(str(exc)[:500], file=sys.stderr)
        sys.exit(1)
