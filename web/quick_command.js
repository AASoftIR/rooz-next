/** Local deterministic input. Dates are calendar-local, never sent to AI. */
import { newTask, offset } from './backend.js';
const digits = (s) => s.replace(/[۰-۹٠-٩]/g, c => String(c.charCodeAt(0) - (c >= '۰' ? 0x6f0 : 0x660)));
const hours = { 'یک': '1', 'دو': '2', 'سه': '3', 'چهار': '4', 'پنج': '5', 'شش': '6', 'هفت': '7', 'هشت': '8', 'نه': '9', 'ده': '10', 'یازده': '11', 'دوازده': '12' };
export function quickCommand(raw, defaultDate, lang) {
    let title = digits(raw).replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').trim();
    if (!title || /^(?:حذف|پاک کن|تغییر|delete\b|remove\b|move\b)/i.test(title) || /روتین.*حذف|حذف.*روتین/.test(title))
        return null;
    const task = newTask(defaultDate);
    let warning = '';
    const alternatives = [];
    const relative = title.match(/(?:^|\s)(فردا|امروز|tomorrow|today)(?=\s|$)/i);
    if (relative) {
        task.due_date = offset(/فردا|tomorrow/i.test(relative[1]) ? 1 : 0);
        title = title.replace(relative[0], ' ');
    }
    const time = title.match(/(?:^|\s)(?:ساعت\s+|@|at\s+)(\d{1,2}|یک|دو|سه|چهار|پنج|شش|هفت|هشت|نه|ده|یازده|دوازده)(?::(\d{2}))?(?:\s*(صبح|عصر|شب|am|pm)(?=\s|$))?(?=\s|$)/i);
    if (time) {
        let h = Number(hours[time[1]] || time[1]), m = Number(time[2] || 0);
        const period = time[3]?.toLowerCase();
        if (h > 23 || m > 59 || h < 0 || (period && (h < 1 || h > 12)))
            throw Error(lang === 'fa' ? 'ساعت نامعتبر است' : 'Invalid time');
        const fmt = (v) => `${String(v).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
        if (period) {
            h = h % 12 + (/عصر|شب|pm/.test(period) ? 12 : 0);
        }
        else if (h >= 1 && h <= 12 && (!time[2] || time[1].length === 1)) {
            alternatives.push(fmt(h % 12), fmt(h % 12 + 12));
            warning = lang === 'fa' ? 'ساعت مبهم است؛ صبح یا عصر را در پیش‌نمایش انتخاب کنید.' : 'Ambiguous hour; choose AM or PM in preview.';
        }
        task.due_time = fmt(h);
        title = title.replace(time[0], ' ');
    }
    else if (/(?:^|\s)(ساعت|@)(?=\s|\d|$)/.test(title))
        throw Error(lang === 'fa' ? 'ساعت را به شکل ساعت ۱۷:۰۰ بنویسید' : 'Use an explicit time such as @17:00');
    title = title.replace(/^(?:add task\s+|create task\s+|افزودن کار\s+|کار جدید\s+)/i, '').replace(/\s+اضافه کن[.!؟]?$/, '').trim();
    if (!title)
        return null;
    task.title = title;
    return { task, warning, alternatives };
}
