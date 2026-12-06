# OmniGet 0.5.2 — اصلاح خطای Firefox Add-on Linter

## پیام خطا

```text
UNSAFE_VAR_ASSIGNMENT: Unsafe assignment to innerHTML
extensions/firefox/content.js:164
web-ext lint --warnings-as-errors
```

## دلیل و اصلاح واقعی

در نسخهٔ 0.5.1 تابع `updateRadar()` رشتهٔ HTML را به `radarButton.innerHTML` منتسب می‌کرد. این روش حتی در صورت استفاده از شمارندهٔ عددی باعث اخطار Mozilla web-ext می‌شود و از نظر امنیتی نیز استفاده از ساخت HTML با رشته انتخاب مناسبی نیست.

اکنون در `ensurePill`، برچسب Media Lens با `document.createTextNode()` و عنصر `small` با `document.createElement()` ایجاد می‌شوند. شمارنده در `updateRadar` فقط از طریق `textContent` تغییر می‌کند. در نسخه‌های Chromium و Firefox یکسان اصلاح شده است. شرط کش کردن شمارنده به محتوای متن `small` وابسته شده تا زمانی که افزونه ابتدا رسانه‌ها را پیدا می‌کند و سپس DOM نشانگر را می‌سازد، مقدار اولیه درست نمایش داده شود.

## جلوگیری از تکرار خطا

`python scripts/check-project.py` اکنون استفاده از `innerHTML`/`outerHTML` و `insertAdjacentHTML` در content scriptهای مرورگر را رد می‌کند و تطبیق دو پیاده‌سازی را کنترل می‌کند. این تست قبل از `web-ext lint` در GitHub Actions اجرا می‌شود. `scripts/test-content-dom.py` رفتار واقعی رابط را برای هر دو اسکریپت در Chromium headless می‌سنجد.

## تست‌های اجراشده در محیط فعلی

- `python scripts/check-project.py` — موفق
- `node --check extensions/firefox/content.js` — موفق
- `node --check extensions/chromium/content.js` — موفق
- `python scripts/test-content-dom.py` — موفق برای هر دو افزونه: شمارندهٔ ۳→۴ و کلیک دانلود ویدئو
- `node tests/browser-bridge.test.mjs` — موفق، ۱۴ assertion
- `python scripts/smoke-web-lab.py` — موفق
- `python tests/test-arch-bootstrap.py` — موفق، ۴ سناریو

## محدودیت اعتبارسنجی

نمی‌توان نتیجهٔ `web-ext lint` را در این محیط به‌عنوان تست اجراشده گزارش کرد؛ اتصال DNS به `registry.npmjs.org` با `EAI_AGAIN` ناموفق است و ابزار `web-ext` محلی نصب نشده است. اصلاح مربوط به هشدار مشخص و تست‌های استاتیک و DOM موفق هستند؛ نتیجهٔ قطعی lint و build کامل نیازمند اجرای workflow GitHub Actions است.

## نصب

برای حداقل تغییر روی نسخهٔ 0.5.1، محتوای ZIP `OmniGet-v0.5.1-Firefox-Lint-HOTFIX.zip` را در ریشهٔ مخزن باز کن، commit و push کن. این Hotfix شمارهٔ نسخهٔ مخزن را تغییر نمی‌دهد. برای انتشار رسمی با شمارهٔ جدید، ZIP کامل 0.5.2 را جایگزین سورس قبلی کن.
