# گزارش بررسی و بازسازی OmniGet — نسخهٔ 0.5.0

## دامنهٔ بررسی

مبنای کار فایل کامل `OmniGet-v0.4.0` بود (۱۰۲ ورودی ZIP، شامل برنامهٔ Tauri، Rust، TypeScript، افزونه‌های Firefox/Chromium، دو worker پایتون، کد قدیمی CLI و تنظیمات CI). بررسی معماری و مسیرهای مرتبط با شکایت کاربر انجام شده است. ادعای ممیزی خط‌به‌خط همهٔ مسیرهای Telegram/YouTube یا اجرای بستهٔ نهایی روی لینوکس کاربر وجود ندارد.

## نقشهٔ معماری موجود

- `src/main.ts` و `src/styles.css`: رابط اصلی Tauri و ناوبری، صف، کتابخانه، Web/IDM، YouTube، Telegram، ابزارها، تنظیمات؛ فراخوانی commandهای Rust و گوش‌دادن به eventهای برنامه.
- `src-tauri/src/lib.rs`, `commands.rs`, `state.rs`: شروع سرویس، commandهای Tauri و حالت مشترک.
- `src-tauri/src/bridge.rs`: API محلی `127.0.0.1:<bridge_port>` شامل `/pair`, `/ping`, `/heartbeat`, `/capture`, `/offer`, `/discover`, `/focus`, `/status`؛ token و ارسال eventهای Tauri.
- `src-tauri/src/capture_window.rs`: پنجرهٔ پیشنهاد/قبول/رد دانلود مرورگر.
- `src-tauri/src/db.rs`, `models.rs`: SQLite برای job، منابع مرورگر، تنظیمات و داده‌های Telegram و سایر بخش‌ها.
- `src-tauri/src/engine/http.rs`, `queue.rs`, `postprocess.rs`: دانلود HTTP چندبخشی و ادامه‌دار، زمان‌بندی صف، mirror و پردازش پس از دانلود.
- `src-tauri/src/youtube.rs`: مدیریت yt-dlp/Deno و کوکی‌های مرورگر.
- `src-tauri/src/telegram.rs`, `src-tauri/python/telegram_worker.py`: Telethon sidecar.
- `src-tauri/python/web_lab_worker.py`, `src-tauri/src/web_lab.rs`: تحلیل صفحه با Playwright و مرورگر.
- `extensions/{chromium,firefox}/background.js`: دیده‌بانی درخواست‌های مرورگر، گرفتن دانلودها، جفت‌سازی با Bridge، کشف و ارسال منابع.
- `extensions/{chromium,firefox}/content.js`: DOM/Performance scanning در صفحه و کنترل روی ویدئو/لینک.
- `extensions/{chromium,firefox}/popup.*`, `options.*`: رابط Media Lens و گزینه‌های افزونه.
- `.github/workflows/build-arch.yml`: آماده‌سازی Arch، workerها، yt-dlp، Deno، بستهٔ Tauri، افزونه‌ها و خروجی CI.
- `legacy/telegram-cli/`: ابزار قدیمی جدا از worker تولیدی؛ محل ۹ هشدار Dependency Graph.

## ریشه‌های مشکل Browser/IDM و اصلاحات

| قبل از اصلاح | ریشهٔ فنی | اصلاح انجام‌شده |
|---|---|---|
| نبود دکمه کنار ویدئو | `content.js` تنها badge عمومی گوشهٔ صفحه می‌ساخت | کنترل قابل کلیک روی `video` HTML5 و لینک مستقیمِ قابل دانلود، با دکمهٔ «Download» |
| پنجرهٔ افزونه نامفید | popup عمدتاً Scan و Send بدون فهرست قابل انتخاب داشت | Media Lens: کارت رسانه، فیلتر، جست‌وجو، کپی، دانلود تکی، ارسال دسته‌ای با محدودیت ۲۰ مورد |
| اسکن پرهزینه و تکراری | MutationObserver با هر تغییر، کل DOM را دوباره اسکن می‌کرد؛ صف بعد از flush پاک می‌شد | پردازش افزایشی nodeهای جدید/تغییریافته، cache سقف‌دار URL و تطبیق مشخصات برای حذف ارسال تکراری |
| ناپدیدشدن کشف‌ها هنگام قطع اتصال | `pending.delete()` قبل از موفقیت `/discover` و نبود مسیر حفظ retry | بازگرداندن batch شکست‌خورده به صف با retry افزایشی و توقف در بازهٔ ۱۵ ثانیه |
| آشفتگی رادار | منابع کم‌ارزش در کنار فایل‌های اصلی قرار می‌گرفتند | فیلتر پیش‌فرض «Best candidates»، حذف منابع image و resource از جریان جدید، آمار نوع و دامنه |
| وضعیت اتصال غلط | popup فقط `GET /ping` عمومی را به عنوان سلامت اتصال بررسی می‌کرد | پیش از اعلام اتصال، درخواست `/heartbeat` احرازهویت‌شده اجرا می‌شود |
| لینک‌های segment به جای خود ویدئو | requestهای media می‌توانستند به‌صورت منبع ویدئویی شمرده شوند | محدودسازی عملی گزارش‌ها؛ کار روی metadata و manifest ادامه پیدا می‌کند (برای برخی سایت‌ها همچنان لازم است بررسی شود) |

**محدودیت‌ها:** `blob:` در بسیاری از پلیرها به URL شبکهٔ قابل دانلود اشاره نمی‌کند و EME/DRM را نمی‌توان از راه عمومی استخراج کرد. برخی صفحات، محتوای iframe با دسترسی محدود، سرویس‌ورکرهای اختصاصی و media-source bufferهای پیچیده دارند. نمایش کنترل overlay برای HTML5 video یا لینک مستقیم تأیید شده است؛ این به معنی کارکرد قطعی روی تمام وب‌سایت‌ها نیست.

## هشدارهای امنیتی

عکس، ۹ هشدار وابستگی را در `legacy/telegram-cli/requirements.txt` نشان می‌دهد. نسخهٔ `urllib3==2.1.0` هیچ استفادهٔ مستقیم در فایل‌های CLI legacy نداشت؛ به‌جای اضافه‌کردن یک وابستگی بی‌نیاز، حذف شد. `python-dotenv` از `1.0.0` به `1.2.2` ارتقا یافت؛ `asyncio` و `pathlib` نیز پکیج‌های استاندارد پایتون هستند و از requirements حذف شدند. پس از commit و push باید منتظر اسکن مجدد Dependency Graph/Dependabot ماند؛ بستهٔ محلی به‌تنهایی هشدارهای روی GitHub را تغییر نمی‌دهد.

**ریسک امنیتی حل‌نشده:** بعضی منابع مرورگر حاوی Cookie/Referrer هستند و داده‌های احراز هویت در ساختار فعلی SQLite ذخیره می‌شوند. همچنین خودکار بودن `/pair` بر فرض قابل اعتماد بودن افزونه‌های نصب‌شده و پردازش‌های محلی استوار است. این موارد نیازمند طراحی مجدد secret storage و pairing با تأیید کاربر در محیط‌های چندکاربره هستند. این نسخه مدعی حل آن‌ها نیست.

## تست‌های انجام‌شده

- `python scripts/check-project.py`: PASS — ۳۲ فایل ضروری، ۴۹ command و ۳۸ invariant.
- `python scripts/smoke-web-lab.py`: PASS — شش منبع در تحلیل worker.
- `node tests/browser-bridge.test.mjs`: PASS — شناسایی فرمت، حذف تکراری، enrichment، ارسال، حفظ صف آفلاین، ارسال مجدد و capture.
- `python scripts/test-content-dom.py`: PASS — DOM واقعی در Chromium با mock فقط برای messaging؛ MP4/PDF/HLS، بدون نویز تصویر، ساخت overlay و کلیک روی کنترل دانلود.
- بررسی syntax هشت فایل جاوااسکریپت هر دو افزونه: PASS.
- `tsc --noEmit`: اجرای اولیه پس از اصلاح کد UI موفق بود؛ خروجی نهایی برای release بایستی در CI تکرار شود.

**انجام‌نشده:** build باینری Rust/Tauri و تست یکپارچهٔ واقعی افزونهٔ نصب‌شده با دسکتاپ Linux. ابزارchain Rust در محیط بررسی در دسترس نبود. تست persistent MV3 Chromium موجود در محیط آزمایشی به مرحلهٔ اجرای service worker نرسید. این محدودیت باید در CI/سیستم مقصد پوشش داده شود.

## راه‌اندازی و تست واقعی

1. سورس ZIP جدید را جایگزین نسخهٔ قبلی کن و push کن. خروجی بسته از workflow موجود با نسخهٔ جدید ساخته می‌شود.
2. افزونهٔ قدیمی را در `chrome://extensions` با **Reload** به‌روزرسانی کن یا مسیر `extensions/chromium` را با Load unpacked بارگذاری کن؛ در Firefox از Load Temporary Add-on برای تست و XPI امضاشده برای نصب دائمی استفاده کن.
3. OmniGet را اجرا کن و از بخش **Web / IDM** وضعیت Bridge را بررسی کن؛ در popup باید **Desktop connected** دیده شود.
4. یک صفحهٔ ساده با لینک PDF یا ویدئوی مستقیم MP4 باز کن. روی ویدئو حرکت کن؛ دکمهٔ Download ویدئو را بزن. سپس popup → Scan this page → Video/Files را بررسی کن.
5. یک بار برنامهٔ دسکتاپ را خاموش کن، در popup اسکن را تکرار کن، برنامه را روشن کن و از ارسال مجدد یا دانلود تکی استفاده کن.
6. فایل یا ویدئو را واقعاً دانلود کن و History/Queue/نام فایل/صدور Cookie در صورت نیاز را بررسی کن. برای HLS/DASH لازم است yt-dlp و FFmpeg نصب/بسته‌بندی شده باشند.
7. در GitHub → Security → Dependabot alerts، هشدارهای manifest قدیمی را بعد از اسکن مجدد بررسی کن. اگر هنوز هشدار باقی بود، زنجیرهٔ dependency دیگری را بازبینی کن.

## اقدام‌های بعدی برای نسخهٔ تولیدی

تست واقعی روی Firefox و Chromium نصب‌شده، مدیریت durable هنگام suspend شدن service worker، ذخیرهٔ امن credentials، مشاهده‌پذیری خطاهای Capture (log/diagnostics)، و اصلاح همهٔ edge caseهای HTTP stream و توقف/لغو دانلود باید اولویت بگیرند. اضافه‌کردن قابلیت بدون چنین تست‌هایی احتمال برگشت باگ را بالا می‌برد.
