# گزارش اصلاح CI و شکست ساخت OmniGet 0.5.1

## علت قطعی خطای ارسالی

لاگ ارسالی در مرحلهٔ `Bootstrap Arch build environment` و فرمان `pacman -Syu` متوقف شده بود. بسته‌های
`libmanette`، `libdvdnav` و `jbigkit` از `fastly.mirror.pkgbuild.com` دریافت نشدند؛ سپس pacman اعلام کرد
`failed to commit transaction (failed to retrieve some files)` و پردازش با کد ۱ خارج شد. این لاگ
**هیچ خطای کامپایل Rust یا TypeScript را نشان نمی‌دهد**، زیرا build هنوز به آن مراحل نرسیده بود.

## تغییرات مستقیم

1. image رسمی `archlinux:base-devel` به‌جای `archlinux:latest` انتخاب شد تا ابزارهای اولیهٔ ساخت آماده باشند.
2. `scripts/bootstrap-arch.sh` ایجاد شد؛ mirrorهای HTTPS معتبر با اپراتورهای متفاوت (geo.pkgbuild، kernel.org و Rackspace) را نصب می‌کند، ترتیب آن‌ها را در هر تلاش عوض می‌کند و هر بار **همگام‌سازی کامل و upgrade** را با `pacman -Syyu` انجام می‌دهد. هیچ `pacman -Sy` تنها یا `--overwrite` ناامن در کار نیست.
3. `noto-fonts` و `pipewire-jack` صریحاً انتخاب می‌شوند تا پرسش‌های ارائه‌دهندهٔ `ttf-font` و `jack` وارد مسیر CI نشوند.
4. Checkout پیش از اجرای bootstrap قرار گرفت، زیرا اسکریپت جدید داخل مخزن است.
5. `tests/test-arch-bootstrap.py` چهار سناریوی بدون شبکه با pacman ساختگی را آزمایش می‌کند: موفقیت فوری، موفقیت پس از یک یا دو خرابی، و شکست پس از تمام تلاش‌ها.
6. آزمون‌های frontend و extension قبل از PyInstaller و دانلودهای حجیم اجرا می‌شوند تا خطاهای ارزان زودتر دیده شوند.
7. `actions/upload-artifact@v4` خروجی‌ها را حتی بدون Serv00 نگه می‌دارد؛ مرحلهٔ Serv00 اختیاری است، پیکربندی ناقص گزارش می‌شود و خطاهای آن وضعیت موفقیت کامپایل را تغییر نمی‌دهند.
8. تلاش‌های `npm install` با تنظیمات retry مقاوم‌تر شده‌اند. تست DOM در Chromium نیز از درخواست‌های واقعی شبکه برای URLهای ساختگی جدا شده تا بی‌دلیل معطل بارگیری تصویر/ویدئو نشود.
9. نسخهٔ اپ، دو افزونه، فایل تنظیمات Tauri، Cargo و متن‌های ظاهری به `0.5.1` همگام شد. اسکریپت invariants دیگر نسخه را به یک عدد ثابت غیرقابل‌ارتقا گره نمی‌زند.

## تست‌های انجام‌شده در همین محیط

- `bash -n scripts/bootstrap-arch.sh` — موفق.
- `python tests/test-arch-bootstrap.py` — موفق (چهار سناریو).
- `python scripts/check-project.py` — موفق (۳۶ فایل ضروری، ۴۹ فرمان، ۳۸ invariant).
- `python scripts/smoke-web-lab.py` — موفق.
- `node tests/browser-bridge.test.mjs` — موفق.
- `python scripts/test-content-dom.py` — موفق با Chromium و mock پیام‌رسانی افزونه.
- بررسی syntax فایل‌های JS و YAML workflow — نتیجهٔ نهایی را در خروجی چک مربوطه ببینید.

## محدودهٔ اعتبار

بستهٔ تولیدی Arch هنوز **در این محیط دوباره ساخته نشده است**: دسترسی به مخزن‌های npm و ابزار Rust/Cargo در محیط بررسی وجود ندارد. تست mirrorها از pacman شبیه‌سازی‌شده استفاده می‌کند؛ بنابراین اصلاح شبکه‌ای به‌طور منطقی پوشش دارد اما دانلود واقعی ۲۵۶ بسته و کامپایل Rust باید توسط GitHub Actions تأیید شوند. ادعای رفع تمام باگ‌های درونی نرم‌افزار از این لاگ قابل اثبات نیست.

## اجرای نسخهٔ اصلاح‌شده

تمام محتوای ZIP سورس جدید را روی فایل‌های مخزن جایگزین کن و commit/push بزن. از صفحهٔ GitHub → Actions → Build OmniGet for Arch Linux یک اجرا آغاز کن. در خروجی job:

- ابتدا `Bootstrap Arch build environment` باید بسته‌ها را با mirror مستقل نصب کند.
- بعد `Repository invariant checks` و آزمون‌های frontend/extension اجرا می‌شوند.
- خروجی بسته‌های `.pkg.tar.zst` و فایل افزونه‌ها در **Artifacts** اجرای GitHub Actions در دسترس خواهند بود.
- اگر مرحلهٔ بعدی خطا داد، باید **متن خطای همان مرحله** بررسی شود؛ خطای دیگری از روی این لاگ قابل نتیجه‌گیری نیست.

### منابع طراحی mirrorها

لیست و روش رسمی: https://wiki.archlinux.org/title/Mirrors

و تصویر رسمی ابزارهای ساخت: https://hub.docker.com/_/archlinux
