const tehran = 'Asia/Tehran';
export const prayerLabels = [['azan_morning', 'Fajr', 'اذان صبح'], ['sunrise', 'Sunrise', 'طلوع خورشید'], ['azan_noon', 'Dhuhr', 'اذان ظهر'], ['sunset', 'Sunset', 'غروب خورشید'], ['azan_night', 'Maghrib', 'اذان مغرب'], ['mid_night', 'Religious midnight', 'نیمه‌شب شرعی']];
const formatters = new Map();
function parts(date, calendar = 'gregory', tz = tehran) { const key = calendar + tz; let formatter = formatters.get(key); if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA-u-nu-latn', { calendar, timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    formatters.set(key, formatter);
} const values = formatter.formatToParts(date); return Object.fromEntries(values.map(p => [p.type, p.value])); }
export function localIranDates(now = new Date()) { const date = parts(now), solar = parts(now, 'persian'); return { gregorian: `${date.year}-${date.month}-${date.day}`, solar: `${solar.year}/${solar.month}/${solar.day}` }; }
/** Resolve a Tehran wall time without assuming the machine is in Iran. */
export function iranInstant(date, time) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))
        return null;
    const target = Date.parse(`${date}T${time}:00Z`);
    if (!Number.isFinite(target))
        return null;
    let guess = target;
    for (let i = 0; i < 3; i++) {
        const p = parts(new Date(guess));
        const utc = Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);
        guess += target - utc;
    }
    const final = new Date(guess), p = parts(final);
    return `${p.year}-${p.month}-${p.day}` === date && `${p.hour}:${p.minute}` === time ? final : null;
}
export function verifiedPrayers(data, now = new Date()) { if (data?.date !== localIranDates(now).gregorian || (data.city_id === undefined && data.city !== 'قم') || !data.prayers)
    return []; return prayerLabels.flatMap(([key, en, fa]) => { const time = data.prayers[key], at = iranInstant(data.date, time); return at ? [{ key, en, fa, time, at }] : []; }).sort((a, b) => a.at.getTime() - b.at.getTime()); }
export function dailyTools(data, now = new Date()) {
    const prayers = verifiedPrayers(data, now), next = prayers.find(p => p.at.getTime() > now.getTime());
    const sunrise = prayers.find(p => p.key === 'sunrise'), sunset = prayers.find(p => p.key === 'sunset');
    return { next, minutes: next ? Math.ceil((next.at.getTime() - now.getTime()) / 60000) : null, daylight: sunrise && sunset && sunset.at > sunrise.at ? Math.round((sunset.at.getTime() - sunrise.at.getTime()) / 60000) : null };
}
export function durationLabel(minutes, lang) { return lang === 'fa' ? `${Math.floor(minutes / 60)} ساعت و ${minutes % 60} دقیقه` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`; }
export function reminderDraft(data, key, now = new Date()) { const p = verifiedPrayers(data, now).find(p => p.key === key); if (!p || p.at <= now)
    return null; const at = p.at; const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`; const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`; return { ...p, day, localTime: time }; }
export function briefingDigest(data, lang, now = new Date()) {
    const fa = lang === 'fa', dates = localIranDates(now), lines = [`${fa ? 'تاریخ شمسی' : 'Solar Hijri'}: ${dates.solar}`, `${fa ? 'میلادی' : 'Gregorian'}: ${dates.gregorian}`];
    if (data?.date === dates.gregorian) {
        if (data.hijri)
            lines.push(`${fa ? 'قمری' : 'Lunar Hijri'}: ${data.hijri}`);
        for (const p of verifiedPrayers(data, now))
            lines.push(`${fa ? p.fa : p.en}: ${p.time} (${data.city})`);
        for (const e of data.events || [])
            lines.push(`${e.holiday ? '◆ ' : ''}${e.title}`);
        lines.push('Time.ir · ' + data.date);
    }
    else
        lines.push(fa ? 'تاریخ محاسبه‌شده محلی؛ مناسبت‌ها و اوقات شرعی تأیید نشده‌اند.' : 'Locally calculated dates; occasions and prayer times are not verified.');
    return lines.join('\n');
}
/** Choose an existing focus preset that ends at least five minutes before the event. */
export function focusBeforeEvent(data, now = new Date()) { const d = dailyTools(data, now); if (!d.next)
    return null; const free = Math.floor((d.next.at.getTime() - now.getTime()) / 60000) - 5; return [60, 45, 25, 15].find(n => n <= free) ?? null; }
/** Draft only future Fajr/Dhuhr/Maghrib reminders. Stable source signature avoids duplicate imports. */
export function prayerReminderBatch(data, tasks, lang, now = new Date()) {
    return ['azan_morning', 'azan_noon', 'azan_night'].flatMap(key => { const p = reminderDraft(data, key, now); if (!p || !data)
        return []; const details = `Time.ir · ${data.city_id ?? 234} · ${p.time} Asia/Tehran · ${data.date}`; if (tasks.some(t => t.details === details && t.due_date === p.day && t.due_time === p.localTime))
        return []; return [{ title: (lang === 'fa' ? p.fa + ' · ' + data.city : p.en + ' · ' + data.city), due_date: p.day, due_time: p.localTime, details, category: 'Personal', remind_before: 5 }]; });
}
