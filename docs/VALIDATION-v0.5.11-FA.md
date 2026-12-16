# Rooz Next 0.5.11 — Task tools & CircleCI

## مبنا و تغییرات
- آرشیو کامل Rooz-Next-0.5.10.zip از همین گفتگو؛ SHA-256 مبنا مطابق فایل همراه بود. هیچ فایل اصلی حذف نشده است. شماره نسخه در package.json، Cargo.toml و tauri.conf.json برابر 0.5.11 است.
- سه قابلیت بدون تغییر مدل داده: جست‌وجوی کارهای امروز/فردا (عنوان، توضیح، دسته، ساعت؛ نرمال‌سازی ی/ک عربی و ارقام فارسی/عربی)، فیلتر باز/انجام‌شده، مرتب‌سازی دستی/زمان/اولویت. تعداد نتیجه و پاک‌کردن فیلتر، حفظ فوکوس و رابط باریک/RTL. مرتب‌سازی نمایشی به ترتیب ذخیره‌شده دست نمی‌زند.
- اصلاح از دست رفتن پیش‌نویس ثبت سریع بین تب‌ها، جلوگیری از درخواست هم‌زمان تکمیل یک کار، بازسازی تقویم پس از تکمیل (نه فقط نخستین لیست)، جلوگیری از Drag مبهم در حالت فیلتر/مرتب‌سازی و بازگرداندن ترتیب در صورت شکست ذخیره. داده و جدول SQLite دست‌نخورده؛ مهاجرت جدید لازم نیست. کارایی واقعی KDE/X11 و سخت‌افزار اندازه‌گیری نشده است.
- فایل GitHub Actions بایت‌به‌بایت برابر مبنا (SHA-256: 8c6fa8fc855f72ba2e7e14e84f8ba6939b39de9118fde93459646fd22f9ae1ae). هیچ Push، Trigger، انتشار، آپلود زنده یا تغییر Secret انجام نشد.

## CircleCI
- `.circleci/config.yml` نسخه 2.1؛ `arch-appimage` تنها هدف خروجی AppImage x86_64 است، مطابق تصمیم 0.5.10. میزبان machine executor اوبونتو فقط برای Docker/checkout/تحویل است؛ تمام کامپایل، تست و بسته‌بندی داخل archlinux:base-devel با pacman انجام می‌شود. کانتینر ساخت بدون متغیرهای تحویل اجرا می‌شود. resource_class: large انتخاب شده؛ ظرفیت/پلن واقعی حساب بررسی نشده. شاخه‌های main/master و تگ v*؛ برای تگ، تطابق شماره نسخه لازم است. پارامتر deliver رشته‌ای true (پیش‌فرض) یا false برای اجرای بدون ارسال هیچ فایل.
- context `aasoft-delivery` برای هر دو Job؛ `SERV00_UPLOAD_URL` و `SERV00_UPLOAD_TOKEN` توسط uploader موجود خوانده می‌شوند؛ `CI_RELEASE_GITHUB_TOKEN` به GH_TOKEN فقط در adapter تحویل map می‌شود. نیاز به مجوز Contents: write برای همان مخزن. مقادیر Secret در کد نیستند. URL و پاسخ واقعی Serv00 آزمون نشده‌اند.
- بعد از تست‌ها، Rust unit tests، ساخت و استخراج/اعتبارسنجی AppImage، هش تولید و بررسی می‌شود. همان دو فایل به دو مقصد مستقل ارسال می‌شوند. GitHub با تگ یکتای run/commit و Draft، دانلود مجدد و SHA-256 هر دو فایل، سپس انتشار؛ بدون overwrite نسخه منتشرشده. هر دو مقصد تلاش می‌شوند و مشکل تحویل موفقیت بیلد را تغییر نمی‌دهد. وضعیت هر فایل و مقصد در console گزارش می‌شود، نه Job Summary اختصاصی GitHub. اگر GH CLI روی میزبان نباشد نصب محدود به زمان در همان worker انجام می‌شود.
- در شکست، `on_fail` لاگ کامل مرحله ساخت، فهرست بسته‌ها (اگر موجود باشد)، اطلاعات میزبان و run metadata را در ZIP به Serv00 می‌فرستد. خروجی و متادیتای API با collector مستقل پس از failed/canceled/unauthorized/not_run جمع می‌شود. هر URL خروجی قابل دسترس بدون بریدن ذخیره می‌شود. API token به URLهای امضاشده منتقل نمی‌شود. هیچ `store_artifacts` یا workspace برای فایل خروجی/لاگ وجود ندارد. GitHub فقط فایل‌های ساخت موفق را می‌گیرد؛ لاگ شکست به GitHub نمی‌رود.
- برای دریافت لاگ runner/checkout/setup لازم است `CIRCLECI_API_TOKEN` اختیاری (CircleCI token دارای مجوز خواندن پروژه و API v2/v1.1) در همان context اضافه شود. سه Secret موجود برای API CircleCI کافی نیستند. اگر وجود نداشته باشد collector گزارش پوشش ناقص می‌فرستد. لاگ‌هایی که CircleCI API expose نمی‌کند، لغو کل workflow، خرابی خود collector، خطای پردازش config قبل از ایجاد workflow یا دسترسی نداشتن context قابل تضمین نیستند. محدودیت حجم واقعی Serv00 و پاسخ سرور معلوم نیست؛ خطای آن به عنوان عدم تأیید گزارش می‌شود. از dump بی‌هدف متغیرهای محیطی یا ارسال خود Secret جلوگیری شده؛ محتوای لاگ‌های مرحله‌ای قابل دسترس عمداً truncate نمی‌شود.
- مرجع MeshCenter از Library: meshcenter-complete-source-v2.6.0.zip؛ فایل CircleCI در آن وجود نداشت. از scripts/deliver-release.sh برای الگوی دو مقصد مستقل، Draft و بازخوانی/هش قبل از انتشار استفاده شد. اسکریپت‌های Rooz مستقل و مخصوص قرارداد uploader موجود هستند.

## آزمون‌ها
| آزمون | نتیجه |
|---|---|
| TypeScript 5.8.3 typecheck و build:web | PASS |
| مجموعه 43 فرمان CI (آزمون‌های Python/JS قبلی و جدید) | 43/43 PASS |
| 7 تست جدید CircleCI (درون مجموعه 43 فرمان) | PASS؛ transport و API mock |
| Chromium: جست‌وجو فارسی، فیلتر، مرتب‌سازی، حفظ فوکوس و پیش‌نویس، عرض 320px | PASS |
| Chromium: ثبت دستور فارسی و انتخاب ساعت، حفظ حالت تقویم | PASS |
| SQLite آزمایشی، dedup، rollback، encoding | PASS |
| پارس YAML با PyYAML، Bash syntax، بررسی سیاست context/وابستگی/عدم artifact | PASS؛ جایگزین validator رسمی نیست |
| CircleCI CLI official validation | NOT RUN: `circleci: command not found`؛ تلاش دسترسی به GitHub و CircleCI برای نصب/اتصال با DNS error code 6 شکست خورد |
| CircleCI Cloud / Arch native / Rust/AppImage / آپلود واقعی | NOT RUN: ابزار Docker/Rust/CLI و دسترسی Cloud/توکن در محیط حاضر موجود نبود؛ کاربر منع Push و انتشار در این مرحله داده است |
| سلامت آرشیو | پس از بسته‌بندی بررسی می‌شود |

مرجع رسمی بررسی‌شده: https://circleci.com/docs/reference/configuration-reference/ ؛ https://circleci.com/docs/guides/orchestrate/analyze-pipelines-during-an-incident/ ؛ https://circleci.com/docs/guides/toolkit/how-to-use-the-circleci-local-cli/ ؛ https://circleci.com/developer/machine/image/ubuntu-2404

برای بررسی روی دستگاه دارای CircleCI CLI:
```
circleci config validate .circleci/config.yml
```
اولین تست cloud پس از قرار دادن سورس در branch مجاز با پارامتر `deliver="false"` هیچ آپلودی ندارد؛ حالت معمول default=true است. با توجه به دستور عدم Push، اجرای زنده در این تحویل انجام نشده. GitHub Actions دست‌نخورده است؛ اگر هم‌زمان هر دو CI را فعال نگه دارید، ممکن است دو Run مستقل انتشار داشته باشید. فایل‌های خروجی این تحویل سورس و گزارش‌اند، نه AppImage تاییدشده.
