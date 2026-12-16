const __mods = Object.create(null);
(() => {

/** Zero-dependency Persian calendar UI. Gregorian ISO dates remain storage keys. */
const persianParts = new Intl.DateTimeFormat('fa-IR-u-ca-persian-nu-latn', { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: 'UTC' });
const persianName = new Intl.DateTimeFormat('fa-IR-u-ca-persian', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const cache = new Map();
function solarParts(day) {
    let item = cache.get(day);
    if (item)
        return item;
    const parts = persianParts.formatToParts(new Date(day + 'T12:00:00Z'));
    const get = (name) => Number(parts.find(p => p.type === name)?.value || 0);
    item = { year: get('year'), month: get('month'), day: get('day') };
    if (cache.size > 1500)
        cache.clear();
    cache.set(day, item);
    return item;
}
function currentMonthStart(anchor, lang) {
    const d = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate(), 12);
    if (lang === 'en')
        return new Date(d.getFullYear(), d.getMonth(), 1, 12);
    for (let n = 0; n < 32; n++) {
        const key = toISO(d);
        if (solarParts(key).day === 1)
            return d;
        d.setDate(d.getDate() - 1);
    }
    return d;
}
function toISO(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
function shiftCalendarMonth(anchor, delta, lang) {
    if (lang === 'en')
        return new Date(anchor.getFullYear(), anchor.getMonth() + delta, 1, 12);
    let d = currentMonthStart(anchor, 'fa');
    for (let i = 0; i < Math.abs(delta); i++) {
        if (delta > 0) {
            d.setDate(d.getDate() + 33);
            d = currentMonthStart(d, 'fa');
        }
        else {
            d.setDate(d.getDate() - 1);
            d = currentMonthStart(d, 'fa');
        }
    }
    return d;
}
function dateDisplay(date, lang, options) {
    return new Intl.DateTimeFormat(lang === 'fa' ? 'fa-IR-u-ca-persian' : 'en-US', options).format(new Date(date + 'T12:00:00'));
}
/** Convert a Persian date to an ISO storage key without changing UTC time zones.
 *  The scan is bounded to one Persian year, and is only used for form submissions. */
function solarToISO(value) {
    const m = value.trim().replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 1776)).replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 1632)).match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})$/);
    if (!m)
        return null;
    const year = Number(m[1]), month = Number(m[2]), day = Number(m[3]);
    if (year < 1200 || year > 1500 || month < 1 || month > 12 || day < 1 || day > 31)
        return null;
    const start = new Date(year + 621, 2, 15, 12);
    for (let i = 0; i < 380; i++) {
        const key = toISO(start), p = solarParts(key);
        if (p.year === year && p.month === month && p.day === day)
            return key;
        start.setDate(start.getDate() + 1);
    }
    return null;
}
function isoToSolar(day) {
    if (!/^\d{4}-\d\d-\d\d$/.test(day))
        return '';
    const p = solarParts(day);
    return `${p.year}/${String(p.month).padStart(2, '0')}/${String(p.day).padStart(2, '0')}`;
}

__mods.solar = {persianName,solarParts,currentMonthStart,toISO,shiftCalendarMonth,dateDisplay,solarToISO,isoToSolar};
})();
(() => {
const {solarParts} = __mods.solar;

const defaultRule = () => ({ calendar: 'gregorian', parity: 'all', day_class: 'all', weekend_days: [4], months: [], month_days: [], include_dates: [], exclude_dates: [] });
const ruleCache = new WeakMap();
function getRule(r) {
    const existing = ruleCache.get(r);
    if (existing)
        return existing;
    let parsed;
    try {
        const obj = JSON.parse(r.rule_json || '{}');
        parsed = { ...defaultRule(), ...obj };
    }
    catch {
        parsed = defaultRule();
    }
    ruleCache.set(r, parsed);
    return parsed;
}
function ruleMatches(r, day) {
    const rule = getRule(r), weekday = (asDate(day).getUTCDay() + 6) % 7;
    if (rule.exclude_dates?.includes(day))
        return false;
    if (rule.include_dates?.includes(day))
        return true;
    const parts = rule.calendar === 'jalali' ? solarParts(day) : { month: asDate(day).getUTCMonth() + 1, day: asDate(day).getUTCDate() };
    if (rule.months?.length && !rule.months.includes(parts.month))
        return false;
    if (rule.month_days?.length && !rule.month_days.includes(parts.day))
        return false;
    if (rule.parity === 'odd' && parts.day % 2 !== 1)
        return false;
    if (rule.parity === 'even' && parts.day % 2 !== 0)
        return false;
    const weekend = (rule.weekend_days?.length ? rule.weekend_days : [4]).includes(weekday);
    if (rule.day_class === 'weekend' && !weekend)
        return false;
    if (rule.day_class === 'workday' && weekend)
        return false;
    return true;
}
// Dates are ISO local-calendar days. UTC arithmetic prevents DST from shifting recurrence dates.
function asDate(day) { return new Date(`${day}T12:00:00Z`); }
function dayKey(date) { return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`; }
function shiftDay(day, step) { const d = asDate(day); d.setUTCDate(d.getUTCDate() + step); return dayKey(d); }
function validDay(day) { return /^\d{4}-\d\d-\d\d$/.test(day) && dayKey(asDate(day)) === day; }
const recurrenceCache = new WeakMap();
function occursOn(r, day) {
    let cache = recurrenceCache.get(r);
    if (cache?.has(day))
        return cache.get(day);
    const result = computeOccurrence(r, day);
    if (!cache) {
        cache = new Map();
        recurrenceCache.set(r, cache);
    }
    if (cache.size > 500)
        cache.clear();
    cache.set(day, result);
    return result;
}
function computeOccurrence(r, day) {
    if (!validDay(day) || !validDay(r.start_date) || day < r.start_date)
        return false;
    if (getRule(r).exclude_dates.includes(day))
        return false;
    if (getRule(r).include_dates.includes(day))
        return true;
    if (getRule(r).only_dates)
        return false;
    if (!ruleMatches(r, day))
        return false;
    const d = asDate(day), start = asDate(r.start_date);
    switch (r.schedule_kind) {
        case 'daily': return true;
        case 'weekly': {
            const mondayIndex = (d.getUTCDay() + 6) % 7;
            return (r.weekdays_mask & (1 << mondayIndex)) !== 0;
        }
        case 'interval': {
            const distance = Math.round((d.getTime() - start.getTime()) / 86400000);
            return distance % Math.max(1, r.interval_days) === 0;
        }
        case 'monthly': {
            if (getRule(r).calendar === 'jalali') {
                const current = solarParts(day);
                const next = solarParts(shiftDay(day, 1));
                return current.day === r.month_day || (next.month !== current.month && next.day === 1 && current.day < r.month_day);
            }
            const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
            return d.getUTCDate() === Math.min(r.month_day, last);
        }
        default: return false;
    }
}
function nextOccurrence(r, from) {
    if (r.schedule_kind === 'anytime')
        return null;
    let d = from > r.start_date ? from : r.start_date;
    for (let i = 0; i < 370; i++, d = shiftDay(d, 1)) {
        if (occursOn(r, d))
            return d;
    }
    return null;
}
function completedOn(history, id, date) { return history.some(x => x.routine_id === id && x.occurrence_date === date); }
function routineNext(r, history, today) {
    if (!r.enabled)
        return null;
    return nextOccurrence(r, completedOn(history, r.id, today) ? shiftDay(today, 1) : today);
}
function scheduleLabel(r, lang) {
    const fa = lang === 'fa';
    if (getRule(r).only_dates)
        return fa ? 'فقط تاریخ‌های انتخابی' : 'Selected dates only';
    switch (r.schedule_kind) {
        case 'anytime': return fa ? 'هر زمان که لازم شد' : 'Whenever needed';
        case 'daily': {
            const rules = getRule(r);
            if (rules.parity !== 'all')
                return rules.parity === 'odd' ? (fa ? 'روزهای فرد' : 'Odd dates') : (fa ? 'روزهای زوج' : 'Even dates');
            if (rules.day_class !== 'all')
                return rules.day_class === 'weekend' ? (fa ? 'آخر هفته' : 'Weekends') : (fa ? 'روزهای کاری' : 'Workdays');
            return fa ? 'هر روز' : 'Every day';
        }
        case 'weekly': {
            const labels = fa ? ['د', 'س', 'چ', 'پ', 'ج', 'ش', 'ی'] : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
            return labels.filter((_, i) => r.weekdays_mask & (1 << i)).join(' · ') || (fa ? 'هفتگی' : 'Weekly');
        }
        case 'interval': return fa ? `هر ${r.interval_days} روز` : `Every ${r.interval_days} days`;
        case 'monthly': return fa ? `روز ${r.month_day} هر ماه` : `Day ${r.month_day} each month`;
    }
}
function routineDraft(today) {
    return { id: 0, title: '', details: '', category: 'Personal', schedule_kind: 'weekly', weekdays_mask: 31, interval_days: 3, month_day: 1, start_date: today, due_time: '', remind_before: 0, enabled: true, created_at: 0, updated_at: 0, completion_count: 0, rule_json: '{}' };
}
/** A scheduled template included by a due parent is not a second daily obligation. */
function scheduledRoots(snapshot, day) {
    const due = snapshot.routines.filter(r => r.enabled && r.schedule_kind !== 'anytime' && occursOn(r, day));
    const enabled = new Set(snapshot.routines.filter(r => r.enabled).map(r => r.id));
    const bit = 1 << ((asDate(day).getUTCDay() + 6) % 7), edges = new Map();
    for (const item of snapshot.routine_items) {
        if (item.linked_routine_id && item.weekdays_mask & bit && enabled.has(item.linked_routine_id)) {
            const list = edges.get(item.routine_id) || [];
            list.push(item.linked_routine_id);
            edges.set(item.routine_id, list);
        }
    }
    const included = new Set();
    for (const r of due) {
        const stack = [...(edges.get(r.id) || [])], seen = new Set([r.id]);
        while (stack.length) {
            const id = stack.pop();
            if (seen.has(id))
                continue;
            seen.add(id);
            included.add(id);
            stack.push(...(edges.get(id) || []));
        }
    }
    return due.filter(r => !included.has(r.id));
}

__mods.routines = {defaultRule,getRule,ruleMatches,asDate,dayKey,shiftDay,validDay,occursOn,nextOccurrence,completedOn,routineNext,scheduleLabel,routineDraft,scheduledRoots};
})();
(() => {
const {occursOn} = __mods.routines;

const resizeDirections = Object.freeze({ n: 'North', s: 'South', e: 'East', w: 'West', nw: 'NorthWest', ne: 'NorthEast', sw: 'SouthWest', se: 'SouthEast' });
const native = Boolean(window.__TAURI__?.core?.invoke);
const KEY = 'rooz-next-preview-v2';
let previewFullscreen = false;
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const offset = (days) => { const d = new Date(); d.setDate(d.getDate() + days); return iso(d); };
let fallback;
function demo() {
    return {
        tasks: [
            { id: 1, title: 'Plan the week ahead', details: 'A little clarity makes the rest feel lighter.', due_date: offset(0), due_time: '09:30', category: 'Personal', done: true, priority: 1, recurrence: 'none', remind_before: 0, position: 0, alerted_for: '', snooze_until: 0 },
            { id: 2, title: 'Build something beautiful', details: 'One meaningful hour of deep work.', due_date: offset(0), due_time: '11:00', category: 'Work', done: false, priority: 2, recurrence: 'none', remind_before: 15, position: 1, alerted_for: '', snooze_until: 0 },
            { id: 3, title: 'Read 20 pages', details: 'Keep the streak going.', due_date: offset(0), due_time: '17:30', category: 'Personal', done: false, priority: 0, recurrence: 'daily', remind_before: 5, position: 2, alerted_for: '', snooze_until: 0 },
            { id: 4, title: 'Evening reflection', details: 'Capture a small win from today.', due_date: offset(0), due_time: '21:00', category: 'Study', done: false, priority: 0, recurrence: 'none', remind_before: 0, position: 3, alerted_for: '', snooze_until: 0 },
            { id: 5, title: 'Sketch new interface concepts', details: 'Experiment with the details.', due_date: offset(1), due_time: '10:00', category: 'Work', done: false, priority: 1, recurrence: 'none', remind_before: 10, position: 0, alerted_for: '', snooze_until: 0 },
            { id: 6, title: 'A little time outdoors', details: 'Get some fresh air.', due_date: offset(1), due_time: '18:00', category: 'Personal', done: false, priority: 0, recurrence: 'none', remind_before: 0, position: 1, alerted_for: '', snooze_until: 0 },
        ],
        notes: [
            { id: 1, title: 'Ideas worth keeping', body: '<h2>Small sparks, big possibilities ✨</h2><p>Build a <strong>calmer daily rhythm</strong> — one that leaves room for curiosity.</p><ul><li>Make the ordinary feel wonderful.</li><li>Keep it simple, keep it moving.</li></ul>', body_format: 'html', category: 'Ideas', updated_at: Math.floor(Date.now() / 1000) },
            { id: 2, title: 'This week’s intentions', body: '<p>More focus. Fewer tabs. Better breaks.</p>', body_format: 'html', category: 'Personal', updated_at: Math.floor(Date.now() / 1000) - 6000 },
            { id: 3, title: 'A note to future me', body: '<p>Progress does not need to be loud.</p>', body_format: 'html', category: 'Study', updated_at: Math.floor(Date.now() / 1000) - 9000 }
        ],
        routines: [
            { id: 1, title: 'Morning movement', details: 'A relaxed start to the day', category: 'Health', schedule_kind: 'daily', weekdays_mask: 127, interval_days: 1, month_day: 1, start_date: offset(-9), due_time: '08:15', remind_before: 5, enabled: true, created_at: 0, updated_at: 0, completion_count: 0, rule_json: '{}' },
            { id: 2, title: 'Grocery run', details: 'Keep a reusable list of things to buy', category: 'Errands', schedule_kind: 'anytime', weekdays_mask: 127, interval_days: 1, month_day: 1, start_date: offset(-4), due_time: '', remind_before: 0, enabled: true, created_at: 0, updated_at: 0, completion_count: 0, rule_json: '{}' },
            { id: 3, title: 'Review the weekly plan', details: 'Clear inbox and prepare next steps', category: 'Personal', schedule_kind: 'weekly', weekdays_mask: 1, interval_days: 1, month_day: 1, start_date: offset(-20), due_time: '18:00', remind_before: 15, enabled: true, created_at: 0, updated_at: 0, completion_count: 0, rule_json: '{}' },
            { id: 4, title: 'Deep clean the desk', details: 'Refresh the workspace', category: 'Home', schedule_kind: 'interval', weekdays_mask: 127, interval_days: 3, month_day: 1, start_date: offset(-5), due_time: '', remind_before: 0, enabled: true, created_at: 0, updated_at: 0, completion_count: 0, rule_json: '{}' },
        ],
        routine_completions: [], routine_items: [], routine_item_completions: [], focus_sessions: [],
        settings: { language: 'en', motion: 'true', voice: 'false', accent: 'violet', categories: 'Personal,Work,Study,Ideas' }
    };
}
try {
    const raw = localStorage.getItem(KEY);
    fallback = raw ? JSON.parse(raw) : demo();
    fallback.routines ??= [];
    fallback.routine_completions ??= [];
    fallback.routine_items ??= [];
    fallback.routine_item_completions ??= [];
    fallback.focus_sessions ??= [];
    fallback.routines.forEach(r => { r.rule_json ??= '{}'; r.completion_count ??= fallback.routine_completions.filter(c => c.routine_id === r.id).length; });
}
catch {
    fallback = demo();
}
function persist() { localStorage.setItem(KEY, JSON.stringify(fallback)); }
function nextId(items) { return Math.max(0, ...items.map(x => x.id)) + 1; }
function wrap(fn) { const value = fn(); persist(); return Promise.resolve(structuredClone(value)); }
function invoke(cmd, args = {}) { return window.__TAURI__.core.invoke(cmd, args); }
const backend = {
    bootstrap: () => native ? invoke('bootstrap') : Promise.resolve(structuredClone(fallback)),
    saveTask: (task) => native ? invoke('save_task', { task }) : wrap(() => {
        let x = { ...task };
        if (x.id) {
            fallback.tasks = fallback.tasks.map(t => t.id === x.id ? x : t);
        }
        else {
            x.id = nextId(fallback.tasks);
            x.position = fallback.tasks.filter(t => t.due_date === x.due_date).length;
            fallback.tasks.push(x);
        }
        return x;
    }),
    toggleTask: (id) => native ? invoke('toggle_task', { id }) : wrap(() => { const t = fallback.tasks.find(t => t.id === id); t.done = !t.done; return t; }),
    carryOverdue: () => native ? invoke('carry_overdue') : wrap(() => {
        const today = offset(0);
        const changed = fallback.tasks.filter(t => !t.done && t.recurrence === 'none' && t.due_date < today)
            .sort((a, b) => a.due_date.localeCompare(b.due_date) || a.position - b.position).slice(0, 2000);
        let pos = Math.max(-1, ...fallback.tasks.filter(t => t.due_date === today).map(t => t.position)) + 1;
        for (const task of changed) {
            task.due_date = today;
            task.position = pos++;
            task.alerted_for = '';
            task.snooze_until = 0;
        }
        return changed;
    }),
    applyDayPlan: (date, moves) => native ? invoke('apply_day_plan', { date, moves }) : wrap(() => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || moves.length < 1 || moves.length > 24)
            throw Error('Invalid day plan');
        const idSet = new Set();
        // Stage all validation first so preview mode has the same atomic contract.
        const originals = moves.map(move => {
            const task = fallback.tasks.find(t => t.id === move.id);
            if (!task || idSet.has(move.id) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(move.due_time) || task.done || task.due_time || task.recurrence !== 'none' || task.due_date > date)
                throw Error('Plan is stale or contains invalid tasks');
            idSet.add(move.id);
            return task;
        });
        let position = Math.max(-1, ...fallback.tasks.filter(t => t.due_date === date).map(t => t.position)) + 1;
        return originals.map((task, i) => { task.due_date = date; task.due_time = moves[i].due_time; task.position = position++; task.alerted_for = ''; task.snooze_until = 0; return task; });
    }),
    logFocusSession: (taskId, startedAt, durationSeconds) => native ? invoke('log_focus_session', { taskId, startedAt, durationSeconds }) : wrap(() => {
        if (durationSeconds < 60 || durationSeconds > 7200 || startedAt > Math.floor(Date.now() / 1000) + 5 || startedAt < Math.floor(Date.now() / 1000) - 7 * 86400)
            throw Error('Invalid focus session');
        if (taskId != null && !fallback.tasks.some(x => x.id === taskId))
            throw Error('Focus target no longer exists');
        const session = { id: nextId(fallback.focus_sessions), task_id: taskId, started_at: startedAt, completed_at: Math.floor(Date.now() / 1000), duration_seconds: durationSeconds };
        fallback.focus_sessions.unshift(session);
        return session;
    }),
    deleteTask: (id) => native ? invoke('delete_task', { id }) : wrap(() => {
        fallback.tasks = fallback.tasks.filter(t => t.id !== id);
        // Match native SQLite ON DELETE SET NULL: the focus effort still counts.
        for (const session of fallback.focus_sessions)
            if (session.task_id === id)
                session.task_id = null;
    }),
    reorder: (ids) => native ? invoke('reorder_tasks', { ids }) : wrap(() => { ids.forEach((id, i) => { const t = fallback.tasks.find(t => t.id === id); if (t)
        t.position = i; }); }),
    saveNote: (note) => native ? invoke('save_note', { note }) : wrap(() => {
        let n = { ...note, updated_at: Math.floor(Date.now() / 1000) };
        if (n.id) {
            fallback.notes = fallback.notes.map(x => x.id === n.id ? n : x);
        }
        else {
            n.id = nextId(fallback.notes);
            fallback.notes.unshift(n);
        }
        return n;
    }),
    deleteNote: (id) => native ? invoke('delete_note', { id }) : wrap(() => { fallback.notes = fallback.notes.filter(n => n.id !== id); }),
    saveRoutine: (routine) => native ? invoke('save_routine', { routine }) : wrap(() => {
        if (!routine.title.trim())
            throw Error('A routine needs a title');
        const r = { ...routine, updated_at: Math.floor(Date.now() / 1000) };
        if (r.id) {
            const i = fallback.routines.findIndex(x => x.id === r.id);
            if (i < 0)
                throw Error('Routine missing');
            fallback.routines[i] = r;
        }
        else {
            r.id = nextId(fallback.routines);
            r.created_at = r.updated_at;
            fallback.routines.unshift(r);
        }
        return r;
    }),
    saveRoutinePlan: (routine, items) => native ? invoke('save_routine_plan', { routine, items }) : wrap(() => {
        if (!routine.title.trim())
            throw Error('Routine needs a title');
        const r = { ...routine, updated_at: Math.floor(Date.now() / 1000) };
        if (r.id && !fallback.routines.some(x => x.id === r.id))
            throw Error('Routine missing');
        if (!r.id) {
            r.id = nextId(fallback.routines);
            r.created_at = r.updated_at;
        }
        const seen = new Set();
        let maxId = Math.max(0, ...fallback.routine_items.map(x => x.id));
        const next = items.map((item, i) => { const x = { ...item, id: item.id || ++maxId, routine_id: r.id, position: i }; seen.add(x.id); return x; });
        if (next.some(item => item.linked_routine_id === r.id))
            throw Error('A routine cannot include itself');
        if (next.some(item => item.id > 0 && fallback.routine_items.some(old => old.id === item.id && old.routine_id !== r.id)))
            throw Error('Checklist item belongs to another routine');
        const graph = [...fallback.routine_items.filter(x => x.routine_id !== r.id), ...next];
        for (const link of next.filter(x => x.linked_routine_id != null)) {
            if (!fallback.routines.some(x => x.id === link.linked_routine_id))
                throw Error('Linked routine does not exist');
            const pending = [link.linked_routine_id], visited = new Set();
            while (pending.length) {
                const current = pending.pop();
                if (current === r.id)
                    throw Error('Routine inclusion would create a cycle');
                if (visited.has(current))
                    continue;
                visited.add(current);
                for (const child of graph.filter(x => x.routine_id === current && x.linked_routine_id != null))
                    pending.push(child.linked_routine_id);
            }
        }
        if (routine.id) {
            fallback.routines = fallback.routines.map(x => x.id === r.id ? r : x);
        }
        else
            fallback.routines.unshift(r);
        fallback.routine_items = fallback.routine_items.filter(x => x.routine_id !== r.id || seen.has(x.id));
        for (const item of next) {
            const index = fallback.routine_items.findIndex(x => x.id === item.id);
            if (index >= 0)
                fallback.routine_items[index] = item;
            else
                fallback.routine_items.push(item);
        }
        return { routine: r, items: next };
    }),
    toggleRoutineItem: (itemId, date) => native ? invoke('toggle_routine_item', { itemId, date }) : wrap(() => {
        const item = fallback.routine_items.find(x => x.id === itemId);
        if (!item)
            throw Error('Item not found');
        const existing = fallback.routine_item_completions.findIndex(x => x.item_id === itemId && x.occurrence_date === date);
        const checked = existing < 0;
        if (checked)
            fallback.routine_item_completions.push({ id: nextId(fallback.routine_item_completions), item_id: itemId, occurrence_date: date, completed_at: Date.now() / 1000 | 0 });
        else
            fallback.routine_item_completions.splice(existing, 1);
        const weekday = (new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7;
        const bit = 1 << weekday;
        const dueOrEmbedded = (id, seen = new Set()) => {
            if (seen.has(id))
                return false;
            seen.add(id);
            const routine = fallback.routines.find(r => r.id === id);
            if (routine?.enabled && (routine.schedule_kind === 'anytime' && routine.start_date <= date || occursOn(routine, date)))
                return true;
            return fallback.routine_items.some(i => i.linked_routine_id === id && (i.weekdays_mask & bit) !== 0 && dueOrEmbedded(i.routine_id, new Set(seen)));
        };
        const affected_items = [[itemId, checked]], affected_routines = [];
        const queue = [item.routine_id];
        let visited = 0;
        while (queue.length) {
            const current = queue.shift();
            if (++visited > 10000)
                throw Error('Routine inclusion depth exceeded safe limit');
            const needed = fallback.routine_items.filter(x => x.routine_id === current && x.required && (x.weekdays_mask & bit) !== 0);
            const whole = needed.length > 0 && needed.every(x => fallback.routine_item_completions.some(c => c.item_id === x.id && c.occurrence_date === date));
            const existingWhole = fallback.routine_completions.findIndex(c => c.routine_id === current && c.occurrence_date === date);
            if (whole && existingWhole < 0) {
                fallback.routine_completions.push({ id: nextId(fallback.routine_completions), routine_id: current, occurrence_date: date, completed_at: Date.now() / 1000 | 0 });
                const r = fallback.routines.find(x => x.id === current);
                if (r)
                    r.completion_count++;
            }
            else if (!whole && existingWhole >= 0) {
                fallback.routine_completions.splice(existingWhole, 1);
                const r = fallback.routines.find(x => x.id === current);
                if (r)
                    r.completion_count = Math.max(0, r.completion_count - 1);
            }
            affected_routines.push([current, whole]);
            for (const link of fallback.routine_items.filter(x => x.linked_routine_id === current && (x.weekdays_mask & bit) !== 0 && dueOrEmbedded(x.routine_id))) {
                const old = fallback.routine_item_completions.findIndex(c => c.item_id === link.id && c.occurrence_date === date);
                if (whole && old < 0)
                    fallback.routine_item_completions.push({ id: nextId(fallback.routine_item_completions), item_id: link.id, occurrence_date: date, completed_at: Date.now() / 1000 | 0 });
                if (!whole && old >= 0)
                    fallback.routine_item_completions.splice(old, 1);
                affected_items.push([link.id, whole]);
                queue.push(link.routine_id);
            }
        }
        return { checked, whole_complete: affected_routines[0]?.[1] || false, affected_items, affected_routines };
    }),
    setRoutineEnabled: (id, enabled) => native ? invoke('set_routine_enabled', { id, enabled }) : wrap(() => {
        const r = fallback.routines.find(x => x.id === id);
        if (!r)
            throw Error('Routine missing');
        r.enabled = enabled;
        return r;
    }),
    deleteRoutine: (id) => native ? invoke('delete_routine', { id }) : wrap(() => {
        fallback.routines = fallback.routines.filter(r => r.id !== id);
        fallback.routine_completions = fallback.routine_completions.filter(c => c.routine_id !== id);
        const gone = fallback.routine_items.filter(x => x.routine_id === id).map(x => x.id);
        fallback.routine_item_completions = fallback.routine_item_completions.filter(x => !gone.includes(x.item_id));
        fallback.routine_items = fallback.routine_items.filter(x => x.routine_id !== id);
    }),
    completeRoutine: (id, date) => native ? invoke('complete_routine', { id, date }) : wrap(() => {
        const exists = fallback.routine_completions.find(c => c.routine_id === id && c.occurrence_date === date);
        if (exists)
            return exists;
        const c = { id: nextId(fallback.routine_completions), routine_id: id, occurrence_date: date, completed_at: Math.floor(Date.now() / 1000) };
        fallback.routine_completions.unshift(c);
        const r = fallback.routines.find(r => r.id === id);
        if (r)
            r.completion_count++;
        return c;
    }),
    undoRoutine: (id, date) => native ? invoke('undo_routine', { id, date }) : wrap(() => {
        const had = fallback.routine_completions.some(c => c.routine_id === id && c.occurrence_date === date);
        fallback.routine_completions = fallback.routine_completions.filter(c => !(c.routine_id === id && c.occurrence_date === date));
        const r = fallback.routines.find(r => r.id === id);
        if (r && had)
            r.completion_count = Math.max(0, r.completion_count - 1);
    }),
    saveSetting: (key, value) => native ? invoke('save_setting', { key, value }) : wrap(() => { fallback.settings[key] = value; }),
    snooze: (id, minutes) => native ? invoke('snooze_task', { id, minutes }) : wrap(() => { const t = fallback.tasks.find(t => t.id === id); if (t)
        t.snooze_until = Math.floor(Date.now() / 1000) + minutes * 60; }),
    microphoneSources: () => native ? invoke('microphone_sources') : Promise.resolve([]),
    dailyStats: () => native ? invoke('daily_stats') : Promise.resolve([]),
    companion: () => native ? invoke('toggle_companion') : Promise.resolve(false),
    finishNativeVoice: (session) => native ? invoke('finish_native_voice', { session }) : Promise.resolve(),
    startResize: async (direction) => {
        if (!Object.prototype.hasOwnProperty.call(resizeDirections, direction))
            throw Error('Invalid resize edge');
        if (!native)
            return;
        const api = window.__TAURI__?.window;
        if (!api)
            throw Error('Native window API unavailable');
        if (!await invoke('prepare_resize'))
            return;
        await api.getCurrentWindow().startResizeDragging(resizeDirections[direction]);
    },
    resizeWindow: (width, height) => native ? invoke('resize_window', { width, height }) : Promise.resolve(),
    windowAction: (action) => native ? invoke('window_action', { action }) : Promise.resolve((() => {
        if (action === 'expand')
            previewFullscreen = true;
        else if (action === 'fullscreen')
            previewFullscreen = !previewFullscreen;
        else if (action === 'compact')
            previewFullscreen = false;
        return previewFullscreen;
    })()),
    importIranPage: (html) => native ? invoke('import_iran_page', { html }) : Promise.reject(Error('Import requires Rooz desktop')),
    iranBriefing: (force = false) => native ? invoke('iran_daily_briefing', { force }) : Promise.reject(Error('Live Time.ir retrieval requires Rooz desktop')),
    aiStatus: () => native ? invoke('ai_status') : Promise.resolve({ has_keys: { openrouter: false, groq: false, nvidia: false }, has_whisper: false, has_vosk: false, local_stt_ready: false, stt_model_path: null, local_tts_ready: false, local_tts_en_ready: false, local_tts_fa_ready: false, tts_model_path: '' }),
    aiSetKey: (provider, key) => native ? invoke('ai_set_key', { provider, key }) : Promise.reject(Error('API keys can only be stored in the installed desktop app')),
    aiModels: (provider) => native ? invoke('ai_models', { provider }) : Promise.reject(Error('Connect in installed desktop app')),
    aiChat: (message, voice = false) => native ? invoke('ai_chat', { message, voice }) : Promise.reject(Error('AI requests require the desktop backend and a provider API key')),
    aiHistory: () => native ? invoke('ai_history') : Promise.resolve([]),
    aiSearch: (query) => native ? invoke('ai_search', { query }) : Promise.resolve([]),
    warmLocalVoice: () => native ? invoke('warm_local_voice') : Promise.resolve(),
    captureLocalSpeech: () => native ? invoke('capture_local_speech') : Promise.reject(Error('Offline voice capture requires the installed Rooz AppImage')),
    beginVoiceSession: () => native ? invoke('begin_voice_session') : Promise.reject(Error('Voice requires desktop')),
    captureLocalSpeechDetailed: (session, phase = 'dictation') => native ? invoke('capture_local_speech_detailed', { session: session ?? null, phase }) : Promise.reject(Error('Offline voice capture requires the installed Rooz AppImage')),
    speakLocal: (text, language) => native ? invoke('speak_local', { text, language }) : Promise.resolve(),
    stopLocalSpeech: () => native ? invoke('stop_local_speech') : Promise.resolve(),
    cancelNativeVoice: (session) => native ? invoke('cancel_native_voice', { session: session ?? null }) : Promise.resolve(),
    takeVoicePending: () => native ? invoke('take_voice_pending') : Promise.resolve(false),
    openExternal: (url) => native ? invoke('open_external', { url }) : Promise.resolve((window.open(url, '_blank', 'noopener,noreferrer'), undefined)),
    saveExport: (filename, content) => native ? invoke('save_export', { filename, content }) : Promise.reject(Error('Native export unavailable')),
    importBackup: (snapshot, skipDuplicateTasks = false) => native ? invoke('import_backup', { snapshot, skipDuplicateTasks }) : Promise.reject(Error('Import requires Rooz desktop')),
    backupDatabase: () => native ? invoke('backup_database') : Promise.reject(Error('Complete SQLite backup requires Rooz desktop')),
};
function newTask(date = offset(0)) { return { id: 0, title: '', details: '', due_date: date, due_time: '', category: 'Personal', done: false, priority: 0, recurrence: 'none', remind_before: 0, position: 0, alerted_for: '', snooze_until: 0 }; }
function newNote() { return { id: 0, title: '', body: '', body_format: 'html', category: 'Personal', updated_at: 0 }; }


__mods.backend = {native,backend,newTask,newNote,iso,offset};
})();
(() => {

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const provinces = [{ "id": 1, "title": "آذربایجان شرقی", "cities": [{ "id": 87, "title": "تبریز" }], "complete": false }, { "id": 2, "title": "آذربایجان غربی", "cities": [{ "id": 22, "title": "ارومیه" }], "complete": false }, { "id": 3, "title": "اردبیل", "cities": [{ "id": 17, "title": "اردبیل" }], "complete": false }, { "id": 4, "title": "اصفهان", "cities": [{ "id": 31, "title": "اصفهان" }], "complete": false }, { "id": 33, "title": "البرز", "cities": [{ "id": 392, "title": "کرج" }], "complete": false }, { "id": 5, "title": "ایلام", "cities": [{ "id": 43, "title": "ایلام" }], "complete": false }, { "id": 6, "title": "بوشهر", "cities": [{ "id": 73, "title": "بوشهر" }], "complete": false }, { "id": 8, "title": "تهران", "cities": [{ "id": 95, "title": "تهران بزرگ" }], "complete": false }, { "id": 9, "title": "چهارمحال و بختیاری", "cities": [{ "id": 200, "title": "شهرکرد" }], "complete": false }, { "id": 31, "title": "خراسان جنوبی", "cities": [{ "id": 77, "title": "بیرجند" }], "complete": false }, { "id": 10, "title": "خراسان رضوی", "cities": [{ "id": 284, "title": "مشهد" }], "complete": false }, { "id": 32, "title": "خراسان شمالی", "cities": [{ "id": 51, "title": "بجنورد" }], "complete": false }, { "id": 11, "title": "خوزستان", "cities": [{ "id": 39, "title": "اهواز" }], "complete": false }, { "id": 12, "title": "زنجان", "cities": [{ "id": 166, "title": "زنجان" }], "complete": false }, { "id": 13, "title": "سمنان", "cities": [{ "id": 183, "title": "سمنان" }], "complete": false }, { "id": 14, "title": "سیستان و بلوچستان", "cities": [{ "id": 162, "title": "زاهدان" }], "complete": false }, { "id": 15, "title": "فارس", "cities": [{ "id": 204, "title": "شیراز" }], "complete": false }, { "id": 16, "title": "قزوین", "cities": [{ "id": 231, "title": "قزوین" }], "complete": false }, { "id": 17, "title": "قم", "cities": [{ "id": 4716, "title": "جعفریه" }, { "id": 1783, "title": "دستجرد" }, { "id": 349, "title": "سلفچگان" }, { "id": 234, "title": "قم" }, { "id": 7690, "title": "قنوات" }, { "id": 4435, "title": "کهک" }], "complete": true }, { "id": 18, "title": "کردستان", "cities": [{ "id": 187, "title": "سنندج" }], "complete": false }, { "id": 19, "title": "کرمان", "cities": [{ "id": 243, "title": "کرمان" }], "complete": false }, { "id": 20, "title": "کرمانشاه", "cities": [{ "id": 244, "title": "کرمانشاه" }], "complete": false }, { "id": 21, "title": "کهگیلویه و بویراحمد", "cities": [{ "id": 325, "title": "یاسوج" }], "complete": false }, { "id": 22, "title": "گلستان", "cities": [{ "id": 256, "title": "گرگان" }], "complete": false }, { "id": 23, "title": "گیلان", "cities": [{ "id": 152, "title": "رشت" }], "complete": false }, { "id": 24, "title": "لرستان", "cities": [{ "id": 117, "title": "خرم آباد" }], "complete": false }, { "id": 25, "title": "مازندران", "cities": [{ "id": 167, "title": "ساری" }], "complete": false }, { "id": 26, "title": "مرکزی", "cities": [{ "id": 16, "title": "اراک" }], "complete": false }, { "id": 27, "title": "هرمزگان", "cities": [{ "id": 63, "title": "بندر عباس" }], "complete": false }, { "id": 28, "title": "همدان", "cities": [{ "id": 316, "title": "همدان" }], "complete": false }, { "id": 29, "title": "یزد", "cities": [{ "id": 320, "title": "یزد" }], "complete": false }];
function cityName(id) { return provinces.flatMap(p => p.cities).find(c => String(c.id) === id)?.title || '—'; }
function cityPicker(id, fa) { const p = provinces.find(p => p.cities.some(c => String(c.id) === id)) || provinces.find(p => p.id === 17); return `<div class="city-picker"><label>${fa ? 'استان' : 'Province'}<select data-city-province>${provinces.map(x => `<option value="${x.id}" ${x.id === p.id ? 'selected' : ''}>${esc(x.title)}</option>`).join('')}</select></label><label>${fa ? 'جست‌وجوی شهر' : 'Search city'}<input data-city-search placeholder="${fa ? 'نام شهر' : 'City name'}"/></label><label>${fa ? 'شهر' : 'City'}<select data-city-select>${cityOptions(p.id, id, '')}</select></label><button type="button" data-action="apply-iran-city">${fa ? 'انتخاب و دریافت' : 'Apply and fetch'}</button><small>${fa ? 'فهرست ذخیره‌شده: مراکز استان‌ها و شهرهای قم؛ فهرست سایر شهرها هنوز کامل نیست.' : 'Saved catalog: provincial capitals and Qom cities; other city lists are not yet complete.'}</small></div>`; }
function cityOptions(pid, id, query) { const norm = (x) => x.replace(/ي/g, 'ی').replace(/ك/g, 'ک').trim().toLowerCase(); return (provinces.find(p => p.id === pid)?.cities || []).filter(c => norm(c.title).includes(norm(query))).map(c => `<option value="${c.id}" ${String(c.id) === id ? 'selected' : ''}>${esc(c.title)}</option>`).join(''); }

__mods.cities = {provinces,cityName,cityPicker,cityOptions};
})();
(() => {
const {newTask, offset} = __mods.backend;
/** Local deterministic input. Dates are calendar-local, never sent to AI. */

const digits = (s) => s.replace(/[۰-۹٠-٩]/g, c => String(c.charCodeAt(0) - (c >= '۰' ? 0x6f0 : 0x660)));
const hours = { 'یک': '1', 'دو': '2', 'سه': '3', 'چهار': '4', 'پنج': '5', 'شش': '6', 'هفت': '7', 'هشت': '8', 'نه': '9', 'ده': '10', 'یازده': '11', 'دوازده': '12' };
function quickCommand(raw, defaultDate, lang) {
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

__mods.quick_command = {quickCommand};
})();
(() => {
const {newTask} = __mods.backend;
/** Loss-aware iCalendar subset. Unsupported rules are rejected, never silently flattened. */

const unescapeText = (s) => s.replace(/\\([nN,;\\])/g, (_, c) => c.toLowerCase() === 'n' ? '\n' : c);
function foldIcs(line) { let out = '', bytes = 0; const encoder = new TextEncoder(); for (const c of line) {
    const n = encoder.encode(c).length;
    if (bytes + n > 75) {
        out += '\r\n ';
        bytes = 1;
    }
    out += c;
    bytes += n;
} return out; }
function parseIcs(text) {
    const lines = text.replace(/^\uFEFF/, '').replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
    const tasks = [];
    const issues = [];
    let fields = null;
    let nested = 0;
    let event = 0;
    if (!lines.some(l => l === 'BEGIN:VCALENDAR'))
        throw Error('Not an ICS calendar');
    const finish = (map) => {
        event++;
        const get = (k) => map.get(k)?.value || '';
        const title = unescapeText(get('SUMMARY'));
        const fail = (reason) => issues.push(`Event ${event}: ${reason}`);
        if (!title) {
            fail('Missing SUMMARY');
            return;
        }
        if (['RECURRENCE-ID', 'EXDATE', 'RDATE', 'EXRULE', 'DURATION', 'DTEND'].some(k => map.has(k))) {
            fail('Duration or recurrence exceptions not represented in Rooz task schema');
            return;
        }
        const rule = get('RRULE');
        if (rule && !/^FREQ=(DAILY|WEEKLY)$/.test(rule)) {
            fail('Unsupported RRULE');
            return;
        }
        const start = map.get('DTSTART');
        if (!start) {
            fail('Missing DTSTART');
            return;
        }
        const m = start.value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/);
        if (!m) {
            fail('Invalid DTSTART');
            return;
        }
        if (/TZID=/i.test(start.params)) {
            fail('TZID events require an explicit timezone migration');
            return;
        }
        if (m[6] && m[6] !== '00') {
            fail('Sub-minute precision unsupported');
            return;
        }
        const date = `${m[1]}-${m[2]}-${m[3]}`;
        const check = new Date(date + 'T00:00:00Z');
        if (!Number.isFinite(+check) || check.toISOString().slice(0, 10) !== date || Number(m[4] || 0) > 23 || Number(m[5] || 0) > 59) {
            fail('Invalid date/time');
            return;
        }
        const task = newTask(date);
        task.title = title;
        task.details = unescapeText(get('DESCRIPTION'));
        task.recurrence = rule === 'FREQ=DAILY' ? 'daily' : rule === 'FREQ=WEEKLY' ? 'weekly' : 'none';
        if (m[4]) {
            task.due_time = `${m[4]}:${m[5]}`;
            if (m[7]) {
                const local = new Date(`${date}T${task.due_time}:00Z`);
                const z = (n) => String(n).padStart(2, '0');
                task.due_date = `${local.getFullYear()}-${z(local.getMonth() + 1)}-${z(local.getDate())}`;
                task.due_time = `${z(local.getHours())}:${z(local.getMinutes())}`;
            }
        }
        if (!m[4] && start.params && !/VALUE=DATE/i.test(start.params)) {
            fail('Unsupported DTSTART parameters');
            return;
        }
        // Existing backup importer remaps source IDs; assign unique temporary IDs.
        task.id = event;
        tasks.push(task);
    };
    for (const line of lines) {
        if (line === 'BEGIN:VEVENT') {
            if (fields)
                throw Error('Nested VEVENT');
            fields = new Map();
            nested = 0;
            continue;
        }
        if (!fields)
            continue;
        if (line === 'END:VEVENT') {
            if (nested)
                throw Error('Malformed VEVENT');
            finish(fields);
            fields = null;
            continue;
        }
        if (line.startsWith('BEGIN:')) {
            nested++;
            if (nested === 1)
                fields.set('DURATION', { params: '', value: 'unsupported nested component' });
            continue;
        }
        if (line.startsWith('END:')) {
            nested--;
            continue;
        }
        if (nested)
            continue;
        const i = line.indexOf(':');
        if (i < 0)
            continue;
        const [key, ...params] = line.slice(0, i).split(';');
        const name = key.toUpperCase();
        if (fields.has(name) && ['EXDATE', 'RDATE', 'RRULE', 'DTSTART', 'RECURRENCE-ID'].includes(name))
            fields.set('EXRULE', { params: '', value: 'duplicate rule' });
        fields.set(name, { params: params.join(';'), value: line.slice(i + 1) });
    }
    if (fields)
        throw Error('Unclosed VEVENT');
    return { tasks, issues };
}

__mods.ics = {foldIcs,parseIcs};
})();
(() => {
const {occursOn, scheduledRoots} = __mods.routines;

function minutes(time) {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}
function clock(value) { return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`; }
function estimatedMinutes(task) {
    const explicit = /(?:^|\s)(?:@|\[)(15|20|25|30|40|45|50|60|75|90|120)m(?:\]|\b)/i.exec(task.details);
    return explicit ? Number(explicit[1]) : task.priority >= 2 ? 50 : task.priority === 1 ? 40 : 25;
}
/**
 * A deliberately conservative deterministic scheduler. Existing times and
 * dated routines are treated as immutable commitments. It never modifies
 * recurring tasks, already completed work, or future dates. The backend
 * validates every edit again before applying the proposed moves atomically.
 */
function proposeDay(snapshot, date, options = {}) {
    const begin = minutes(options.start || '09:00') ?? 540;
    const finish = minutes(options.end || '20:00') ?? 1200;
    if (finish - begin < 60)
        throw Error('Planning window must be at least one hour');
    const start = Math.min(finish, Math.max(begin, options.nowMinutes ?? begin));
    const limit = Math.max(1, Math.min(24, options.limit ?? 10));
    const occupied = [];
    for (const task of snapshot.tasks) {
        if (task.due_date !== date || task.done)
            continue;
        const time = minutes(task.due_time);
        if (time !== null)
            occupied.push({ start: time, end: time + Math.min(120, estimatedMinutes(task)) });
    }
    if (!options.useRoutineEstimates)
        for (const routine of scheduledRoots(snapshot, date)) {
            if (!routine.enabled || routine.schedule_kind === 'anytime' || !occursOn(routine, date))
                continue;
            const time = minutes(routine.due_time);
            if (time !== null)
                occupied.push({ start: time, end: time + 30 });
        }
    occupied.push(...(options.extraBusy || []));
    occupied.sort((a, b) => a.start - b.start);
    const overlap = (a, b) => occupied.find(slot => a < slot.end && b > slot.start);
    const candidates = snapshot.tasks.filter(task => !task.done && task.recurrence === 'none' && !task.due_time && task.due_date <= date)
        .sort((a, b) => b.priority - a.priority || a.due_date.localeCompare(b.due_date) || a.position - b.position || a.id - b.id);
    const blocks = [], overflow = [];
    let cursor = start, used = 0;
    for (const task of candidates) {
        if (blocks.length >= limit) {
            overflow.push(task);
            continue;
        }
        const length = estimatedMinutes(task);
        if (options.capacity !== undefined && used + length > options.capacity) {
            overflow.push(task);
            continue;
        }
        let slot = cursor;
        while (slot + length <= finish) {
            const conflict = overlap(slot, slot + length);
            if (!conflict)
                break;
            slot = Math.max(slot + 1, conflict.end + (options.useRoutineEstimates ? 0 : 5));
        }
        if (slot + length > finish) {
            overflow.push(task);
            continue;
        }
        blocks.push({ taskId: task.id, title: task.title, at: clock(slot), minutes: length, priority: task.priority, wasOverdue: task.due_date < date });
        occupied.push({ start: slot, end: slot + length });
        occupied.sort((a, b) => a.start - b.start);
        cursor = slot + length + (options.bufferMinutes ?? 10);
        used += length;
    }
    const occupiedWithin = occupied.filter(item => item.start < finish && item.end > begin);
    let merged = 0, last = begin;
    for (const item of occupiedWithin) {
        const left = Math.max(begin, item.start), right = Math.min(finish, item.end);
        if (right > Math.max(left, last)) {
            merged += right - Math.max(left, last);
            last = right;
        }
    }
    return { date, start: clock(begin), end: clock(finish), blocks, overflow, busyCount: snapshot.tasks.filter(t => t.due_date === date && !t.done && minutes(t.due_time) !== null).length +
            scheduledRoots(snapshot, date).filter(r => minutes(r.due_time) !== null).length,
        freeMinutes: Math.max(0, finish - begin - merged), plannedMinutes: blocks.reduce((sum, b) => sum + b.minutes, 0), considered: candidates.length };
}
/** A single O(N) pass builds task-date counts for all calendar cells. */
function taskDateCounts(tasks) {
    const counts = new Map();
    for (const task of tasks)
        counts.set(task.due_date, (counts.get(task.due_date) || 0) + 1);
    return counts;
}

__mods.autoplan = {minutes,clock,estimatedMinutes,proposeDay,taskDateCounts};
})();
(() => {

const dayKey = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
function focusInsight(sessions, now = new Date()) {
    const totals = new Map();
    let all = 0;
    for (const session of sessions) {
        if (session.duration_seconds < 60 || session.completed_at * 1000 > now.getTime() + 60_000)
            continue;
        const day = dayKey(new Date(session.completed_at * 1000));
        const value = session.duration_seconds / 60;
        totals.set(day, (totals.get(day) || 0) + value);
        all += value;
    }
    const week = Array.from({ length: 7 }, (_, i) => { const d = new Date(now); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() - 6 + i); const date = dayKey(d); return { date, minutes: Math.round(totals.get(date) || 0) }; });
    let d = new Date(now);
    d.setHours(12, 0, 0, 0);
    // An unfinished current day does not reset yesterday's streak.
    if (!(totals.get(dayKey(d)) || 0))
        d.setDate(d.getDate() - 1);
    let streak = 0;
    while ((totals.get(dayKey(d)) || 0) > 0 && streak < 10000) {
        streak++;
        d.setDate(d.getDate() - 1);
    }
    return { todayMinutes: Math.round(totals.get(dayKey(now)) || 0), weekMinutes: Math.round(week.reduce((s, w) => s + w.minutes, 0)), allMinutes: Math.round(all), streak, week };
}

__mods.focus_ledger = {focusInsight};
})();
(() => {
const {occursOn, shiftDay} = __mods.routines;

function routineInsights(r, history, day) {
    const completed = new Set(history.filter(c => c.routine_id === r.id).map(c => c.occurrence_date));
    const days = Array.from({ length: 28 }, (_, i) => {
        const date = shiftDay(day, i - 27);
        return { date, due: r.schedule_kind !== 'anytime' && occursOn(r, date), done: completed.has(date) };
    });
    let scheduled30 = 0, completed30 = 0, checkins30 = 0;
    for (let i = 0; i < 30; i++) {
        const date = shiftDay(day, -i);
        const done = completed.has(date), due = r.schedule_kind !== 'anytime' && occursOn(r, date);
        if (done)
            checkins30++;
        if (due) {
            scheduled30++;
            if (done)
                completed30++;
        }
    }
    let streak = 0;
    if (r.schedule_kind !== 'anytime') {
        let started = false;
        for (let i = 0; i < 366; i++) {
            const date = shiftDay(day, -i);
            if (date < r.start_date)
                break;
            if (!occursOn(r, date))
                continue;
            if (!started && date === day && !completed.has(date))
                continue; // today is not over yet
            started = true;
            if (!completed.has(date))
                break;
            streak++;
        }
    }
    return { streak, completed30, scheduled30, percent30: scheduled30 ? Math.round(completed30 / scheduled30 * 100) : null, checkins30, days };
}

__mods.insights = {routineInsights};
})();
(() => {

const tehran = 'Asia/Tehran';
const prayerLabels = [['azan_morning', 'Fajr', 'اذان صبح'], ['sunrise', 'Sunrise', 'طلوع خورشید'], ['azan_noon', 'Dhuhr', 'اذان ظهر'], ['sunset', 'Sunset', 'غروب خورشید'], ['azan_night', 'Maghrib', 'اذان مغرب'], ['mid_night', 'Religious midnight', 'نیمه‌شب شرعی']];
const formatters = new Map();
function parts(date, calendar = 'gregory', tz = tehran) { const key = calendar + tz; let formatter = formatters.get(key); if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-CA-u-nu-latn', { calendar, timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
    formatters.set(key, formatter);
} const values = formatter.formatToParts(date); return Object.fromEntries(values.map(p => [p.type, p.value])); }
function localIranDates(now = new Date()) { const date = parts(now), solar = parts(now, 'persian'); return { gregorian: `${date.year}-${date.month}-${date.day}`, solar: `${solar.year}/${solar.month}/${solar.day}` }; }
/** Resolve a Tehran wall time without assuming the machine is in Iran. */
function iranInstant(date, time) {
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
function verifiedPrayers(data, now = new Date()) { if (data?.date !== localIranDates(now).gregorian || (data.city_id === undefined && data.city !== 'قم') || !data.prayers)
    return []; return prayerLabels.flatMap(([key, en, fa]) => { const time = data.prayers[key], at = iranInstant(data.date, time); return at ? [{ key, en, fa, time, at }] : []; }).sort((a, b) => a.at.getTime() - b.at.getTime()); }
function dailyTools(data, now = new Date()) {
    const prayers = verifiedPrayers(data, now), next = prayers.find(p => p.at.getTime() > now.getTime());
    const sunrise = prayers.find(p => p.key === 'sunrise'), sunset = prayers.find(p => p.key === 'sunset');
    return { next, minutes: next ? Math.ceil((next.at.getTime() - now.getTime()) / 60000) : null, daylight: sunrise && sunset && sunset.at > sunrise.at ? Math.round((sunset.at.getTime() - sunrise.at.getTime()) / 60000) : null };
}
function durationLabel(minutes, lang) { return lang === 'fa' ? `${Math.floor(minutes / 60)} ساعت و ${minutes % 60} دقیقه` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`; }
function reminderDraft(data, key, now = new Date()) { const p = verifiedPrayers(data, now).find(p => p.key === key); if (!p || p.at <= now)
    return null; const at = p.at; const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`; const time = `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`; return { ...p, day, localTime: time }; }
function briefingDigest(data, lang, now = new Date()) {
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
function focusBeforeEvent(data, now = new Date()) { const d = dailyTools(data, now); if (!d.next)
    return null; const free = Math.floor((d.next.at.getTime() - now.getTime()) / 60000) - 5; return [60, 45, 25, 15].find(n => n <= free) ?? null; }
/** Draft only future Fajr/Dhuhr/Maghrib reminders. Stable source signature avoids duplicate imports. */
function prayerReminderBatch(data, tasks, lang, now = new Date()) {
    return ['azan_morning', 'azan_noon', 'azan_night'].flatMap(key => { const p = reminderDraft(data, key, now); if (!p || !data)
        return []; const details = `Time.ir · ${data.city_id ?? 234} · ${p.time} Asia/Tehran · ${data.date}`; if (tasks.some(t => t.details === details && t.due_date === p.day && t.due_time === p.localTime))
        return []; return [{ title: (lang === 'fa' ? p.fa + ' · ' + data.city : p.en + ' · ' + data.city), due_date: p.day, due_time: p.localTime, details, category: 'Personal', remind_before: 5 }]; });
}

__mods.day_tools = {prayerLabels,localIranDates,iranInstant,verifiedPrayers,dailyTools,durationLabel,reminderDraft,briefingDigest,focusBeforeEvent,prayerReminderBatch};
})();
(() => {
const {scheduledRoots} = __mods.routines;
const {minutes, estimatedMinutes, clock} = __mods.autoplan;
const {verifiedPrayers} = __mods.day_tools;



const bounded = (raw, def, min, max) => { const n = Number(raw); return raw === undefined || raw === null || raw === '' || !Number.isFinite(n) ? def : Math.min(max, Math.max(min, Math.round(n))); };
function routineWork(snapshot, date, stepMinutes) {
    const roots = scheduledRoots(snapshot, date), byParent = new Map();
    const enabled = new Set(snapshot.routines.filter(r => r.enabled).map(r => r.id));
    const done = new Set(snapshot.routine_item_completions.filter(r => r.occurrence_date === date).map(r => r.item_id));
    const completed = new Set(snapshot.routine_completions.filter(r => r.occurrence_date === date).map(r => r.routine_id));
    const visited = new Set();
    const bit = 1 << ((new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7);
    for (const i of snapshot.routine_items) {
        const list = byParent.get(i.routine_id) || [];
        list.push(i);
        byParent.set(i.routine_id, list);
    }
    return roots.filter(r => !completed.has(r.id)).map(r => {
        let count = 0, total = 0;
        const stack = [r.id];
        while (stack.length) {
            const id = stack.pop();
            if (visited.has(id) || completed.has(id))
                continue;
            visited.add(id);
            const items = (byParent.get(id) || []).filter(x => x.weekdays_mask & bit);
            if (!items.length) {
                if (!(byParent.get(id) || []).length)
                    total += stepMinutes;
                continue;
            }
            for (const item of items) {
                if (item.linked_routine_id) {
                    if (enabled.has(item.linked_routine_id))
                        stack.push(item.linked_routine_id);
                    continue;
                }
                if (done.has(item.id))
                    continue;
                count++;
                const tag = /(?:^|\s)@([1-9]\d{0,2})m\b/i.exec(item.details);
                total += tag ? bounded(tag[1], stepMinutes, 1, 240) : stepMinutes;
            }
        }
        return { routine: r, count, minutes: total };
    });
}
function dayLab(snapshot, date, mode = 'normal', briefing = null, now = new Date()) {
    const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const begin = minutes(snapshot.settings.autoplan_start || '09:00') ?? 540, finish = minutes(snapshot.settings.autoplan_end || '20:00') ?? 1200;
    const start = Math.min(finish, Math.max(begin, date === localDate ? now.getHours() * 60 + now.getMinutes() : begin));
    const buffer = bounded(snapshot.settings.day_lab_buffer, 10, 0, 60), step = bounded(snapshot.settings.day_lab_step_minutes, 20, 5, 120);
    const budget = bounded(snapshot.settings.day_lab_budget, 240, 30, 720), adjusted = Math.round(budget * (mode === 'light' ? .5 : mode === 'deep' ? 1.25 : 1));
    const tasks = snapshot.tasks.filter(t => !t.done && t.due_date === date), routines = routineWork(snapshot, date, step);
    const slots = [], floating = [];
    let taskMinutes = 0, routineMinutes = 0;
    for (const t of tasks) {
        const d = estimatedMinutes(t);
        taskMinutes += d;
        const at = minutes(t.due_time);
        if (at === null)
            floating.push(t);
        else
            slots.push({ start: at, end: Math.min(1440, at + d), title: t.title, kind: 'task' });
    }
    for (const r of routines) {
        routineMinutes += r.minutes;
        const at = minutes(r.routine.due_time);
        if (at !== null && r.minutes > 0)
            slots.push({ start: at, end: Math.min(1440, at + r.minutes), title: r.routine.title, kind: 'routine' });
    }
    if (snapshot.settings.day_lab_prayer !== 'false')
        for (const p of verifiedPrayers(briefing, now)) {
            if (!['azan_morning', 'azan_noon', 'azan_night'].includes(p.key))
                continue;
            const at = p.at, local = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
            if (local !== date)
                continue;
            const m = at.getHours() * 60 + at.getMinutes();
            slots.push({ start: m, end: Math.min(1440, m + bounded(snapshot.settings.day_lab_prayer_minutes, 15, 5, 60)), title: p.fa, kind: 'prayer' });
        }
    slots.sort((a, b) => a.start - b.start || a.end - b.end);
    const clashes = [];
    let active;
    for (const slot of slots) {
        if (active && slot.start < active.end)
            clashes.push({ a: active.title, b: slot.title, minutes: Math.min(active.end, slot.end) - slot.start });
        if (!active || slot.end > active.end)
            active = slot;
    }
    const gaps = [];
    let cursor = start;
    for (const slot of slots) {
        const a = Math.max(start, slot.start - buffer), b = Math.min(finish, slot.end + buffer);
        if (b <= cursor || a >= finish)
            continue;
        if (a > cursor)
            gaps.push({ start: cursor, end: a });
        cursor = Math.max(cursor, b);
    }
    if (cursor < finish)
        gaps.push({ start: cursor, end: finish });
    const free = gaps.reduce((n, g) => n + g.end - g.start, 0), total = taskMinutes + routineMinutes;
    const sorted = [...floating].sort((a, b) => b.priority - a.priority || a.position - b.position || a.id - b.id);
    const nowGap = gaps.find(g => g.start === start);
    // A focus recommendation must fit an immediate free block and the chosen capacity.
    const focus = nowGap && date === localDate && now.getHours() * 60 + now.getMinutes() >= begin && start < finish ? sorted.find(t => Math.min(estimatedMinutes(t), 60) <= Math.min(nowGap.end - start, adjusted)) : undefined;
    return { date, mode, budget: adjusted, taskMinutes, routineMinutes, total, excess: Math.max(0, total - adjusted), free, slots, clashes, gaps, focus, focusMinutes: focus ? Math.min(estimatedMinutes(focus), 60) : 0, start, finish, clock };
}

__mods.day_lab = {bounded,routineWork,dayLab};
})();
(() => {

function normalizeTaskSearch(value) { return value.normalize('NFKC').toLowerCase().replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[\u064B-\u065F\u0670\u200C\u200D]/g, '').replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 1776)).replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 1632)).trim(); }
function selectTasks(tasks, query = '', status = 'all', sort = 'manual', category = 'All') {
    const terms = normalizeTaskSearch(query).split(/\s+/).filter(Boolean);
    return tasks.filter(t => (category === 'All' || t.category === category) && (status === 'all' || t.done === (status === 'done')) && (!terms.length || terms.every(term => normalizeTaskSearch(`${t.title} ${t.details} ${t.category} ${t.due_time}`).includes(term)))).sort((a, b) => Number(a.done) - Number(b.done) || (sort === 'priority' ? b.priority - a.priority : sort === 'time' ? (a.due_time || '99:99').localeCompare(b.due_time || '99:99') : 0) || a.position - b.position || a.id - b.id);
}
function taskDragAllowed(query = '', status = 'all', sort = 'manual', category = 'All') { return !query.trim() && status === 'all' && sort === 'manual' && category === 'All'; }

__mods.task_filters = {normalizeTaskSearch,selectTasks,taskDragAllowed};
})();
(() => {
const {selectTasks, taskDragAllowed} = __mods.task_filters;
const {cityPicker, cityName} = __mods.cities;
const {dayLab} = __mods.day_lab;
const briefingView=(...args)=>__mods.briefing.briefingView(...args);
const occasionDayView=(...args)=>__mods.briefing.occasionDayView(...args);
const occasionRadar=(...args)=>__mods.briefing.occasionRadar(...args);
const {nextOccurrence, scheduleLabel, occursOn, getRule, shiftDay, scheduledRoots} = __mods.routines;
const {solarParts, persianName, currentMonthStart, toISO, isoToSolar} = __mods.solar;
const {iso, offset} = __mods.backend;
const {routineInsights} = __mods.insights;
const {taskDateCounts} = __mods.autoplan;
const {focusInsight} = __mods.focus_ledger;










const paths = {
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/>',
    moon: '<path d="M20.8 13.2A9 9 0 0 1 10.8 3.2 9 9 0 1 0 20.8 13.2Z"/>',
    calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    checkCircle: '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    notes: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M9 8h6m-6 4h6m-6 4h4"/>',
    focus: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4"/><path d="M12 3v2m0 14v2M3 12h2m14 0h2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    expand: '<path d="M8 3H5a2 2 0 0 0-2 2v3m13-5h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3m13-5v3a2 2 0 0 1-2 2h-3"/>',
    shrink: '<path d="M3 9h5V4m13 5h-5V4M3 15h5v5m13-5h-5v5"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.9l.1.1-1.7 2-.2-.1a1.7 1.7 0 0 0-1.9.1 1.7 1.7 0 0 0-.9 1.5V21h-2.7v-.2a1.7 1.7 0 0 0-1-1.6 1.7 1.7 0 0 0-1.8.2l-.2.1-1.8-1.9.1-.2a1.7 1.7 0 0 0 .1-1.8 1.7 1.7 0 0 0-1.5-1H6v-2.7h.2a1.7 1.7 0 0 0 1.6-.9 1.7 1.7 0 0 0-.2-1.9l-.1-.2 1.8-1.8.2.1a1.7 1.7 0 0 0 1.8.2 1.7 1.7 0 0 0 1-1.6V4h2.7v.2a1.7 1.7 0 0 0 .9 1.5 1.7 1.7 0 0 0 1.9-.1l.2-.1 1.7 1.9-.1.2a1.7 1.7 0 0 0-.2 1.8 1.7 1.7 0 0 0 1.6.9h.2V13h-.2a1.7 1.7 0 0 0-1.6 1Z" transform="translate(-1 -1)"/>',
    chevronLeft: '<path d="m15 18-6-6 6-6"/>',
    chevronRight: '<path d="m9 18 6-6-6-6"/>',
    bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/>',
    routine: '<path d="M12 3a9 9 0 1 0 9 9"/><path d="M21 3v6h-6"/><path d="m21 9-4-4"/><path d="m9 12 2 2 4-4"/>',
    archive: '<rect x="3" y="5" width="18" height="4" rx="1"/><path d="M5 9v11h14V9m-10 5h6"/>',
    repeat: '<path d="m17 2 4 4-4 4M3 11V8a2 2 0 0 1 2-2h16M7 22l-4-4 4-4m14-1v3a2 2 0 0 1-2 2H3"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',
    sparkles: '<path d="m12 3 1.7 5.3L19 10l-5.3 1.7L12 17l-1.7-5.3L5 10l5.3-1.7L12 3ZM19 17l.7 1.4L21 19l-1.3.6L19 21l-.7-1.4L17 19l1.3-.6L19 17Z"/>',
    command: '<path d="M9 7V5a2 2 0 1 0-2 2h10a2 2 0 1 0-2-2v14a2 2 0 1 0 2-2H7a2 2 0 1 0 2 2V7Z"/>',
    arrow: '<path d="M5 12h14m-7-7 7 7-7 7"/>',
    arrowUp: '<path d="M7 17 17 7M8 7h9v9"/>',
    play: '<path d="m8 5 11 7-11 7V5Z"/>',
    pause: '<path d="M8 5v14m8-14v14"/>',
    reset: '<path d="M3 11a9 9 0 1 1 3 7m-3-7V4m0 7h7"/>',
    trash: '<path d="M3 6h18M8 6V4h8v2M5 6l1 15h12l1-15M10 10v7m4-7v7"/>',
    download: '<path d="M12 3v12m-4-4 4 4 4-4M4 18v3h16v-3"/>',
    link: '<path d="M10 13a5 5 0 0 0 7 .4l3-3a5 5 0 0 0-7-7l-1.7 1.7m2.7 5.9a5 5 0 0 0-7-.4l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    bold: '<path d="M7 4h6a4 4 0 0 1 0 8H7V4Zm0 8h7a4 4 0 0 1 0 8H7v-8Z"/>',
    italic: '<path d="M14 4h6M4 20h6M15 4 9 20"/>',
    underline: '<path d="M6 4v7a6 6 0 0 0 12 0V4M4 21h16"/>',
    list: '<path d="M9 6h12M9 12h12M9 18h12M3 6h.01M3 12h.01M3 18h.01"/>',
    heading: '<path d="M4 5v14m10-14v14M4 12h10m4-7h3m-3 14h3"/>',
    highlight: '<path d="m12 4 7 7-7 7-7-7 7-7ZM4 21h16"/>',
    external: '<path d="M14 3h7v7m0-7-10 10M19 14v6H4V5h6"/>',
    dots: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    grip: '<circle cx="9" cy="5" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="19" r="1"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18Z"/>',
    zap: '<path d="M13 2 4 13h7l-1 9 10-12h-7l0-8Z"/>',
    mic: '<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5m-4 0h8"/>',
    volume: '<path d="M3 9v6h4l5 4V5L7 9H3Zm13-1a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14"/>',
    flower: '<circle cx="12" cy="12" r="2"/><path d="M12 3c3 0 3 6 0 7-3-1-3-7 0-7Zm9 9c0 3-6 3-7 0 1-3 7-3 7 0Zm-9 9c-3 0-3-6 0-7 3 1 3 7 0 7Zm-9-9c0-3 6-3 7 0-1 3-7 3-7 0Z"/>',
    sidebar: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6m0-10h.01"/>',
    keyboard: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 12h.01M10 12h.01M14 12h.01M18 12h.01M7 16h10"/>',
    pin: '<path d="M16 3 21 8l-3 1-3 5 1 3-2 2-3-4-6 6m5-18 10 10"/>',
};
function icon(name, size = 19, cls = '') { return `<svg class="icon ${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[name] || paths.sparkles}</svg>`; }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function strip(s) { return s.replace(/<[^>]*>/g, ' ').replace(/[#*`_]/g, ' ').replace(/\s+/g, ' ').trim(); }
function categories(snapshot) { const set = new Set(['Personal', 'Work', 'Study', 'Ideas', ...(snapshot.settings.categories || '').split(',').map(x => x.trim()), ...snapshot.tasks.map(t => t.category), ...snapshot.notes.map(n => n.category), ...snapshot.routines.map(r => r.category)]); return [...set].filter(Boolean); }
const words = {
    today: ['Today', 'امروز'], tomorrow: ['Tomorrow', 'فردا'], calendar: ['Calendar', 'تقویم'], notes: ['Notes', 'یادداشت‌ها'], focus: ['Focus', 'تمرکز'], routines: ['Routines', 'روتین‌ها'],
    todayHead: ['Own your day.', 'روزت را بساز.'], tomorrowHead: ['A peek ahead.', 'نگاهی به فردا.'],
    todaySub: ['One thing at a time. You’ve got this.', 'قدم‌به‌قدم، با آرامش.'], tomorrowSub: ['Make tomorrow feel lighter.', 'فردا را سبک‌تر شروع کن.'],
    yourFlow: ['Your daily flow', 'جریان امروزت'], onTrack: ['A little progress goes a long way.', 'هر قدم کوچکی ارزشمند است.'],
    accomplished: ['Completed', 'انجام شده'], left: ['To go', 'باقی‌مانده'],
    tasks: ['Your priorities', 'کارهای مهم'], all: ['All', 'همه'], capture: ['Add a task…  try “Read @18:00”', 'کاری اضافه کن… مثال: مطالعه @18:00'],
    add: ['Add task', 'افزودن کار'], noTasks: ['A fresh page. Add your first task.', 'امروز خالی است. اولین کارت را اضافه کن.'],
    upcoming: ['Coming up', 'پیش رو'], clear: ['All clear', 'همه‌چیز مرتب است'],
    noteTitle: ['Thoughts, beautifully kept.', 'فکرها، به زیباترین شکل.'], noteSub: ['A home for the ideas you don’t want to lose.', 'خانه‌ای برای ایده‌هایی که نمی‌خواهی گم شوند.'],
    newNote: ['New note', 'یادداشت جدید'], search: ['Search your notes…', 'جست‌وجو در یادداشت‌ها…'],
    month: ['A wider view.', 'نمایی از روزهای پیش رو.'], monthSub: ['Make space for what matters.', 'برای چیزهای مهم جا باز کن.'],
    selectedDay: ['On this day', 'در این روز'], noEvents: ['Nothing planned yet.', 'هنوز برنامه‌ای نیست.'],
    focusHead: ['Find your flow.', 'روی جریان تمرکز کن.'], focusSub: ['One quiet interval at a time.', 'هر بار یک بازه آرام.'],
    start: ['Start focus', 'شروع تمرکز'], pause: ['Pause', 'مکث'], resume: ['Resume', 'ادامه'], reset: ['Reset', 'شروع دوباره'],
    settings: ['Preferences', 'تنظیمات'], language: ['Language / زبان', 'زبان / Language'], voice: ['Spoken reminders', 'یادآور صوتی'], motion: ['Soft motion & effects', 'حرکت‌ها و جلوه‌ها'],
    categories: ['Categories', 'دسته‌بندی‌ها'], categoriesHint: ['Comma separated', 'با ویرگول جدا کن'],
    close: ['Close', 'بستن'], save: ['Save changes', 'ذخیره تغییرات'], delete: ['Delete', 'حذف'],
    title: ['Title', 'عنوان'], details: ['Description', 'توضیحات'], date: ['Date', 'تاریخ'], time: ['Time', 'زمان'],
    priority: ['Priority', 'اولویت'], repeat: ['Repeat', 'تکرار'], remind: ['Remind me', 'یادآوری'], none: ['None', 'بدون'],
    low: ['Low', 'کم'], medium: ['Medium', 'متوسط'], high: ['High', 'زیاد'], daily: ['Daily', 'روزانه'], weekly: ['Weekly', 'هفتگی'],
    rightHere: ['Everything in its place.', 'همه‌چیز سر جای خودش.'],
    editorPlaceholder: ['Start writing something wonderful…', 'چیزی بنویس که ارزش ماندن دارد…'],
    linkPreview: ['Link preview', 'پیش‌نمایش لینک'],
    shortcuts: ['Ctrl+K search · Ctrl+1 Today', 'Ctrl+K جست‌وجو · Ctrl+1 امروز'],
    new: ['New', 'جدید'], done: ['Done', 'انجام شد'],
    openEditor: ['Open editor', 'باز کردن ویرایشگر'],
    routineHead: ['Make room for rhythm.', 'برای تکرارهای خوب جا باز کن.'], routineSub: ['Rituals, recurring errands and plans beyond your daily list.', 'عادت‌ها، کارهای دوره‌ای و برنامه‌ها؛ مستقل از فهرست روزانه.'],
    newRoutine: ['New routine', 'روتین جدید'], routineToday: ['Due today', 'نوبت امروز'], routineAnytime: ['Anytime', 'هر زمان'], routineScheduled: ['Upcoming', 'در راه'], routinePaused: ['Paused', 'متوقف'], routineAll: ['All routines', 'همه روتین‌ها'],
    checkIn: ['Mark complete', 'ثبت انجام'], checkedIn: ['Completed today', 'امروز انجام شد'], undo: ['Undo', 'بازگردانی'], history: ['History', 'سوابق'], paused: ['Paused', 'متوقف'], resumeRoutine: ['Resume', 'فعال‌سازی'], pauseRoutine: ['Pause', 'توقف موقت'],
    schedule: ['Schedule', 'زمان‌بندی'], everyday: ['Every day', 'هر روز'], weekdays: ['Selected weekdays', 'روزهای انتخابی'], interval: ['Every N days', 'هر چند روز'], monthly: ['Monthly', 'ماهانه'], whenever: ['Whenever needed', 'هر زمان لازم شد'],
    startDate: ['Starts on', 'شروع از'], monthDay: ['Day of month', 'روز ماه'], intervalDays: ['Repeat every (days)', 'تکرار هر چند روز'],
    routineEmpty: ['Make a ritual that works for you.', 'یک روتین متناسب با خودت بساز.'],
    routineSearch: ['Search routines…', 'جست‌وجوی روتین‌ها…'],
    routineHelp: ['Choose a repeat pattern, or use Anytime for errands without deadlines.', 'الگوی تکرار را انتخاب کن؛ برای کارهای بدون موعد، «هر زمان» را بزن.'],
    checkIns: ['Check-ins', 'دفعات انجام'], nextDue: ['Next', 'بعدی'], inactive: ['Not scheduled', 'بدون نوبت'],
};
function t(k, s) { return words[k]?.[s.language === 'fa' ? 1 : 0] || k; }
const today = () => iso(new Date());
const dayFormatters = new Map();
function dayLabel(d, language, opts = { weekday: 'long', month: 'long', day: 'numeric' }) {
    const date = new Date(d + 'T12:00:00'), key = language + JSON.stringify(opts);
    let formatter = dayFormatters.get(key);
    if (!formatter) {
        formatter = new Intl.DateTimeFormat(language === 'fa' ? 'fa-IR-u-ca-persian' : 'en-US', opts);
        dayFormatters.set(key, formatter);
    }
    return formatter.format(date);
}
function greeting(s) {
    const hour = new Date().getHours();
    return s.language === 'fa' ? (hour < 12 ? 'صبح بخیر' : hour < 18 ? 'عصر بخیر' : 'شب بخیر') : (hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening');
}
function categoryIcon(category) { return category.toLowerCase() === 'work' ? 'zap' : category.toLowerCase() === 'study' ? 'notes' : category.toLowerCase() === 'ideas' ? 'sparkles' : 'flower'; }
function taskCard(task, s, draggable = true) {
    const priority = task.priority >= 2 ? 'urgent' : task.priority === 1 ? 'medium' : '';
    return `<article class="task-row ${task.done ? 'is-done' : ''} ${priority}" data-task-id="${task.id}" ${draggable ? 'draggable="true"' : ''}>
    <button class="task-check ${task.done ? 'checked' : ''}" data-action="toggle-task" data-id="${task.id}" aria-label="${task.done ? 'Mark incomplete' : 'Complete task'}">${task.done ? icon('check', 15) : ''}</button>
    <button class="task-copy" data-action="edit-task" data-id="${task.id}" title="${esc(task.title)}">
      <span class="task-title">${esc(task.title)}</span>
      <span class="task-meta"><span class="meta-category"><span class="tiny-dot ${esc(task.category.toLowerCase())}"></span>${esc(task.category)}</span>${task.due_time ? `<span class="meta-time">${icon('clock', 12)}${esc(task.due_time)}</span>` : ''}${task.recurrence !== 'none' ? `<span title="${s.language === 'fa' ? 'تکرارشونده' : 'Recurring'}">${icon('repeat', 12)}</span>` : ''}</span>
    </button>
    ${!task.done ? `<button class="task-focus" type="button" data-action="focus-task" data-id="${task.id}" title="${s.language === 'fa' ? 'شروع تمرکز روی این کار' : 'Focus on this task'}" aria-label="${s.language === 'fa' ? 'تمرکز روی' : 'Focus on'} ${esc(task.title)}">${icon('focus', 15)}</button>` : ''}
    ${draggable ? `<span class="task-drag" title="${s.language === 'fa' ? 'برای تغییر ترتیب بکشید' : 'Drag to reorder'}">${icon('grip', 16)}</span>` : ''}
  </article>`;
}
function taskList(tasks, s, draggable = true) { return tasks.length ? tasks.map(t => taskCard(t, s, draggable)).join('') : `<div class="empty-state">${icon('sparkles', 25)}<p>${t('noTasks', s)}</p></div>`; }
function taskProgress(tasks) { const done = tasks.filter(t => t.done).length; return { done, total: tasks.length, percent: tasks.length ? Math.round(done / tasks.length * 100) : 0 }; }
function miniCalendar(snapshot, s, month = s.calendarMonth, small = false) {
    const fa = s.calendarSystem === 'jalali';
    const first = currentMonthStart(month, fa ? 'fa' : 'en');
    const keyStart = toISO(first);
    const activeSolar = fa ? solarParts(keyStart) : null;
    const dayOfWeek = first.getDay();
    const start = fa ? (dayOfWeek + 1) % 7 : (dayOfWeek + 6) % 7;
    const weekdays = fa ? ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'] : ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
    let cells = '';
    const day = new Date(first);
    const dateCounts = taskDateCounts(snapshot.tasks);
    const occasions = new Map();
    for (const e of occasionRadar(s.briefing || null)) {
        const row = occasions.get(e.date) || { holiday: false, count: 0 };
        row.count++;
        row.holiday ||= e.holiday;
        occasions.set(e.date, row);
    }
    day.setDate(day.getDate() - start);
    for (let i = 0; i < 42; i++) {
        const key = toISO(day), parts = fa ? solarParts(key) : null;
        const inMonth = fa ? parts.year === activeSolar.year && parts.month === activeSolar.month : day.getMonth() === first.getMonth();
        const count = (dateCounts.get(key) || 0) + scheduledRoots(snapshot, key).length;
        const occasion = occasions.get(key);
        const label = fa ? new Intl.NumberFormat('fa-IR').format(parts.day) : String(day.getDate());
        cells += `<button class="calendar-day ${inMonth ? '' : 'muted'} ${key === today() ? 'is-today' : ''} ${key === s.selectedDate ? 'selected' : ''} ${occasion ? 'has-occasion' : ''} ${occasion?.holiday ? 'official-holiday' : ''}" data-action="select-date" data-date="${key}" title="${count} ${s.language === 'fa' ? 'برنامه' : 'planned'}"><span>${label}</span>${count ? '<i class="event-dot"></i>' : ''}<i class="occasion-dot" ${occasion ? '' : 'hidden'}></i></button>`;
        day.setDate(day.getDate() + 1);
    }
    const name = fa ? persianName.format(new Date(keyStart + 'T12:00:00Z')) : new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' }).format(first);
    return `<section class="month-widget ${small ? 'small-calendar' : ''}">
  <div class="month-header"><div><span class="eyebrow">${small ? t('calendar', s) : t('month', s)}</span><h3>${esc(name)}</h3><small class="dual-date">${fa ? 'تقویم هجری شمسی · Gregorian storage' : 'Gregorian · تقویم میلادی'}</small></div>
    <div class="month-arrows"><button class="icon-button soft" data-action="previous-month" aria-label="${s.language === 'fa' ? 'ماه قبل' : 'Previous month'}">${icon('chevronLeft', 16)}</button><button class="icon-button soft" data-action="next-month" aria-label="${s.language === 'fa' ? 'ماه بعد' : 'Next month'}">${icon('chevronRight', 16)}</button></div></div>
  <div class="calendar-grid">${weekdays.map(d => `<span class="weekday">${d}</span>`).join('')}${cells}</div>
 </section>`;
}
function quickAdd(date, s) { return `<form id="quick-form" class="quick-add" data-date="${date}"><div class="capture-icon">${icon('plus', 18)}</div><input id="quick-title" autocomplete="off" maxlength="500" placeholder="${esc(t('capture', s))}" aria-label="${s.language === 'fa' ? 'کار جدید' : 'New task'}"/><button type="submit" class="capture-enter" aria-label="${s.language === 'fa' ? 'افزودن کار' : 'Add task'}">${icon('arrow', 18)}</button></form>`; }
function labView(snapshot, s, date) {
    const fa = s.language === 'fa', tr = (en, ps) => fa ? ps : en;
    const lab = dayLab(snapshot, date, s.dayLabMode || 'normal', s.briefing || null);
    const fmt = (n) => fa ? `${n.toLocaleString('fa-IR')} دقیقه` : `${n} min`;
    const load = Math.min(100, lab.budget ? Math.round(lab.total / lab.budget * 100) : 0);
    return `<details class="day-lab" data-lab><summary><span class="lab-orb">${icon('sparkles', 20)}</span><span><strong>${tr('Day Lab · capacity simulator', 'آزمایشگاه روز · شبیه‌سازی ظرفیت')}</strong><small>${lab.excess ? tr(`${fmt(lab.excess)} above your budget`, `${fmt(lab.excess)} بیش از ظرفیت`) : tr(`${fmt(lab.total)} estimated work`, `${fmt(lab.total)} کار تخمینی`)}</small></span>${icon('chevronRight', 15)}</summary><div class="lab-content"><div class="lab-modes" role="group" aria-label="${tr('Day capacity', 'ظرفیت روز')}">${[['light', 'Light day', 'روز سبک'], ['normal', 'Normal', 'عادی'], ['deep', 'Deep day', 'روز پربار']].map(([m, en, ps]) => `<button type="button" data-action="lab-mode" data-mode="${m}" class="${lab.mode === m ? 'active' : ''}">${fa ? ps : en}</button>`).join('')}</div><div class="lab-meter"><span>${tr('Estimated demand / work budget', 'کار تخمینی / ظرفیت')}</span><strong>${fmt(lab.total)} / ${fmt(lab.budget)}</strong><i><b style="width:${load}%" class="${lab.excess ? 'over' : ''}"></b></i></div><div class="lab-metrics"><div><small>${tr('Tasks', 'کارها')}</small><b>${fmt(lab.taskMinutes)}</b></div><div><small>${tr('Routine steps', 'مراحل روتین')}</small><b>${fmt(lab.routineMinutes)}</b></div><div><small>${tr('Free blocks', 'زمان آزاد')}</small><b>${fmt(lab.free)}</b></div></div>${lab.clashes.length ? `<div class="lab-clash"><strong>${tr('Schedule collisions', 'تداخل زمان‌بندی')} · ${lab.clashes.length}</strong>${lab.clashes.slice(0, 5).map(c => `<p>${esc(c.a)} ↔ ${esc(c.b)} · ${fmt(c.minutes)}</p>`).join('')}</div>` : ''}<div class="lab-gaps"><strong>${tr('Available windows', 'بازه‌های آزاد')}</strong>${lab.gaps.slice(0, 5).map(g => `<span dir="ltr">${lab.clock(g.start)} – ${lab.clock(g.end)} · ${fmt(g.end - g.start)}</span>`).join('') || `<small>${tr('No remaining free time in planning hours', 'بازه آزادی در ساعات برنامه‌ریزی نمانده')}</small>`}</div><div class="lab-buttons"><button data-action="lab-plan" data-date="${date}">${icon('calendar', 15)} ${tr('Preview realistic plan', 'پیش‌نمایش برنامه واقع‌بینانه')}</button>${lab.focus ? `<button data-action="lab-focus" data-id="${lab.focus.id}" data-minutes="${lab.focusMinutes}">${icon('focus', 15)} ${tr('Focus now', 'تمرکز اکنون')} · ${esc(lab.focus.title)}</button>` : ''}<button data-action="lab-week">${icon('calendar', 15)} ${s.labForecast ? tr('Hide week radar', 'پنهان کردن رادار هفته') : tr('Week radar', 'رادار هفته')}</button><button data-action="open-settings">${icon('settings', 15)} ${tr('Tune estimates', 'تنظیم تخمین‌ها')}</button></div>${s.labForecast ? `<div class="lab-week"><strong>${tr('Seven-day capacity forecast', 'پیش‌بینی ظرفیت هفت روز')}</strong>${Array.from({ length: 7 }, (_, i) => { const d = shiftDay(date, i), x = dayLab(snapshot, d, lab.mode, s.briefing || null); return `<button data-action="select-date" data-date="${d}"><span>${esc(dayLabel(d, s.language, { weekday: 'short', day: 'numeric', month: 'short' }))}</span><i><b class="${x.excess ? 'over' : ''}" style="width:${Math.min(100, Math.round(x.total / Math.max(1, x.budget) * 100))}%"></b></i><small>${fmt(x.total)}${x.excess ? ' !' : ''}</small></button>`; }).join('')}</div>` : ''}<small class="lab-note">${tr('Simulation only. Estimates use task priority, @30m in details and your routine-step setting. Prayer blocks are optional and require verified Qom data.', 'فقط شبیه‌سازی است. تخمین بر پایه اولویت، @30m در توضیحات و تنظیم مدت هر مرحله است. بازه اذان اختیاری و نیازمند داده تأییدشده قم است.')}</small></div></details>`;
}
function dailyTaskResults(snapshot, s, date) {
    const tasks = snapshot.tasks.filter(x => x.due_date === date);
    const selected = selectTasks(tasks, s.taskSearch, s.taskStatus, s.taskSort, s.categoryFilter);
    const draggable = taskDragAllowed(s.taskSearch, s.taskStatus, s.taskSort, s.categoryFilter);
    return { html: !selected.length && tasks.length ? `<div class="empty-state">${icon('search', 22)}<p>${s.language === 'fa' ? 'کاری با این فیلتر پیدا نشد' : 'No tasks match these filters'}</p></div>` : taskList(selected, s, draggable), count: selected.length, total: tasks.length };
}
function dailyTaskControls(s, results) {
    const fa = s.language === 'fa', tr = (en, ps) => fa ? ps : en;
    return `<div class="task-tools"><label class="task-search-box">${icon('search', 17)}<input id="task-search" type="search" autocomplete="off" value="${esc(s.taskSearch || '')}" placeholder="${tr('Find tasks…', 'جست‌وجوی کارها…')}" aria-label="${tr('Search tasks', 'جست‌وجوی کارها')}"></label><div class="task-tool-options"><label>${tr('Status', 'وضعیت')}<select id="task-status">${[['all', 'All', 'همه'], ['open', 'Open', 'باز'], ['done', 'Done', 'انجام‌شده']].map(([v, en, ps]) => `<option value="${v}" ${(s.taskStatus || 'all') === v ? 'selected' : ''}>${tr(en, ps)}</option>`).join('')}</select></label><label>${tr('Sort', 'ترتیب')}<select id="task-sort">${[['manual', 'Manual', 'دستی'], ['time', 'Time', 'ساعت'], ['priority', 'Priority', 'اولویت']].map(([v, en, ps]) => `<option value="${v}" ${(s.taskSort || 'manual') === v ? 'selected' : ''}>${tr(en, ps)}</option>`).join('')}</select></label></div><div class="task-tools-foot"><small id="task-result-count" aria-live="polite">${results.count} / ${results.total}</small><button type="button" data-action="reset-task-filters">${tr('Reset filters', 'پاک‌کردن فیلترها')}</button></div></div>`;
}
function dailyView(snapshot, s, date) {
    const tasks = snapshot.tasks.filter(x => x.due_date === date).sort((a, b) => Number(a.done) - Number(b.done) || a.position - b.position);
    const results = dailyTaskResults(snapshot, s, date);
    const p = taskProgress(tasks);
    const isToday = date === today();
    const dateString = dayLabel(date, s.language, { weekday: 'long', month: 'long', day: 'numeric' });
    const overdue = isToday ? snapshot.tasks.filter(x => !x.done && x.recurrence === 'none' && x.due_date < date).sort((a, b) => a.due_date.localeCompare(b.due_date)) : [];
    const openCounts = isToday ? taskDateCounts(snapshot.tasks.filter(x => !x.done)) : new Map();
    const completeRoutines = new Set(snapshot.routine_completions.filter(c => c.occurrence_date === date).map(c => c.routine_id));
    const week = isToday ? Array.from({ length: 7 }, (_, i) => { const day = offset(i); return { day, tasks: openCounts.get(day) || 0, routines: scheduledRoots(snapshot, day).length }; }) : [];
    return `<div class="view-panel enter-view">
    <div class="greeting-area">
      <div class="date-line"><span class="date-mini-dot"></span>${esc(dateString)}<span class="live-pill">${icon('sparkles', 12)} ${isToday ? (s.language === 'fa' ? 'امروز' : 'LIVE') : (s.language === 'fa' ? 'فردا' : 'NEXT')}</span></div>
      <h1>${t(isToday ? 'todayHead' : 'tomorrowHead', s)}</h1><p class="subtext">${t(isToday ? 'todaySub' : 'tomorrowSub', s)}</p>
    </div>
    ${isToday && snapshot.settings.iran_briefing !== 'false' ? `<details class="briefing-wrap"><summary>${icon('sun', 18)} <strong>${(s.language === 'fa' ? 'تقویم و اوقات شرعی ' : 'Iran briefing · ') + esc(cityName(snapshot.settings.iran_city_id || '234'))}</strong><span data-brief-date>${s.briefing?.jalali ? esc(s.briefing.jalali) : ''}</span>${icon('chevronRight', 15)}</summary><div id="iran-briefing-content">${briefingView(s.briefing || null, s.language, s.briefingLoading, s.briefingFailed, s.briefingError, snapshot.settings.iran_city_id || "234")}</div></details>` : ''}
    ${overdue.length ? `<section class="overdue-rescue" aria-label="${s.language === 'fa' ? 'کارهای عقب‌افتاده' : 'Overdue tasks'}"><div class="overdue-rescue-top"><span class="overdue-symbol">${icon('clock', 19)}</span><span><strong>${overdue.length} ${s.language === 'fa' ? 'کار عقب‌افتاده' : 'overdue tasks'}</strong><small>${s.language === 'fa' ? 'موردی را گم نکن؛ می‌توانی آن‌ها را به امروز منتقل کنی.' : 'Nothing lost. Review or bring unfinished tasks into today.'}</small></span></div><button type="button" data-action="carry-overdue">${icon('arrow', 15)} ${s.language === 'fa' ? 'انتقال به امروز' : 'Bring into today'}</button><details><summary>${s.language === 'fa' ? 'دیدن کارهای عقب‌افتاده' : 'Review missed tasks'}</summary><div class="overdue-items">${overdue.slice(0, 12).map(x => `<button type="button" data-action="edit-task" data-id="${x.id}"><span>${esc(x.title)}</span><small>${esc(dayLabel(x.due_date, s.language, { month: 'short', day: 'numeric' }))}</small></button>`).join('')}${overdue.length > 12 ? `<small>+${overdue.length - 12} ${s.language === 'fa' ? 'مورد دیگر' : 'more'}</small>` : ''}</div></details></section>` : ''}
    <button type="button" class="autoplan-entry" data-action="open-autoplan" data-date="${date}"><span>${icon('sparkles', 21)}</span><span><strong>${s.language === 'fa' ? 'برنامه‌ریز هوشمند روز' : 'Autopilot · Plan my day'}</strong><small>${s.language === 'fa' ? 'پیشنهاد زمان‌های خالی، با رعایت قرارها و روتین‌ها' : 'Find clear time blocks around existing tasks and routines'}</small></span>${icon('arrow', 18)}</button>
    ${!isToday ? `<button type="button" class="autoplan-entry" data-action="recover-tomorrow"><span>${icon('clock', 21)}</span><span><strong>${s.language === 'fa' ? 'حالت جبران' : 'Recovery mode'}</strong><small>${s.language === 'fa' ? 'پیشنهاد یک کار عقب‌افتاده در اولین بازه آزاد' : 'Fit an untimed overdue task into a free window'}</small></span>${icon('arrow', 18)}</button>` : ''}
    ${isToday ? `<button class="daily-review-entry" type="button" data-action="daily-review"><span>${icon('notes', 18)}</span><span><strong>${s.language === 'fa' ? 'مرور و ثبت روز' : 'Daily reflection'}</strong><small>${s.language === 'fa' ? 'گزارش کارها، روتین‌ها و تمرکز امروز در یک یادداشت' : 'Create a journal with your actual tasks, routines and focus history'}</small></span>${icon('arrow', 16)}</button>` : ''}
    ${snapshot.settings.day_lab_enabled !== 'false' ? labView(snapshot, s, date) : ''}
    ${dailyRoutineChecklist(snapshot, s, date)}
    <div class="progress-hero liquid-surface">
      <div class="hero-shimmer"></div><div class="hero-copy"><span class="hero-kicker">${icon('sparkles', 15)} ${t('yourFlow', s)}</span>
      <strong>${s.language === 'fa' ? (p.total === 0 ? 'شروع تازه' : p.percent === 100 ? 'همه انجام شد' : `${p.done} از ${p.total} انجام شد`) : (p.total === 0 ? 'A fresh start' : p.percent === 100 ? 'Beautifully done.' : p.done === 0 ? 'Start somewhere.' : `${p.done} of ${p.total} complete`)}</strong>
      <span class="hero-foot">${t('onTrack', s)}</span></div>
      <div class="progress-ring" style="--percentage:${p.percent}"><svg viewBox="0 0 116 116"><circle class="track" cx="58" cy="58" r="47"/><circle class="bar" cx="58" cy="58" r="47"/></svg><div class="ring-number">${p.percent}<small>%</small></div></div>
    </div>
    <div class="section-title-row"><div><span class="eyebrow">${isToday ? (s.language === 'fa' ? 'برنامه' : 'THE PLAN') : (s.language === 'fa' ? 'پیش رو' : 'ON THE HORIZON')}</span><h2>${t('tasks', s)} <span class="count-pill">${tasks.length}</span></h2></div><button class="icon-button add-small" data-action="add-task" aria-label="${s.language === 'fa' ? 'کار جدید' : 'New task'}">${icon('plus', 19)}</button></div>
    <div class="category-chips" role="group" aria-label="${s.language === 'fa' ? 'دسته‌بندی کارها' : 'Task categories'}">${['All', ...categories(snapshot).filter(x => tasks.some(z => z.category === x))].map(c => `<button class="chip ${s.categoryFilter === c ? 'active' : ''}" data-action="filter-category" data-category="${esc(c)}">${c === 'All' ? t('all', s) : esc(c)}</button>`).join('')}</div>
    ${dailyTaskControls(s, results)}<div class="tasks-list" id="tasks-list">${results.html}</div>
    ${isToday ? `<button class="routine-portal" data-action="navigate" data-view="routines"><span class="routine-portal-icon">${icon('routine', 18)}</span><span><strong>${t('routines', s)}</strong><small>${scheduledRoots(snapshot, date).filter(r => !completeRoutines.has(r.id)).length} ${t('routineToday', s).toLowerCase()}</small></span>${icon('arrow', 17)}</button>` : ''}
    ${isToday ? `<button class="tomorrow-strip" data-action="view-tomorrow"><span class="tomorrow-glow">${icon('moon', 17)}</span><span><strong>${t('tomorrow', s)}</strong><small>${openCounts.get(offset(1)) || 0} ${t('upcoming', s).toLowerCase()}</small></span>${icon('arrow', 17)}</button>` : ''}
    ${isToday ? `<details class="week-overview"><summary>${icon('calendar', 17)} <strong>${s.language === 'fa' ? 'نمای هفت‌روزه' : 'Next seven days'}</strong><span>${s.language === 'fa' ? 'برنامهٔ پیش رو' : 'Your upcoming load'}</span>${icon('chevronRight', 15)}</summary><div class="week-overview-days">${week.map(d => `<button type="button" data-action="select-date" data-date="${d.day}" class="${d.day === date ? 'selected' : ''}"><strong>${esc(dayLabel(d.day, s.language, { weekday: 'short' }))}</strong><span>${esc(dayLabel(d.day, s.language, { day: 'numeric' }))}</span><small>${d.tasks} ${icon('checkCircle', 11)} · ${d.routines} ${icon('routine', 11)}</small></button>`).join('')}</div></details>` : ''}
  </div>`;
}
function calendarTimeline(snapshot, s) {
    const fa = s.language === 'fa', mode = s.calendarMode || 'month';
    if (mode === 'month')
        return miniCalendar(snapshot, s);
    const weekday = new Date(s.selectedDate + 'T12:00:00Z').getUTCDay();
    const start = mode === 'week' ? shiftDay(s.selectedDate, -((weekday + (fa ? 1 : 6)) % 7)) : s.selectedDate;
    const dates = Array.from({ length: mode === 'week' ? 7 : 1 }, (_, i) => shiftDay(start, i));
    const tasksByDate = new Map();
    for (const task of snapshot.tasks) {
        if (!dates.includes(task.due_date))
            continue;
        const items = tasksByDate.get(task.due_date) || [];
        items.push(task);
        tasksByDate.set(task.due_date, items);
    }
    const hour = (i) => String(i).padStart(2, '0') + ':00';
    return `<div class="calendar-timeline-controls"><button data-action="calendar-period" data-delta="-1">${icon('chevronLeft', 16)} ${fa ? 'قبل' : 'Previous'}</button><button data-action="calendar-period" data-delta="1">${fa ? 'بعد' : 'Next'} ${icon('chevronRight', 16)}</button></div><div class="timeline-scroll"><div class="timeline-board ${mode === 'week' ? 'week' : ''}" style="--days:${dates.length}">${dates.map(date => { const items = tasksByDate.get(date) || []; const roots = scheduledRoots(snapshot, date); const lab = dayLab(snapshot, date, 'normal', s.briefing || null); return `<section class="timeline-day ${date === s.selectedDate ? 'chosen' : ''}"><button class="timeline-day-head calendar-day" data-action="select-date" data-date="${date}">${esc(dayLabel(date, s.language, { weekday: 'short', month: 'short', day: 'numeric' }))}</button><div class="timeline-all-day"><button data-action="calendar-new-task" data-date="${date}">${fa ? '＋ تمام‌روز' : '＋ All day'}</button>${items.filter(x => !x.due_time).map(x => taskCard(x, s)).join('')}</div>${lab.clashes.length ? `<p class="timeline-conflict">${lab.clashes.length} ${fa ? 'تداخل تخمینی' : 'estimated overlaps'}</p>` : ''}${Array.from({ length: 24 }, (_, i) => { const at = hour(i); return `<div class="timeline-slot" data-date="${date}" data-time="${at}"><button data-action="timeline-add" data-date="${date}" data-time="${at}" aria-label="${date} ${at}"><span dir="ltr">${at}</span> ＋</button>${items.filter(x => x.due_time.startsWith(at.slice(0, 2) + ':')).map(x => taskCard(x, s)).join('')}${roots.filter(r => r.due_time.startsWith(at.slice(0, 2) + ':')).map(r => `<button data-action="edit-routine" data-id="${r.id}" class="timeline-routine">${esc(r.due_time)} · ${esc(r.title)}</button>`).join('')}</div>`; }).join('')}</section>`; }).join('')}</div></div>`;
}
function calendarView(snapshot, s) {
    const tasks = snapshot.tasks.filter(t => t.due_date === s.selectedDate).sort((a, b) => a.position - b.position);
    return `<div class="view-panel enter-view"><div class="greeting-area"><div class="eyebrow spaced">${s.language === 'fa' ? 'نمای کلی برنامه' : 'THE BIG PICTURE'}</div><h1>${t('month', s)}</h1><p class="subtext">${t('monthSub', s)}</p></div>
   <div class="calendar-switch"><span>${s.language === 'fa' ? 'نوع تقویم' : 'Calendar type'}</span><button data-action="toggle-calendar-system" class="chip ${s.calendarSystem === 'jalali' ? 'active' : ''}">${s.calendarSystem === 'jalali' ? 'شمسی · Jalali' : 'Gregorian · میلادی'} ${icon('repeat', 14)}</button></div>
   <div class="calendar-modes">${[['day', 'Day', 'روز'], ['week', 'Week', 'هفته'], ['month', 'Month', 'ماه']].map(([mode, en, fa]) => `<button class="chip ${(s.calendarMode || 'month') === mode ? 'active' : ''}" data-action="calendar-mode" data-mode="${mode}">${s.language === 'fa' ? fa : en}</button>`).join('')}</div>
   ${calendarTimeline(snapshot, s)}
   <section id="calendar-occasions">${occasionDayView(s.briefing || null, s.selectedDate, s.language)}</section>
   <div class="calendar-actions"><button data-action="calendar-today">${s.language === 'fa' ? 'امروز' : 'Today'}</button><button data-action="add-task">＋ ${s.language === 'fa' ? 'کار' : 'Task'}</button><button data-action="add-routine">＋ ${s.language === 'fa' ? 'روتین' : 'Routine'}</button><button data-action="open-autoplan" data-date="${s.selectedDate}">${icon('sparkles', 16)} ${s.language === 'fa' ? 'چیدمان روز' : 'Plan day'}</button></div>
   ${snapshot.settings.day_lab_enabled !== 'false' ? labView(snapshot, s, s.selectedDate) : ''}
   <div class="section-title-row day-list-title"><div><span class="eyebrow">${t('selectedDay', s)}</span><h2>${esc(dayLabel(s.selectedDate, s.language, { weekday: 'long', month: 'short', day: 'numeric' }))}</h2></div><button class="icon-button add-small" data-action="add-task" title="${s.language === 'fa' ? 'افزودن به تاریخ انتخابی' : 'Add to selected date'}">${icon('plus', 18)}</button></div>
   <div class="tasks-list calendar-tasks">${taskList(tasks.sort((a, b) => (a.due_time || '99:99').localeCompare(b.due_time || '99:99') || a.position - b.position), s)}</div>
   <div class="calendar-routine-panel"><strong>${icon('routine', 17)} ${t('routines', s)}</strong>${scheduledRoots(snapshot, s.selectedDate).map(r => `<button type="button" data-action="edit-routine" data-id="${r.id}"><span>${esc(r.title)}</span><small>${esc(r.due_time || scheduleLabel(r, s.language))}</small></button>`).join('') || `<p>${s.language === 'fa' ? 'روتینی برای این تاریخ نیست' : 'No routines scheduled'}</p>`}${dailyRoutineChecklist(snapshot, s, s.selectedDate)}</div>
   </div>`;
}
function renderNoteCards(snapshot, s) {
    const notes = [...snapshot.notes].sort((a, b) => s.noteSort === 'title' ? a.title.localeCompare(b.title, s.language) : s.noteSort === 'oldest' ? a.updated_at - b.updated_at : b.updated_at - a.updated_at).filter(n => (!s.noteCategory || s.noteCategory === 'All' || n.category === s.noteCategory) && `${n.title} ${strip(n.body)} ${n.category}`.toLocaleLowerCase().includes(s.noteSearch.toLocaleLowerCase()));
    const colors = ['lilac', 'peach', 'aqua', 'gold'];
    return `${notes.map((n, i) => `<button class="note-card ${colors[i % 4]}" data-action="open-note" data-id="${n.id}"><span class="note-card-top"><span class="note-mark">${icon(categoryIcon(n.category), 16)}</span><span>${esc(n.category)}</span></span><strong>${esc(n.title || 'Untitled note')}</strong><p>${esc(strip(n.body)).slice(0, 165)}</p><span class="note-card-bottom"><span>${new Intl.DateTimeFormat(s.language === 'fa' ? 'fa-IR' : 'en', { month: 'short', day: 'numeric' }).format(n.updated_at * 1000)}</span>${icon('arrowUp', 17)}</span></button>`).join('')}
   <button class="note-card new-note-card" data-action="new-note"><span>${icon('plus', 25)}</span><strong>${t('newNote', s)}</strong><small>${s.language === 'fa' ? 'ایدهٔ بعدی را ثبت کن' : 'Capture the next big idea'}</small></button>`;
}
function notesView(snapshot, s) {
    return `<div class="view-panel enter-view notes-view"><div class="greeting-area"><div class="eyebrow spaced">${s.language === 'fa' ? 'ثبت فکرها و ایده\u200cها' : 'COLLECT YOUR THOUGHTS'}</div><h1>${t('noteTitle', s)}</h1><p class="subtext">${t('noteSub', s)}</p></div>
   <div class="notes-tools"><label class="search-box">${icon('search', 17)}<input id="note-search" placeholder="${esc(t('search', s))}" value="${esc(s.noteSearch)}"/></label><button class="primary-square" data-action="new-note" title="${s.language === 'fa' ? 'یادداشت جدید' : 'New note'}">${icon('plus', 19)}</button></div>
   <div class="note-workbench"><button data-action="note-template" data-template="journal">${icon('notes', 16)} ${s.language === 'fa' ? 'روزنگار' : 'Journal'}</button><button data-action="note-template" data-template="meeting">${icon('list', 16)} ${s.language === 'fa' ? 'جلسه' : 'Meeting'}</button><button data-action="note-template" data-template="study">${icon('sparkles', 16)} ${s.language === 'fa' ? 'مطالعه' : 'Study'}</button></div><div class="note-filters"><select class="rooz-select" id="note-list-category" aria-label="${s.language === 'fa' ? 'دسته' : 'Category'}"><option value="All">${t('all', s)}</option>${categories(snapshot).filter(c => snapshot.notes.some(n => n.category === c)).map(c => `<option value="${esc(c)}" ${s.noteCategory === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select><select class="rooz-select" id="note-sort" aria-label="${s.language === 'fa' ? 'مرتب‌سازی' : 'Sort'}">${[['recent', 'Recent', 'جدیدترین'], ['oldest', 'Oldest', 'قدیمی‌ترین'], ['title', 'Title', 'عنوان']].map(([v, en, fa]) => `<option value="${v}" ${s.noteSort === v ? 'selected' : ''}>${s.language === 'fa' ? fa : en}</option>`).join('')}</select></div>
   <div class="notes-grid">${renderNoteCards(snapshot, s)}</div></div>`;
}
function routineChecklistEditorItem(item, s, snapshot) {
    const fa = s.language === 'fa';
    const dayLabels = fa ? ['د', 'س', 'چ', 'پ', 'ج', 'ش', 'ی'] : ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
    const depth = Math.min(3, Math.max(0, item.depth || 0));
    const choices = (snapshot?.routines || []).filter(r => r.id !== s.editingRoutine?.id);
    return `<div class="checklist-edit-row" data-item-id="${item.id}" data-depth="${depth}" style="--nest:${depth}"><div class="checklist-main-line">
 <span class="checklist-item-grip" draggable="true" title="${s.language === 'fa' ? 'برای تغییر ترتیب بکشید' : 'Drag to reorder'}">${icon('grip', 15)}</span>
 <input class="checklist-item-title" name="checklist_title" maxlength="250" placeholder="${fa ? 'مورد جدید...' : 'Checklist item…'}" value="${esc(item.title)}" aria-label="${fa ? 'عنوان مورد' : 'Item title'}"/>
 <label class="checklist-required" title="${fa ? 'لازم برای تکمیل خودکار' : 'Required to finish routine'}"><input type="checkbox" name="checklist_required" ${item.required ? 'checked' : ''}/><span>${fa ? 'ضروری' : 'Required'}</span></label>
 <button type="button" class="checklist-remove" data-action="remove-routine-item" title="${fa ? 'حذف مورد' : 'Remove item'}">${icon('x', 15)}</button></div>
 <div class="checklist-nesting"><button type="button" data-action="outdent-routine-item" title="${s.language === 'fa' ? 'تورفتگی کمتر' : 'Outdent'}" aria-label="${s.language === 'fa' ? 'تورفتگی کمتر' : 'Outdent'}">←</button><span>${fa ? 'سطح' : 'Level'} ${depth + 1}</span><button type="button" data-action="indent-routine-item" title="${s.language === 'fa' ? 'تورفتگی بیشتر' : 'Indent'}" aria-label="${s.language === 'fa' ? 'تورفتگی بیشتر' : 'Indent'}">→</button><button type="button" data-action="add-routine-subitem">${icon('plus', 13)} ${fa ? 'زیرمورد' : 'Sub-item'}</button></div>
 ${choices.length ? `<label class="linked-routine-select">${fa ? 'روتین قابل‌استفاده‌مجدد' : 'Include saved routine'} <select name="linked_routine_id"><option value="">${fa ? 'فقط یک مورد معمولی' : 'Regular checklist item'}</option>${choices.map(r => `<option value="${r.id}" ${item.linked_routine_id === r.id ? 'selected' : ''}>${esc(r.title)}</option>`).join('')}</select></label>` : ''}
 <input class="checklist-item-detail" name="checklist_details" maxlength="2000" placeholder="${fa ? 'جزئیات، لینک یا راهنما (اختیاری)' : 'Optional instructions, notes or link'}" value="${esc(item.details || '')}"/>
 <details class="checklist-item-days"><summary>${fa ? 'روزهای این مورد' : 'Days for this item'} · ${item.weekdays_mask === 127 ? (fa ? 'همه' : 'All') : dayLabels.filter((_, i) => item.weekdays_mask & (1 << i)).join(' · ')}</summary>
 <div class="weekday-picks">${dayLabels.map((label, i) => `<label class="weekday-pick"><input type="checkbox" name="item_weekday_${i}" ${item.weekdays_mask & (1 << i) ? 'checked' : ''}/><span>${label}</span></label>`).join('')}</div></details></div>`;
}
function routineIndex(snapshot) {
    const items = new Map(), routines = new Map(snapshot.routines.map(r => [r.id, r]));
    const completedItems = new Map(), completedRoutines = new Map();
    for (const item of snapshot.routine_items) {
        let list = items.get(item.routine_id);
        if (!list) {
            list = [];
            items.set(item.routine_id, list);
        }
        list.push(item);
    }
    for (const list of items.values())
        list.sort((a, b) => a.position - b.position);
    for (const done of snapshot.routine_item_completions) {
        let ids = completedItems.get(done.occurrence_date);
        if (!ids) {
            ids = new Set();
            completedItems.set(done.occurrence_date, ids);
        }
        ids.add(done.item_id);
    }
    for (const done of snapshot.routine_completions) {
        let ids = completedRoutines.get(done.occurrence_date);
        if (!ids) {
            ids = new Set();
            completedRoutines.set(done.occurrence_date, ids);
        }
        ids.add(done.routine_id);
    }
    return { items, routines, completedItems, completedRoutines };
}
function itemChecklist(r, s, snapshot, date, due, visited = new Set(), level = 0, index = routineIndex(snapshot)) {
    if (visited.has(r.id) || level > 3)
        return '';
    const ancestors = new Set(visited);
    ancestors.add(r.id);
    const weekday = (new Date(date + 'T12:00:00Z').getUTCDay() + 6) % 7;
    const list = (index.items.get(r.id) || []).filter(x => !!(x.weekdays_mask & (1 << weekday)));
    if (!list.length)
        return '';
    const done = index.completedItems.get(date) || new Set();
    const finished = list.filter(x => done.has(x.id)).length;
    return `<div class="routine-checklist"><div class="routine-checklist-heading"><span>${s.language === 'fa' ? 'چک‌لیست' : 'Checklist'} · ${finished}/${list.length}</span><div class="mini-progress"><i style="width:${Math.round(finished / list.length * 100)}%"></i></div></div>
 ${list.map(x => {
        const child = x.linked_routine_id ? index.routines.get(x.linked_routine_id) : null;
        // Included templates inherit the enclosing plan's due date. Their own
        // standalone schedule is only relevant when they are opened separately.
        const childDue = !!child && child.enabled && due;
        return `<div class="routine-checklist-unit" style="--nest:${Math.min(3, Math.max(0, x.depth || 0))}"><button type="button" class="routine-checklist-row ${done.has(x.id) ? 'is-done' : ''}" data-action="toggle-routine-item" data-id="${x.id}" data-date="${date}" ${!due ? 'disabled' : ''} aria-pressed="${done.has(x.id)}" aria-label="${esc(x.title)}"><span class="routine-item-box">${done.has(x.id) ? icon('check', 14) : ''}</span><span class="routine-item-content"><strong>${esc(x.title)}</strong>${x.details ? `<small>${esc(x.details)}</small>` : ''}${child ? `<small>↳ ${esc(child.title)} · ${s.language === 'fa' ? 'روتین پیوندی' : 'linked routine'}</small>` : ''}</span>${!x.required ? `<small>${s.language === 'fa' ? 'اختیاری' : 'Optional'}</small>` : ''}</button>${child && !ancestors.has(child.id) ? `<div class="embedded-routine"><div class="embedded-routine-head"><span>${icon('routine', 14)} ${esc(child.title)}</span><button type="button" data-action="edit-routine" data-id="${child.id}">${s.language === 'fa' ? 'ویرایش' : 'Edit'}</button></div>${itemChecklist(child, s, snapshot, date, childDue, ancestors, level + 1, index)}</div>` : ''}</div>`;
    }).join('')}</div>`;
}
function dailyRoutineChecklist(snapshot, s, date) {
    const index = routineIndex(snapshot);
    const due = scheduledRoots(snapshot, date);
    if (!due.length)
        return '';
    const fa = s.language === 'fa';
    const done = index.completedRoutines.get(date) || new Set();
    return `<section class="daily-checklists" aria-label="${fa ? 'چک‌لیست‌های امروز' : 'Today routine checklists'}"><div class="daily-checklist-head"><div><strong>${icon('routine', 19)} ${date === today() ? (fa ? 'چک‌لیست‌های امروز' : 'Today’s checklists') : (fa ? 'چک‌لیست‌های این تاریخ' : 'Checklists for this date')}</strong><small>${due.filter(r => done.has(r.id)).length}/${due.length} ${fa ? 'روتین انجام شده' : 'routines complete'}</small></div><button type="button" data-action="navigate" data-view="routines">${fa ? 'همه روتین‌ها' : 'All routines'} →</button></div>${due.map((r, i) => `<details class="daily-checklist-group" data-routine-group="${r.id}" data-fold-key="daily-${r.id}" ${i === 0 ? 'open' : ''}><summary><span class="daily-group-check">${done.has(r.id) ? icon('check', 14) : icon('routine', 14)}</span><strong>${esc(r.title)}</strong><small>${index.items.get(r.id)?.length || 0} ${fa ? 'مورد' : 'items'}</small></summary>${index.items.get(r.id)?.length ? itemChecklist(r, s, snapshot, date, date <= today(), new Set(), 0, index) : date <= today() ? `<button class="routine-empty-check" data-action="${done.has(r.id) ? 'undo-routine' : 'complete-routine'}" data-id="${r.id}" data-date="${date}">${done.has(r.id) ? t('undo', s) : t('checkIn', s)}</button>` : ''}</details>`).join('')}</section>`;
}
function routineCard(r, s, snapshot, date, index) {
    const todayDone = index.completedRoutines.get(date)?.has(r.id) || false;
    const due = r.enabled && r.start_date <= date && (r.schedule_kind === 'anytime' || occursOn(r, date));
    const next = r.enabled ? nextOccurrence(r, todayDone ? shiftDay(date, 1) : date) : null;
    const nextLabel = !r.enabled ? t('routinePaused', s) : r.schedule_kind === 'anytime' ? t('routineAnytime', s) : next ? dayLabel(next, s.language, { weekday: 'short', month: 'short', day: 'numeric' }) : '—';
    const isFa = s.language === 'fa';
    const category = esc(r.category);
    return `<article class="routine-card liquid-surface ${r.enabled ? '' : 'routine-disabled'} ${todayDone ? 'routine-checked' : ''}" data-routine-id="${r.id}">
   <div class="routine-card-top"><span class="routine-kind"><span class="routine-kind-dot"></span>${category}</span><button class="routine-dots" data-action="edit-routine" data-id="${r.id}" title="${esc(t('openEditor', s))}">${icon('dots', 19)}</button></div>
   <div class="routine-card-main"><div class="routine-emblem">${icon(r.schedule_kind === 'anytime' ? 'sparkles' : r.schedule_kind === 'monthly' ? 'calendar' : r.schedule_kind === 'interval' ? 'clock' : 'routine', 23)}</div><div class="routine-card-copy"><h3>${esc(r.title)}</h3><p>${esc(r.details || scheduleLabel(r, s.language))}</p></div></div>
   <div class="routine-schedule">${icon('repeat', 14)} <span>${esc(scheduleLabel(r, s.language))}</span>${r.due_time ? `<span class="routine-time">${icon('clock', 12)} ${esc(r.due_time)}</span>` : ''}</div>
   ${index.items.get(r.id)?.length ? `<details class="routine-fold" data-fold-key="library-${r.id}"><summary>${s.language === 'fa' ? 'چک‌لیست' : 'Checklist'} · ${(index.items.get(r.id) || []).filter(x => index.completedItems.get(date)?.has(x.id)).length}/${index.items.get(r.id)?.length}</summary>${itemChecklist(r, s, snapshot, date, due, new Set(), 0, index)}</details>` : ''}
   <div class="routine-stats"><span><small>${t('nextDue', s)}</small><strong>${esc(nextLabel)}</strong></span><span><small>${t('checkIns', s)}</small><strong>${new Intl.NumberFormat(isFa ? 'fa-IR' : 'en').format(r.completion_count)}</strong></span></div>
   <div class="routine-actions">
     ${r.enabled && due ? `<button class="routine-check ${todayDone ? 'checked' : ''}" data-action="${todayDone ? 'undo-routine' : 'complete-routine'}" data-id="${r.id}" data-date="${date}">${icon(todayDone ? 'checkCircle' : 'plus', 16)} ${t(todayDone ? 'checkedIn' : 'checkIn', s)}</button>` : `<button class="routine-check secondary" data-action="${r.enabled ? 'open-routine-history' : 'resume-routine'}" data-id="${r.id}">${icon(r.enabled ? 'clock' : 'play', 16)} ${r.enabled ? t('routineScheduled', s) : t('resumeRoutine', s)}</button>`}
     <button class="routine-history-btn" data-action="open-routine-history" data-id="${r.id}" title="${esc(t('history', s))}">${icon('clock', 16)}</button>
   </div>
 </article>`;
}
function renderRoutineResults(snapshot, s, date = today(), index = routineIndex(snapshot)) {
    const f = s.routineFilter;
    const dueIds = new Set(scheduledRoots(snapshot, date).map(r => r.id));
    // Build the checklist search index once per render instead of scanning all
    // checklist items for each routine (important when there are many plans).
    const checklistSearch = new Map();
    for (const [routineId, items] of index.items)
        checklistSearch.set(routineId, items.flatMap(item => [item.title, item.details || '']));
    const query = s.routineSearch.toLocaleLowerCase();
    const routines = snapshot.routines.filter(r => {
        if (f === 'today' && !dueIds.has(r.id))
            return false;
        if (f === 'anytime' && (!r.enabled || r.schedule_kind !== 'anytime'))
            return false;
        if (f === 'paused' && r.enabled)
            return false;
        const itemNames = checklistSearch.get(r.id)?.join(' ') || '';
        return `${r.title} ${r.details} ${r.category} ${itemNames}`.toLocaleLowerCase().includes(query);
    }).sort((a, b) => Number(b.enabled) - Number(a.enabled) || Number(occursOn(b, date)) - Number(occursOn(a, date)) || b.updated_at - a.updated_at || b.id - a.id);
    return routines.length ? `<div class="routine-fold-controls"><button type="button" data-action="fold-routines" data-open="true">${s.language === 'fa' ? 'باز کردن همه' : 'Expand all'}</button><button type="button" data-action="fold-routines" data-open="false">${s.language === 'fa' ? 'بستن همه' : 'Collapse all'}</button></div>` + routines.map(r => routineCard(r, s, snapshot, date, index)).join('') : `<div class="routine-empty">${icon('sparkles', 25)}<strong>${t('routineEmpty', s)}</strong><button data-action="add-routine" class="primary-button">${icon('plus', 16)} ${t('newRoutine', s)}</button></div>`;
}
function routinesView(snapshot, s) {
    const date = today();
    const active = snapshot.routines.filter(r => r.enabled);
    const index = routineIndex(snapshot);
    const due = scheduledRoots(snapshot, date);
    const done = due.filter(r => index.completedRoutines.get(date)?.has(r.id));
    const anytime = active.filter(r => r.schedule_kind === 'anytime').length;
    const f = s.routineFilter;
    return `<div class="view-panel enter-view routines-view">
  <div class="greeting-area routine-heading"><div class="eyebrow spaced">${icon('sparkles', 13)} THE RHYTHM STUDIO</div><h1>${t('routineHead', s)}</h1><p class="subtext">${t('routineSub', s)}</p></div>
  <div class="routine-hero liquid-surface"><div class="routine-hero-orbit orbit-one"></div><div class="routine-hero-orbit orbit-two"></div><div class="routine-hero-content"><span class="hero-kicker">${icon('routine', 16)} ${t('routines', s).toUpperCase()}</span><strong>${done.length}<span>/ ${due.length}</span></strong><small>${t('routineToday', s)}</small></div><div class="routine-hero-side"><strong>${anytime}</strong><small>${t('routineAnytime', s)}</small><div class="routine-mini-dots">${[0, 1, 2, 3, 4].map((_, i) => `<i class="${i < Math.min(5, due.length ? Math.round(done.length / due.length * 5) : 0) ? 'lit' : ''}"></i>`).join('')}</div></div></div>
  <div class="section-title-row routine-toolbar"><div><span class="eyebrow">BUILD BETTER DAYS</span><h2>${t('routines', s)} <span class="count-pill">${snapshot.routines.length}</span></h2></div><button class="routine-create" data-action="add-routine">${icon('plus', 17)}<span>${t('new', s)}</span></button></div>
  <div class="routine-week-plan"><div class="routine-plan-title"><span>${icon('calendar', 16)} ${s.language === 'fa' ? 'برنامه هفتگی' : 'Your 7-day rhythm'}</span><small>${s.language === 'fa' ? 'برای مشاهده جزئیات روی یک روز بزنید' : 'Select a day for scheduled details'}</small></div>
   <div class="routine-week-strip">${Array.from({ length: 7 }, (_, i) => {
        const day = shiftDay(today(), i), scheduled = scheduledRoots(snapshot, day), doneCount = scheduled.filter(r => index.completedRoutines.get(day)?.has(r.id)).length;
        return `<button type="button" data-action="routine-plan-day" data-date="${day}" class="routine-week-day ${s.routinePlanDate === day ? 'active' : ''}"><span>${esc(dayLabel(day, s.language, { weekday: 'short' }))}</span><strong>${esc(dayLabel(day, s.language, { day: 'numeric' }))}</strong><small>${scheduled.length} ${s.language === 'fa' ? 'روتین' : 'routines'}</small><i style="--done:${scheduled.length ? doneCount / scheduled.length : 0}"></i></button>`;
    }).join('')}</div>
   <div class="routine-day-preview"><strong>${esc(dayLabel(s.routinePlanDate, s.language, { weekday: 'long', month: 'short', day: 'numeric' }))}</strong>
   <div>${scheduledRoots(snapshot, s.routinePlanDate).map(r => `<div class="routine-planned-card"><button type="button" data-action="edit-routine" data-id="${r.id}"><span class="${index.completedRoutines.get(s.routinePlanDate)?.has(r.id) ? 'planned-done' : ''}">${icon('routine', 13)} ${esc(r.title)}</span>${r.due_time ? `<small>${esc(r.due_time)}</small>` : ''}</button>${itemChecklist(r, s, snapshot, s.routinePlanDate, s.routinePlanDate <= today(), new Set(), 0, index)}</div>`).join('') || `<small>${s.language === 'fa' ? 'روتینی برای این روز ثبت نشده' : 'No routines scheduled for this day'}</small>`}</div></div>
  </div>
  <label class="search-box routine-search">${icon('search', 16)}<input id="routine-search" value="${esc(s.routineSearch)}" placeholder="${t('routineSearch', s)}"/></label>
  <div class="routine-tabs">${[['all', 'routineAll'], ['today', 'routineToday'], ['anytime', 'routineAnytime'], ['paused', 'routinePaused']].map(([key, label]) => `<button class="routine-tab ${f === key ? 'active' : ''}" data-action="routine-filter" data-filter="${key}">${t(label, s)}</button>`).join('')}</div>
  <div class="routine-grid">${renderRoutineResults(snapshot, s, date, index)}</div>
  </div>`;
}
function routineModal(snapshot, s) {
    const r = s.editingRoutine;
    const fa = s.language === 'fa';
    const rule = getRule(r);
    return `<div class="modal-scrim" data-action="dismiss-modal"><form class="dialog-card routine-dialog" id="routine-form" aria-label="${s.language === 'fa' ? 'جزئیات روتین' : 'Routine details'}">
  <div class="dialog-head"><div><span class="eyebrow">BUILD A BETTER RHYTHM</span><h2>${r.id ? (fa ? 'ویرایش روتین' : 'Edit routine') : t('newRoutine', s)}</h2></div><button type="button" class="icon-button" data-action="dismiss-modal">${icon('x', 19)}</button></div>
  <p class="routine-form-tip">${t('routineHelp', s)}</p>

 <label class="field"><span>${t('title', s)}</span><input name="title" required autofocus maxlength="250" value="${esc(r.title)}" placeholder="${fa ? 'مثلاً خرید هفتگی' : 'e.g. Grocery shopping'}"/></label>
  <label class="field"><span>${t('details', s)}</span><textarea name="details" rows="2" maxlength="16000" placeholder="${fa ? 'توضیحات، راهنما یا لینک اختیاری' : 'Optional background or instructions'}">${esc(r.details)}</textarea></label>
  <div class="field-row"><label class="field"><span>${t('categories', s)}</span><input name="category" list="routine-categories" maxlength="100" value="${esc(r.category)}"/><datalist id="routine-categories">${[...new Set([...categories(snapshot), 'Errands', 'Health', 'Home'])].map(c => `<option value="${esc(c)}"></option>`).join('')}</datalist></label>
  <label class="field"><span>${t('schedule', s)}</span><select name="schedule_kind" id="routine-schedule-select"><option value="anytime" ${r.schedule_kind === 'anytime' ? 'selected' : ''}>${t('whenever', s)}</option><option value="daily" ${r.schedule_kind === 'daily' ? 'selected' : ''}>${t('everyday', s)}</option><option value="weekly" ${r.schedule_kind === 'weekly' ? 'selected' : ''}>${t('weekdays', s)}</option><option value="interval" ${r.schedule_kind === 'interval' ? 'selected' : ''}>${t('interval', s)}</option><option value="monthly" ${r.schedule_kind === 'monthly' ? 'selected' : ''}>${t('monthly', s)}</option></select></label></div>
  <fieldset class="routine-weekdays" data-repeat-field="weekly" ${r.schedule_kind === 'weekly' ? '' : 'hidden'}><legend>${t('weekdays', s)}</legend><div class="weekday-picks">${(fa ? ['د', 'س', 'چ', 'پ', 'ج', 'ش', 'ی'] : ['M', 'T', 'W', 'T', 'F', 'S', 'S']).map((label, i) => `<label class="weekday-pick"><input type="checkbox" name="weekday_${i}" ${r.weekdays_mask & (1 << i) ? 'checked' : ''}/><span>${label}</span></label>`).join('')}</div></fieldset>
  <div class="field-row" data-repeat-field="interval" ${r.schedule_kind === 'interval' ? '' : 'hidden'}><label class="field"><span>${t('intervalDays', s)}</span><input type="number" name="interval_days" min="1" max="365" value="${r.interval_days}"/></label></div>
  <div class="field-row" data-repeat-field="monthly" ${r.schedule_kind === 'monthly' ? '' : 'hidden'}><label class="field"><span>${t('monthDay', s)}</span><input type="number" name="month_day" min="1" max="31" value="${r.month_day}"/></label></div>
  <section class="routine-checklist-editor"><div class="checklist-editor-head"><div><strong>${icon('list', 18)} ${fa ? 'چک‌لیست این برنامه' : 'Routine checklist'}</strong><small>${fa ? 'زیرمورد اضافه کنید یا یک روتین ذخیره‌شده را به این برنامه پیوند دهید.' : 'Add sub-items or reuse an existing routine as part of this plan.'}</small></div><button type="button" class="checklist-add" data-action="add-routine-item">${icon('plus', 16)} ${fa ? 'مورد جدید' : 'Add item'}</button></div>
  <div class="checklist-editor-tools"><button type="button" data-action="paste-routine-items">${icon('notes', 15)} ${fa ? 'چسباندن چند مورد' : 'Paste list'}</button><span>${fa ? 'هر خط = یک مورد جدید؛ کلید Enter هم مورد بعدی را می‌سازد' : 'One line = one new item · Enter adds the next'}</span></div>
  <div id="routine-checklist-editor" class="checklist-editor-items">${snapshot.routine_items.filter(item => item.routine_id === r.id).sort((a, b) => a.position - b.position).map(item => routineChecklistEditorItem(item, s, snapshot)).join('')}</div>
  <div class="checklist-editor-note">${fa ? 'همه موارد ضروری که انجام شوند، روتین خودکار کامل می‌شود. سوابق هر مورد برای هر تاریخ نگه‌داری می‌شود.' : 'When all required items are checked, the routine finishes automatically. Item history is saved for each date.'}</div></section>
  <details class="advanced-rules" ${r.id ? '' : 'open'}><summary>${icon('calendar', 17)} ${fa ? 'قانون‌های پیشرفته زمان‌بندی' : 'Advanced calendar and exception rules'}</summary><div class="advanced-heading">${icon('calendar', 17)} <strong>${fa ? 'برنامه‌ریزی هوشمند و پیشرفته' : 'Advanced schedule rules'}</strong><small>${fa ? 'قانون‌های زیر با نوع تکرار ترکیب می‌شوند.' : 'Combine these with the base repeat mode.'}</small></div>
  <div class="schedule-presets">${[['none', fa ? 'عادی' : 'Normal'], ['weekend', fa ? 'آخر هفته' : 'Weekend'], ['workday', fa ? 'روز کاری' : 'Workday'], ['odd', fa ? 'روزهای فرد' : 'Odd dates'], ['even', fa ? 'روزهای زوج' : 'Even dates']].map(([kind, label]) => `<button type="button" class="preset-chip" data-action="routine-preset" data-preset="${kind}">${label}</button>`).join('')}</div>
  <div class="field-row"><label class="field"><span>${fa ? 'مبنای تقویم' : 'Calendar basis'}</span><select name="rule_calendar"><option value="gregorian" ${rule.calendar === 'gregorian' ? 'selected' : ''}>Gregorian</option><option value="jalali" ${rule.calendar === 'jalali' ? 'selected' : ''}>شمسی · Jalali</option></select></label>
  <label class="field"><span>${fa ? 'زوج و فرد' : 'Date parity'}</span><select name="rule_parity"><option value="all" ${rule.parity === 'all' ? 'selected' : ''}>${fa ? 'همه' : 'All dates'}</option><option value="odd" ${rule.parity === 'odd' ? 'selected' : ''}>${fa ? 'فرد' : 'Odd'}</option><option value="even" ${rule.parity === 'even' ? 'selected' : ''}>${fa ? 'زوج' : 'Even'}</option></select></label></div>
  <div class="field-row"><label class="field"><span>${fa ? 'نوع روز' : 'Day class'}</span><select name="rule_day_class"><option value="all" ${rule.day_class === 'all' ? 'selected' : ''}>${fa ? 'همه روزها' : 'Any day'}</option><option value="weekend" ${rule.day_class === 'weekend' ? 'selected' : ''}>${fa ? 'تعطیل هفتگی' : 'Weekend'}</option><option value="workday" ${rule.day_class === 'workday' ? 'selected' : ''}>${fa ? 'غیرتعطیل هفتگی' : 'Workday'}</option></select></label>
  <label class="field"><span>${fa ? 'روزهای آخر هفته (میلادی: 0=دوشنبه)' : 'Weekend weekday numbers (Mon=0)'}</span><input name="rule_weekend" value="${esc((rule.weekend_days || [4]).join(','))}" placeholder="4 or 5,6"/></label></div>
  <div class="field-row"><label class="field"><span>${fa ? 'شماره ماه‌ها (اختیاری)' : 'Months (optional)'}</span><input name="rule_months" value="${esc((rule.months || []).join(','))}" placeholder="1,2,3"/></label><label class="field"><span>${fa ? 'روزهای ماه (اختیاری)' : 'Month dates (optional)'}</span><input name="rule_month_days" value="${esc((rule.month_days || []).join(','))}" placeholder="1,15,30"/></label></div>
  <label class="field inline"><span>${fa ? 'فقط تاریخ‌های انتخابی (بدون تکرار عادی)' : 'Only the selected dates (no normal recurrence)'}</span><input type="checkbox" name="rule_only_dates" ${rule.only_dates ? 'checked' : ''}/></label>
  <label class="field"><span>${fa ? 'تاریخ‌های خاص (میلادی، جداشده با ویرگول)' : 'Special dates to add (ISO, comma separated)'}</span><input name="rule_includes" value="${esc((rule.include_dates || []).join(', '))}" placeholder="2026-11-24, 2026-12-02"/></label>
  <label class="field"><span>${fa ? 'تاریخ‌های استثنا (میلادی)' : 'Skip exceptions (ISO dates)'}</span><input name="rule_excludes" value="${esc((rule.exclude_dates || []).join(', '))}" placeholder="2026-11-30"/></label>
  <div class="routine-next-preview"><strong>${fa ? 'پیش‌نمایش نوبت‌های بعدی' : 'Upcoming occurrence preview'}</strong><div id="routine-next-preview" class="next-preview-dates">${fa ? 'با تغییر برنامه، تاریخ‌ها به‌روزرسانی می‌شوند.' : 'Dates update as you edit the rule.'}</div></div>
  <small class="rule-help">${fa ? 'تاریخ شروع و استثناها در پایگاه داده میلادی‌اند؛ زوج/فرد، ماه و روز ماه با تقویم انتخابی محاسبه می‌شوند.' : 'Start/exception dates use ISO Gregorian. Parity, months and month-days use the chosen calendar.'}</small>
  </details>
  <div class="field-row"><label class="field"><span>${t('startDate', s)}</span><input type="date" name="start_date" required value="${esc(r.start_date)}"/></label><label class="field"><span>${t('time', s)}</span><input type="time" name="due_time" value="${esc(r.due_time)}" ${r.schedule_kind === 'anytime' ? 'disabled' : ''}/></label></div>
  <label class="field solar-date-field" ${s.calendarSystem === 'jalali' ? '' : 'hidden'}><span>${fa ? 'تاریخ شروع شمسی' : 'Start in Persian calendar'}</span><input name="start_date_solar" dir="ltr" value="${esc(isoToSolar(r.start_date))}" placeholder="1405/08/24"/></label>
  <div class="field-row"><label class="field"><span>${t('remind', s)}</span><select name="remind_before" ${r.schedule_kind === 'anytime' ? 'disabled' : ''}><option value="0" ${r.remind_before === 0 ? 'selected' : ''}>${fa ? 'در زمان مقرر' : 'At time'}</option>${[5, 10, 15, 30, 60].map(n => `<option value="${n}" ${r.remind_before === n ? 'selected' : ''}>${n} ${fa ? 'دقیقه زودتر' : 'minutes before'}</option>`).join('')}</select></label><label class="field routine-enabled-field"><span>${fa ? 'وضعیت' : 'Status'}</span><span class="switch-text"><input name="enabled" type="checkbox" ${r.enabled ? 'checked' : ''}/> ${fa ? 'فعال' : 'Active'}</span></label></div>
  <small class="routine-form-help" data-anytime-help ${r.schedule_kind === 'anytime' ? '' : 'hidden'}>${fa ? 'روتین‌های بدون برنامه، یادآوری ساعتی ندارند.' : 'Anytime errands have no automatic time reminders.'}</small>
  <div class="dialog-actions">${r.id ? `<button type="button" class="subtle-danger" data-action="delete-routine" data-id="${r.id}">${icon('trash', 16)} ${t('delete', s)}</button>` : '<span></span>'}<button class="primary-button" type="submit">${icon('check', 17)} ${t('save', s)}</button></div>
 </form></div>`;
}
function routineHistoryModal(snapshot, s) {
    const r = snapshot.routines.find(r => r.id === s.historyRoutineId);
    if (!r)
        return '';
    const history = snapshot.routine_completions.filter(x => x.routine_id === r.id).sort((a, b) => b.completed_at - a.completed_at || b.id - a.id).slice(0, 40);
    const insight = routineInsights(r, snapshot.routine_completions, today());
    return `<div class="modal-scrim" data-action="dismiss-modal"><div class="dialog-card routine-dialog history-dialog"><div class="dialog-head"><div><span class="eyebrow">YOUR PROGRESS, SAVED</span><h2>${t('history', s)} · ${esc(r.title)}</h2></div><button class="icon-button" data-action="dismiss-modal">${icon('x', 19)}</button></div>
 <div class="history-summary"><span>${icon('checkCircle', 20)}</span><strong>${r.completion_count}</strong><small>${t('checkIns', s)}</small></div>
 <div class="routine-insights"><div><strong>${r.schedule_kind === 'anytime' ? '—' : insight.streak}</strong><small>${s.language === 'fa' ? 'نوبت‌های متوالی' : 'Scheduled streak'}</small></div><div><strong>${insight.percent30 === null ? '—' : insight.percent30 + '%'}</strong><small>${s.language === 'fa' ? 'نرخ انجام ۳۰ روز' : '30-day completion'}</small></div><div><strong>${insight.checkins30}</strong><small>${s.language === 'fa' ? 'انجام در ۳۰ روز' : '30-day check-ins'}</small></div></div>
 <div class="routine-heatmap" role="img" aria-label="${s.language === 'fa' ? '۴ هفتهٔ اخیر؛ سبز یعنی انجام شده' : 'Last four weeks; green means completed'}">${insight.days.map(d => `<span class="${d.done ? 'complete' : d.due ? 'due' : 'empty'}" title="${d.date}: ${d.done ? 'Done' : d.due ? 'Missed' : 'Not due'}"></span>`).join('')}</div>
 <div class="routine-history-list">${history.length ? history.map(h => `<div class="routine-history-row"><span class="history-check">${icon('check', 15)}</span><span class="history-date">${esc(dayLabel(h.occurrence_date, s.language, { weekday: 'short', month: 'long', day: 'numeric', year: 'numeric' }))}<small>${esc(new Intl.DateTimeFormat(s.language === 'fa' ? 'fa-IR' : 'en-US', { hour: '2-digit', minute: '2-digit' }).format(h.completed_at * 1000))}</small></span><button data-action="undo-routine" data-id="${r.id}" data-date="${h.occurrence_date}">${t('undo', s)}</button></div>`).join('') : `<p class="rail-muted">${s.language === 'fa' ? 'هنوز سابقه‌ای ثبت نشده.' : 'No check-ins recorded yet.'}</p>`}</div>
 <div class="dialog-actions"><button class="primary-button" data-action="dismiss-modal">${t('close', s)}</button></div></div></div>`;
}
function focusView(snapshot, s) {
    const whole = s.focusDuration * 60, remaining = s.focusRemaining, progress = whole ? Math.max(0, Math.min(100, (1 - remaining / whole) * 100)) : 0;
    const display = `${String(Math.floor(remaining / 60)).padStart(2, '0')}:${String(Math.floor(remaining % 60)).padStart(2, '0')}`;
    const insight = focusInsight(snapshot.focus_sessions || []);
    const available = snapshot.tasks.filter(x => !x.done || x.id === s.focusTaskId).sort((a, b) => a.due_date.localeCompare(b.due_date) || b.priority - a.priority).slice(0, 100);
    const maxMinutes = Math.max(15, ...insight.week.map(d => d.minutes));
    const recent = (snapshot.focus_sessions || []).slice(0, 5);
    return `<div class="view-panel enter-view focus-view"><div class="greeting-area"><div class="eyebrow spaced">${s.language === 'fa' ? 'تمرکز عمیق' : 'DEEP WORK MODE'}</div><h1>${t('focusHead', s)}</h1><p class="subtext">${t('focusSub', s)}</p></div>
 <label class="focus-target-label">${s.language === 'fa' ? 'برای کدام کار تمرکز می‌کنی؟' : 'What are you focusing on?'}<select class="rooz-select" id="focus-target" ${s.focusSessionStartedAt ? 'disabled' : ''}><option value="0">${s.language === 'fa' ? 'تمرکز آزاد · بدون کار مشخص' : 'Open focus · no task'}</option>${available.map(t => `<option value="${t.id}" ${s.focusTaskId === t.id ? 'selected' : ''}>${esc(t.title)}</option>`).join('')}</select></label>
 <div class="focus-stage"><div class="focus-aura"></div><div class="focus-ring" style="--progress:${progress}"><svg viewBox="0 0 280 280"><circle class="focus-track" cx="140" cy="140" r="113"/><circle class="focus-value" cx="140" cy="140" r="113"/></svg><div class="focus-face"><span class="focus-icon">${icon('flower', 22)}</span><strong id="focus-time">${display}</strong><small>${s.language === 'fa' ? 'ذهنت را آرام کن' : 'LET YOUR MIND SETTLE'}</small></div></div></div>
 <div class="focus-pills">${[15, 25, 45, 60].map(x => `<button class="chip ${s.focusDuration === x ? 'active' : ''}" data-action="focus-duration" data-minutes="${x}">${x} ${s.language === 'fa' ? 'دقیقه' : 'min'}</button>`).join('')}</div>
 <div class="focus-controls"><button class="primary-wide" data-action="focus-toggle">${icon(s.focusRunning ? 'pause' : 'play', 19)} ${t(s.focusRunning ? 'pause' : s.focusRemaining === s.focusDuration * 60 ? 'start' : 'resume', s)}</button><button class="icon-button reset-focus" data-action="focus-reset" title="${s.language === 'fa' ? 'بازنشانی' : 'Reset'}">${icon('reset', 20)}</button></div>
 <div class="focus-insight"><div><strong>${insight.todayMinutes}<small> ${s.language === 'fa' ? 'دقیقه' : 'min'}</small></strong><span>${s.language === 'fa' ? 'امروز' : 'Today'}</span></div><div><strong>${insight.weekMinutes}<small> ${s.language === 'fa' ? 'دقیقه' : 'min'}</small></strong><span>${s.language === 'fa' ? '۷ روز اخیر' : 'This week'}</span></div><div><strong>${insight.streak}<small> ${s.language === 'fa' ? 'روز' : 'days'}</small></strong><span>${s.language === 'fa' ? 'تداوم تمرکز' : 'Streak'}</span></div></div>
 <div class="focus-ledger"><div class="focus-ledger-heading"><strong>${icon('clock', 17)} ${s.language === 'fa' ? 'نمودار تمرکز هفته' : 'Focus ledger'}</strong><small>${s.language === 'fa' ? 'در دیتابیس ذخیره می‌شود' : 'Stored on this device'}</small></div><div class="focus-bars" role="img" aria-label="${s.language === 'fa' ? 'دقیقه‌های تمرکز طی هفت روز اخیر' : 'Focus minutes over seven days'}">${insight.week.map(day => `<div title="${day.date}: ${day.minutes} min"><span style="height:${Math.max(3, Math.round(day.minutes / maxMinutes * 100))}%" class="${day.minutes ? 'has-focus' : ''}"></span><small>${esc(dayLabel(day.date, s.language, { weekday: 'narrow' }))}</small></div>`).join('')}</div>${recent.length ? `<div class="focus-recent">${recent.map(f => `<div><span>${icon('checkCircle', 15)} ${esc(snapshot.tasks.find(x => x.id === f.task_id)?.title || (s.language === 'fa' ? 'تمرکز آزاد' : 'Open focus'))}</span><strong>${Math.round(f.duration_seconds / 60)} ${s.language === 'fa' ? 'دقیقه' : 'min'}</strong></div>`).join('')}</div>` : ''}</div>
 <div class="focus-hint">${icon('sparkles', 17)}<p>${s.language === 'fa' ? 'جلسهٔ کامل به‌صورت خودکار ثبت می‌شود. توقف یا بازنشانی تایمر، زمان ناقص را به‌عنوان جلسهٔ کامل ثبت نمی‌کند.' : 'Completed sessions are saved automatically. A reset does not count as a full session.'}</p></div>
 </div>`;
}
function rightRail(snapshot, s) {
    const coming = [...snapshot.tasks].filter(t => !t.done && t.due_date >= today()).sort((a, b) => a.due_date.localeCompare(b.due_date) || a.due_time.localeCompare(b.due_time)).slice(0, 3);
    const recent = [...snapshot.notes].sort((a, b) => b.updated_at - a.updated_at)[0];
    return `<aside class="insight-rail"><div class="rail-intro"><span class="eyebrow">${s.language === 'fa' ? 'فضای شخصی' : 'YOUR SPACE'}</span><strong>${s.language === 'fa' ? 'روزهای خوب را نزدیک نگه دار.' : 'Keep the good days close.'}</strong><p>${s.language === 'fa' ? 'کمی نظم، آزادی بیشتر.' : 'A little structure, a lot more freedom.'}</p></div>
  ${miniCalendar(snapshot, s, s.calendarMonth, true)}
  <div class="rail-card"><div class="rail-card-head"><h3>${t('upcoming', s)}</h3>${icon('arrowUp', 18)}</div>${coming.length ? coming.map(t => `<button class="rail-task" data-action="edit-task" data-id="${t.id}"><span class="rail-time">${esc(t.due_time || 'All day')}</span><span><strong>${esc(t.title)}</strong><small>${esc(dayLabel(t.due_date, s.language, { month: 'short', day: 'numeric' }))} · ${esc(t.category)}</small></span></button>`).join('') : `<p class="rail-muted">${s.language === 'fa' ? 'کار فوری در پیش نیست.' : 'Nothing urgent on the horizon.'}</p>`}</div>
  ${recent ? `<button class="rail-quote" data-action="open-note" data-id="${recent.id}"><span>${icon('notes', 16)} FROM YOUR NOTES</span><strong>${esc(recent.title || 'Untitled')}</strong><small>${esc(strip(recent.body)).slice(0, 100)}</small></button>` : ''}
  </aside>`;
}
function nav(s) { const items = [['today', 'sun', 'today'], ['tomorrow', 'moon', 'tomorrow'], ['routines', 'routine', 'routines'], ['calendar', 'calendar', 'calendar'], ['notes', 'notes', 'notes'], ['focus', 'focus', 'focus'], ['insights', 'clock', 'insights']]; return `<nav class="app-dock" aria-label="${s.language === 'fa' ? 'ناوبری اصلی' : 'Main navigation'}">${items.map(([view, ic, label]) => `<button class="dock-button ${s.view === view ? 'selected' : ''}" data-action="navigate" data-view="${view}" title="${label === 'insights' ? (s.language === 'fa' ? 'آمار' : 'Statistics') : t(label, s)}">${icon(ic, 20)}<span>${label === 'insights' ? (s.language === 'fa' ? 'آمار' : 'Stats') : t(label, s)}</span></button>`).join('')}</nav>`; }
function taskModal(snapshot, s) {
    const x = s.editingTask;
    return `<div class="modal-scrim" data-action="dismiss-modal"><form class="dialog-card task-dialog" id="task-form" aria-label="${s.language === 'fa' ? 'جزئیات کار' : 'Task details'}"><div class="dialog-head"><div><span class="eyebrow">MAKE IT HAPPEN</span><h2>${x.id ? (s.language === 'fa' ? 'ویرایش کار' : 'Edit task') : (s.language === 'fa' ? 'پیش‌نمایش کار' : 'Task preview')}</h2></div><button type="button" class="icon-button" data-action="dismiss-modal">${icon('x', 19)}</button></div>
  ${s.commandWarning ? `<div class="command-warning" role="status">${esc(s.commandWarning)}<label><input type="checkbox" name="command_time_confirm" required/> ${s.language === 'fa' ? 'ساعت و تاریخ نمایش‌داده‌شده را تأیید می‌کنم' : 'I confirm the displayed date and time'}</label>${s.commandAlternatives?.length ? `<fieldset><legend>${s.language === 'fa' ? 'زمان موردنظر' : 'Intended time'}</legend>${s.commandAlternatives.map(v => `<label><input type="radio" name="command_time_choice" value="${esc(v)}" required/> <span dir="ltr">${esc(v)}</span></label>`).join('')}</fieldset>` : ''}</div>` : ''}
 <label class="field"><span>${t('title', s)}</span><input name="title" maxlength="500" required autofocus value="${esc(x.title)}" placeholder="${s.language === 'fa' ? 'الان چه کاری مهم است؟' : 'What matters right now?'}"/></label>
 <label class="field"><span>${t('details', s)}</span><textarea name="details" rows="3" placeholder="${s.language === 'fa' ? 'جزئیات اختیاری…' : 'Optional details…'}">${esc(x.details)}</textarea></label>
 <div class="field-row"><label class="field"><span>${t('date', s)}</span><input type="date" name="due_date" required value="${esc(x.due_date)}"/></label><label class="field"><span>${t('time', s)}</span><input type="time" name="due_time" value="${s.commandAlternatives?.length ? '' : esc(x.due_time)}" ${s.commandAlternatives?.length ? 'disabled' : ''}/></label></div>
 <label class="field solar-date-field" ${s.calendarSystem === 'jalali' ? '' : 'hidden'}><span>تاریخ شمسی (۱۴۰۵/۰۸/۲۴)</span><input name="due_date_solar" dir="ltr" value="${isoToSolar(x.due_date)}" placeholder="1405/08/24"/></label>
 <div class="field-row"><label class="field"><span>${t('categories', s)}</span><select name="category">${categories(snapshot).map(c => `<option ${x.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></label><label class="field"><span>${t('priority', s)}</span><select name="priority"><option value="0" ${x.priority === 0 ? 'selected' : ''}>${t('low', s)}</option><option value="1" ${x.priority === 1 ? 'selected' : ''}>${t('medium', s)}</option><option value="2" ${x.priority === 2 ? 'selected' : ''}>${t('high', s)}</option></select></label></div>
 <div class="field-row"><label class="field"><span>${t('repeat', s)}</span><select name="recurrence">${['none', 'daily', 'weekly'].map(v => `<option value="${v}" ${x.recurrence === v ? 'selected' : ''}>${t(v, s)}</option>`).join('')}</select></label><label class="field"><span>${t('remind', s)}</span><select name="remind_before"><option value="0" ${x.remind_before === 0 ? 'selected' : ''}>${s.language === 'fa' ? 'در زمان مقرر' : 'At time'}</option>${[5, 10, 15, 30, 60].map(v => `<option value="${v}" ${x.remind_before === v ? 'selected' : ''}>${v} ${s.language === 'fa' ? 'دقیقه قبل' : 'min before'}</option>`).join('')}</select></label></div>
 ${x.id && x.due_time && x.alerted_for ? `<button type="button" class="snooze-button" data-action="snooze-task" data-id="${x.id}">${icon('bell', 16)} ${s.language === 'fa' ? 'تعویق یادآوری به مدت ۵ دقیقه' : 'Snooze reminder for 5 minutes'}</button>` : ''}
 <div class="dialog-actions">${x.id ? `<button type="button" class="subtle-danger" data-action="delete-task" data-id="${x.id}">${icon('trash', 17)} ${t('delete', s)}</button>` : '<span></span>'}<button type="submit" class="primary-button">${icon('check', 17)} ${t('save', s)}</button></div></form></div>`;
}
function autoplanModal(s) {
    const plan = s.dayPlan;
    if (!plan)
        return '';
    const fa = s.language === 'fa';
    return `<div class="modal-scrim" data-action="dismiss-modal"><form class="dialog-card autoplan-dialog" id="autoplan-form" aria-label="${fa ? 'برنامه‌ریز روز' : 'Autopilot day planner'}"><div class="dialog-head"><div><span class="eyebrow">${fa ? 'برنامه‌ریز · آفلاین' : 'AUTOPILOT · OFFLINE'}</span><h2>${fa ? 'برنامه‌ریز هوشمند' : 'Make space for your day'}</h2><p>${esc(dayLabel(plan.date, s.language))}</p></div><button type="button" class="icon-button" data-action="dismiss-modal" aria-label="${s.language === 'fa' ? 'بستن' : 'Close'}">${icon('x', 19)}</button></div>
 <p class="autoplan-explainer">${fa ? 'زمان‌های آزاد را بین کارهای زمان‌دار و روتین‌ها پیدا می‌کنم. هیچ کاری بدون تأیید تو جابه‌جا نمی‌شود.' : 'A local, rule-based suggestion around existing appointments and routine reminders. Nothing moves without your confirmation.'}</p>
 <div class="autoplan-controls"><label>${fa ? 'شروع بازه' : 'Window starts'}<input type="time" name="start" value="${esc(s.planStart)}" required/></label><label>${fa ? 'پایان بازه' : 'Window ends'}<input type="time" name="end" value="${esc(s.planEnd)}" required/></label><button type="button" data-action="refresh-autoplan">${icon('repeat', 15)} ${fa ? 'محاسبه' : 'Replan'}</button></div>
 <div class="autoplan-numbers"><div><strong>${plan.blocks.length}</strong><span>${fa ? 'جای خالی پیدا شد' : 'Suggested blocks'}</span></div><div><strong>${plan.busyCount}</strong><span>${fa ? 'قرار ثابت' : 'Existing commitments'}</span></div><div><strong>${Math.round(plan.plannedMinutes / 60 * 10) / 10}h</strong><span>${fa ? 'زمان پیشنهادشده' : 'Proposed focus'}</span></div></div>
 <div class="autoplan-list">${plan.blocks.length ? plan.blocks.map(b => `<label class="autoplan-block"><input type="checkbox" name="plan_${b.taskId}" value="1" checked/><time>${esc(b.at)}</time><span><strong>${esc(b.title)}</strong><small>${b.minutes} min · ${b.wasOverdue ? (fa ? 'کار عقب‌افتاده' : 'Overdue') : (fa ? 'کار بدون ساعت' : 'Unscheduled')}</small></span>${icon('checkCircle', 17)}</label>`).join('') : `<div class="autoplan-empty">${fa ? 'در بازهٔ انتخابی کاری برای زمان‌بندی پیدا نشد یا همهٔ زمان‌ها پر هستند.' : 'No unscheduled tasks fit this window. Try a wider range or add tasks without times.'}</div>`}</div>
 ${plan.overflow.length ? `<details class="autoplan-overflow"><summary>${plan.overflow.length} ${fa ? 'کار بدون جای خالی باقی ماند' : 'tasks left unscheduled'} ${icon('chevronRight', 15)}</summary><p>${esc(plan.overflow.slice(0, 9).map(t => t.title).join(' · '))}${plan.overflow.length > 9 ? ' …' : ''}</p></details>` : ''}
 <div class="dialog-actions"><button type="button" class="icon-button" data-action="dismiss-modal">${fa ? 'لغو' : 'Cancel'}</button><button type="submit" class="primary-button" ${plan.blocks.length ? '' : 'disabled'}>${icon('check', 16)} ${fa ? 'اعمال زمان‌های انتخابی' : 'Apply selected blocks'}</button></div></form></div>`;
}
function settingsModal(snapshot, s) {
    return `<div class="modal-scrim" data-action="dismiss-modal"><form class="dialog-card settings-dialog" id="settings-form" aria-label="${s.language === 'fa' ? 'تنظیمات' : 'Settings'}"><div class="dialog-head"><div><span class="eyebrow">${s.language === 'fa' ? 'شخصی\u200cسازی' : 'MAKE IT YOURS'}</span><h2>${t('settings', s)}</h2></div><button type="button" class="icon-button" data-action="dismiss-modal">${icon('x', 19)}</button></div>
 <div class="setting-item"><span class="setting-icon">${icon('globe', 19)}</span><div><strong>${t('language', s)}</strong><small>${s.language === 'fa' ? 'زبان و جهت نوشتار را انتخاب کن' : 'Choose your reading direction'}</small></div><select name="language"><option value="en" ${s.language === 'en' ? 'selected' : ''}>English</option><option value="fa" ${s.language === 'fa' ? 'selected' : ''}>فارسی</option></select></div>
 <div class="setting-item"><span class="setting-icon">${icon('volume', 19)}</span><div><strong>${t('voice', s)}</strong><small>${s.language === 'fa' ? 'خواندن یادآوری با صدای محلی Piper (در صورت نصب)' : 'Read reminders with locally installed Piper neural voice'}</small></div><label class="switch"><input type="checkbox" name="voice" ${snapshot.settings.voice === 'true' ? 'checked' : ''}/><span></span></label></div>
 <div class="setting-item"><span class="setting-icon">${icon('bell', 19)}</span><div><strong>${s.language === 'fa' ? 'زنگ یادآوری' : 'Reminder chime'}</strong><small>${s.language === 'fa' ? 'سه نت ملایم و آفلاین' : 'Gentle offline three-note ring'}</small></div><label class="switch"><input type="checkbox" name="reminder_chime" ${snapshot.settings.reminder_chime !== 'false' ? 'checked' : ''}/><span></span></label></div>
 <div class="setting-item"><span class="setting-icon">${icon('sparkles', 19)}</span><div><strong>${t('motion', s)}</strong><small>${s.language === 'fa' ? 'کاهش حرکت\u200cها و جلوه\u200cها' : 'Respect reduced motion'}</small></div><label class="switch"><input type="checkbox" name="motion" ${s.motion ? 'checked' : ''}/><span></span></label></div>
 <div class="setting-item"><span class="setting-icon">${icon('zap', 19)}</span><div><strong>${s.language === 'fa' ? 'حالت عملکرد' : 'Performance profile'}</strong><small>${s.language === 'fa' ? 'اقتصادی: کاهش blur و سایه‌های سنگین بدون حذف امکانات' : 'Eco trims GPU-heavy blur and shadows, keeping all features'}</small></div><select name="performance_mode"><option value="balanced" ${snapshot.settings.performance_mode !== 'eco' ? 'selected' : ''}>${s.language === 'fa' ? 'متعادل' : 'Balanced'}</option><option value="eco" ${snapshot.settings.performance_mode === 'eco' ? 'selected' : ''}>${s.language === 'fa' ? 'اقتصادی · سریع‌تر' : 'Eco · faster'}</option></select></div>
 <div class="setting-item"><span class="setting-icon">${icon('sun', 19)}</span><div><strong>${s.language === 'fa' ? 'گزارش روز قم' : 'Qom daily briefing'}</strong><small>${s.language === 'fa' ? 'تقویم و اوقات شرعی از تایم' : 'Time.ir calendar and prayer times'}</small></div><label class="switch"><input type="checkbox" name="iran_briefing" ${snapshot.settings.iran_briefing !== 'false' ? 'checked' : ''}/><span></span></label></div>
 <div class="setting-item"><span class="setting-icon">${icon('bell', 19)}</span><div><strong>${s.language === 'fa' ? 'اعلان روزانه قم' : 'Daily Qom notification'}</strong></div><label class="switch"><input type="checkbox" name="iran_notifications" ${snapshot.settings.iran_notifications !== 'false' ? 'checked' : ''}/><span></span></label></div>
 <details class="settings-group" open><summary>${s.language === 'fa' ? 'شبکه و خزنده' : 'Network & crawler'}</summary>${cityPicker(snapshot.settings.iran_city_id || '234', s.language === 'fa')}<label class="field"><span>${s.language === 'fa' ? 'جایگاه پنجره' : 'Window placement'}</span><select name="window_dock"><option value="corner" ${snapshot.settings.window_dock !== 'free' ? 'selected' : ''}>${s.language === 'fa' ? 'گوشه' : 'Corner'}</option><option value="free" ${snapshot.settings.window_dock === 'free' ? 'selected' : ''}>${s.language === 'fa' ? 'آزاد' : 'Free'}</option></select></label><label class="field"><span>${s.language === 'fa' ? 'مسیر اتصال تایم' : 'Time.ir connection mode'}</span><select name="iran_network_mode">${[['auto', 'Auto: direct → proxy', 'خودکار: مستقیم ← پروکسی'], ['direct', 'Direct only', 'فقط مستقیم'], ['proxy', 'Proxy only', 'فقط پروکسی']].map(([v, en, fa]) => `<option value="${v}" ${(snapshot.settings.iran_network_mode || 'auto') === v ? 'selected' : ''}>${s.language === 'fa' ? fa : en}</option>`).join('')}</select></label><label class="field"><span>${s.language === 'fa' ? 'آدرس پروکسی مشترک' : 'Shared proxy URL'}</span><input name="network_proxy_url" value="${esc(snapshot.settings.network_proxy_url || 'socks5h://127.0.0.1:10808')}" maxlength="200" dir="ltr" required></label><label class="field"><span>${s.language === 'fa' ? 'مهلت هر درخواست (ثانیه)' : 'Per-request timeout (seconds)'}</span><input name="iran_timeout" type="number" min="3" max="20" value="${esc(snapshot.settings.iran_timeout || '7')}" required></label><label class="field"><span>${s.language === 'fa' ? 'فاصله تلاش مجدد (ثانیه)' : 'Failed-fetch retry interval (seconds)'}</span><input name="iran_retry_seconds" type="number" min="60" max="1800" value="${esc(snapshot.settings.iran_retry_seconds || '180')}" required></label><label class="setting-check"><input type="checkbox" name="iran_discovery" ${snapshot.settings.iran_discovery !== 'false' ? 'checked' : ''}>${s.language === 'fa' ? 'کشف خودکار رابط جدید تایم' : 'Discover updated Time.ir action automatically'}</label><label class="setting-check"><input type="checkbox" name="iran_browser_fallback" ${snapshot.settings.iran_browser_fallback !== 'false' ? 'checked' : ''}>${s.language === 'fa' ? 'پشتیبان مرورگر برای تایم' : 'Use browser fallback (optional setup)'}</label><label class="setting-check"><input type="checkbox" name="iran_browser_first" ${snapshot.settings.iran_browser_first === 'true' ? 'checked' : ''}>${s.language === 'fa' ? 'ابتدا مرورگر را امتحان کن' : 'Prefer browser before native crawler'}</label><small>${s.language === 'fa' ? 'برای نصب مرورگر پشتیبان، scripts/setup-timeir-browser.sh را اجرا کنید.' : 'Install the optional browser helper with scripts/setup-timeir-browser.sh.'}</small><label class="setting-check"><input type="checkbox" name="ai_auto_proxy" ${snapshot.settings.ai_auto_proxy !== 'false' ? 'checked' : ''}>${s.language === 'fa' ? 'پروکسی خودکار برای AI در خطای اتصال' : 'AI fallback on connection failure'}</label><small>${s.language === 'fa' ? 'پروکسی دستی در تنظیمات AI اولویت دارد. پس از ذخیره، گزارش تایم دوباره دریافت می‌شود.' : 'Manual AI proxy takes precedence. Saving refreshes the briefing using these settings.'}</small></details>
 <details class="settings-group"><summary>${s.language === 'fa' ? 'پنجره و تغییر اندازه' : 'Window & resizing'}</summary><label class="field"><span>${s.language === 'fa' ? 'قاب پنجره' : 'Window frame'}</span><select name="window_frame"><option value="native" ${snapshot.settings.window_frame === 'native' ? 'selected' : ''}>${s.language === 'fa' ? 'قاب بومی KDE (اختیاری)' : 'Native KDE frame (optional)'}</option><option value="glass" ${snapshot.settings.window_frame !== 'native' ? 'selected' : ''}>${s.language === 'fa' ? 'شیشه‌ای بدون قاب' : 'Frameless glass'}</option></select></label><small>${s.language === 'fa' ? 'قاب بومی کنترل هر چهار لبه را به مدیر پنجره می‌دهد.' : 'Native frame delegates all four edges to the window manager. Glass mode is the default; use KDE’s window-resize shortcut if custom edges fail.'}</small></details>
 <details class="settings-group"><summary>${s.language === 'fa' ? 'آزمایشگاه روز' : 'Day Lab'}</summary><label class="setting-check"><input type="checkbox" name="day_lab_enabled" ${snapshot.settings.day_lab_enabled !== 'false' ? 'checked' : ''}>${s.language === 'fa' ? 'نمایش آزمایشگاه روز' : 'Enable Day Lab'}</label><label class="field"><span>${s.language === 'fa' ? 'ظرفیت کاری روز (دقیقه)' : 'Daily work budget (minutes)'}</span><input name="day_lab_budget" type="number" min="30" max="720" value="${esc(snapshot.settings.day_lab_budget || '240')}" required></label><label class="field"><span>${s.language === 'fa' ? 'مدت پیش‌فرض هر مرحله روتین' : 'Default routine step (minutes)'}</span><input name="day_lab_step_minutes" type="number" min="5" max="120" value="${esc(snapshot.settings.day_lab_step_minutes || '20')}" required></label><label class="field"><span>${s.language === 'fa' ? 'فاصله بین تعهدها (دقیقه)' : 'Buffer around commitments (minutes)'}</span><input name="day_lab_buffer" type="number" min="0" max="60" value="${esc(snapshot.settings.day_lab_buffer || '10')}" required></label><label class="setting-check"><input name="day_lab_prayer" type="checkbox" ${snapshot.settings.day_lab_prayer !== 'false' ? 'checked' : ''}>${s.language === 'fa' ? 'اختصاص زمان به اذان تأییدشده' : 'Reserve time for verified prayer starts'}</label><label class="field"><span>${s.language === 'fa' ? 'مدت بازه اذان (دقیقه)' : 'Prayer reservation (minutes)'}</span><input name="day_lab_prayer_minutes" type="number" min="5" max="60" value="${esc(snapshot.settings.day_lab_prayer_minutes || '15')}" required></label></details>
 <label class="field categories-field"><span>${t('categories', s)}</span><small>${t('categoriesHint', s)}</small><input name="categories" maxlength="500" value="${esc(snapshot.settings.categories || 'Personal,Work,Study,Ideas')}"/></label>
 <div class="data-transfer"><strong>${icon('download', 18)} ${s.language === 'fa' ? 'پشتیبان‌گیری و انتقال داده' : 'Backups & data transfer'}</strong><p>${s.language === 'fa' ? 'JSON شامل روتین‌ها، زیرموردها، تاریخچه و جلسه‌های تمرکز است؛ ورود اطلاعات با حفظ موارد فعلی انجام می‌شود.' : 'Portable JSON includes nested routines, check-in history and focus sessions. Import merges without deleting current data.'}</p><div class="transfer-controls"><select id="export-format" aria-label="${s.language === 'fa' ? 'قالب خروجی' : 'Export format'}"><option value="sqlite">SQLite · ${s.language === 'fa' ? 'پشتیبان کامل دیتابیس' : 'Complete database backup'}</option><option value="json">JSON · ${s.language === 'fa' ? 'انتقال برنامه‌ها' : 'Portable planner backup'}</option><option value="tasks-csv">CSV · ${s.language === 'fa' ? 'کارها' : 'Tasks'}</option><option value="routines-csv">CSV · ${s.language === 'fa' ? 'روتین‌ها' : 'Routines'}</option><option value="focus-csv">CSV · ${s.language === 'fa' ? 'تمرکز' : 'Focus sessions'}</option><option value="markdown">Markdown · ${s.language === 'fa' ? 'گزارش' : 'Report'}</option><option value="ics">ICS · ${s.language === 'fa' ? 'تقویم ۹۰ روز' : '90-day calendar'}</option></select><button type="button" data-action="export-data">${icon('download', 15)} ${s.language === 'fa' ? 'خروجی' : 'Export'}</button><button type="button" data-action="import-data">${icon('archive', 15)} ${s.language === 'fa' ? 'ورود' : 'Import'}</button></div><input id="import-file" type="file" accept=".json,.csv,.ics,application/json,text/csv,text/calendar" hidden/><small>${s.language === 'fa' ? 'فایل خروجی در Downloads ذخیره می‌شود؛ پشتیبان SQLite شامل تاریخچهٔ حذف‌های دیتابیس است اما کلیدهای API ذخیره نمی‌شوند.' : 'Saved in Downloads · SQLite backup includes archived/deleted data, but never API keys. Import supports JSON and task CSV.'}</small></div>
 <div class="setting-tip">${icon('info', 18)} <span>${s.language === 'fa' ? 'داده‌های برنامه روی این دستگاه نگهداری می‌شوند. در صورت فعال کردن هوش مصنوعی آنلاین، متن انتخابی ارسال می‌شود.' : 'Planner data stays on this device. Enabled online AI can receive selected text.'}</span></div>
 <div class="setting-tip">${icon('keyboard', 18)}<span>${t('shortcuts', s)}</span></div>
 <div class="dialog-actions"><button type="button" class="subtle-danger" data-action="quit-native">${icon('x', 16)} Quit entirely</button><button class="primary-button" type="submit">${icon('check', 17)} ${t('save', s)}</button></div></form></div>`;
}
function render(snapshot, s) {
    const fa = s.language === 'fa';
    const todayTasks = snapshot.tasks.filter(t => t.due_date === today() && !t.done).length;
    let body = s.view === 'today' ? dailyView(snapshot, s, today()) : s.view === 'tomorrow' ? dailyView(snapshot, s, offset(1)) : s.view === 'calendar' ? calendarView(snapshot, s) : s.view === 'notes' ? notesView(snapshot, s) : s.view === 'routines' ? routinesView(snapshot, s) : s.view === 'insights' ? statisticsView(snapshot, s) : focusView(snapshot, s);
    return `<main class="shell ${s.expanded ? 'is-expanded' : ''}" dir="${fa ? 'rtl' : 'ltr'}" data-view="${s.view}">
   <div class="ambient a-one"></div><div class="ambient a-two"></div><div class="fine-noise"></div>
   <header class="app-header"><div class="brand-lockup" data-action="navigate" data-view="today"><span class="brand-mark">${icon('flower', 23)}</span><div class="brand-words"><strong>rooz<span class="brand-dot">.</span></strong><small>${s.language === 'fa' ? 'فضای روزانه تو' : 'YOUR DAILY SPACE'}</small></div></div>
      <div class="header-actions"><span class="header-date">${esc(dayLabel(today(), s.language, { month: 'short', day: 'numeric', ...(fa ? { year: 'numeric' } : {}) }))}</span><button class="icon-button" data-action="open-settings" title="${s.language === 'fa' ? 'تنظیمات' : 'Settings'}">${icon('settings', 18)}</button><button class="icon-button" data-action="open-ai" title="${s.language === 'fa' ? 'دستیار هوشمند / صوتی (Ctrl+Alt+Space)' : 'AI assistant / Voice (Ctrl+Alt+Space)'}">${icon('sparkles', 18)}</button><button class="icon-button" data-action="toggle-fullscreen" title="${s.language === 'fa' ? (s.expanded ? 'خروج از تمام‌صفحه' : 'تمام‌صفحه (F11)') : (s.expanded ? 'Exit fullscreen' : 'Fullscreen (F11)')}">${icon(s.expanded ? 'shrink' : 'expand', 18)}</button><button class="icon-button close-app" data-action="hide" title="${s.language === 'fa' ? 'پنهان کردن (یادآورها فعال می‌مانند)' : 'Hide (reminders continue)'}">${icon('x', 19)}</button></div>
   </header>
   <div class="workspace"><div class="scroll-area"><div class="main-view"><div class="section-tools"><button data-action="tab-ai">${icon('sparkles', 15)} ${fa ? 'دستیار این بخش' : 'Ask about this view'}</button><button data-action="toggle-companion">${icon('flower', 15)} ${fa ? 'همراه' : 'Companion'}</button></div>${body}</div></div>${s.expanded ? rightRail(snapshot, s) : ''}</div>
   ${quickAdd(s.view === 'tomorrow' ? offset(1) : s.view === 'calendar' ? s.selectedDate : today(), s)}
   ${nav(s)}
   ${s.modal === 'task' ? taskModal(snapshot, s) : s.modal === 'settings' ? settingsModal(snapshot, s) : s.modal === 'routine' ? routineModal(snapshot, s) : s.modal === 'history' ? routineHistoryModal(snapshot, s) : s.modal === 'autoplan' ? autoplanModal(s) : ''}
   ${s.toast ? `<div class="toast">${icon('checkCircle', 18)} ${esc(s.toast)}</div>` : ''}
   ${todayTasks === 0 ? '' : `<span class="sr-only">${todayTasks} tasks remaining today</span>`}
 </main>${!s.expanded ? ["n", "s", "e", "w", "nw", "ne", "sw", "se"].map(d => `<div class="resize-edge resize-${d}" data-resize="${d}" aria-hidden="true"></div>`).join('') : ''}`;
}
function statisticsView(snapshot, s) {
    const fa = s.language === 'fa', tr = (en, ps) => fa ? ps : en, records = (s.dailyRecords || []).filter(r => r.date >= shiftDay(today(), 1 - (s.statsRange || 30)));
    const sums = records.reduce((a, r) => ({ tasks: a.tasks + r.tasks_total, done: a.done + r.tasks_done, routines: a.routines + r.routines_total, completed: a.completed + r.routines_done, items: a.items + r.items_total, checked: a.checked + r.items_done, focus: a.focus + r.focus_seconds, actions: a.actions + r.actions }), { tasks: 0, done: 0, routines: 0, completed: 0, items: 0, checked: 0, focus: 0, actions: 0 });
    const missed = new Map();
    const categories = new Map();
    for (const r of records)
        for (const d of r.details) {
            if (d.kind === 'routine')
                continue;
            const c = categories.get(d.category) || { done: 0, total: 0 };
            c.total++;
            if (d.done)
                c.done++;
            else if (d.kind === 'step')
                missed.set(d.title, (missed.get(d.title) || 0) + 1);
            categories.set(d.category, c);
        }
    const metric = (label, done, total) => `<div><small>${label}</small><strong>${done}/${total}</strong><progress value="${done}" max="${Math.max(1, total)}"></progress></div>`;
    return `<section class="view-panel enter-view"><div class="greeting-area"><div class="eyebrow">${tr('LIFE LEDGER', 'دفتر زندگی')}</div><h1>${tr('Your rhythm', 'ریتم زندگی تو')}</h1><p>${tr('Observed days, including unfinished plans. Missing days are unknown, not failures.', 'روزهای ثبت‌شده، شامل برنامه‌های ناقص. روزهای بدون داده نامشخص‌اند.')}</p></div><div class="calendar-actions"><button data-action="refresh-stats">${tr('Refresh', 'به‌روزرسانی')}</button><button data-action="export-stats">CSV</button><button data-action="review-stats">${tr('Weekly review', 'مرور هفته')}</button></div><div class="calendar-actions stats-range">${[7, 30, 90].map(n => `<button class="${(s.statsRange || 30) === n ? 'active' : ''}" data-action="stats-range" data-range="${n}">${n} ${tr('days', 'روز')}</button>`).join('')}</div><div class="stats-grid">${metric(tr('Tasks', 'کارها'), sums.done, sums.tasks)}${metric(tr('Routines', 'روتین‌ها'), sums.completed, sums.routines)}${metric(tr('Checklist steps', 'موارد چک‌لیست'), sums.checked, sums.items)}<div><small>${tr('Focus minutes', 'دقایق تمرکز')}</small><strong>${Math.round(sums.focus / 60)}</strong><small>${records.length} ${tr('observed days', 'روز ثبت‌شده')}</small></div></div><div class="stats-grid stats-categories">${[...categories.entries()].map(([name, v]) => metric(esc(name), v.done, v.total)).join('')}</div><section class="stats-missed"><h3>${tr('Most unfinished steps', 'موارد پرتکرار ناتمام')}</h3>${[...missed.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, count]) => `<div class="stats-item"><span>${esc(name)}</span><strong>${count}</strong></div>`).join('') || tr('No unfinished steps in this period.', 'مورد ناتمام ثبت نشده است.')}</section><div class="stats-days">${records.map(r => `<details><summary><span>${esc(dayLabel(r.date, s.language))}</span><strong>${r.items_done}/${r.items_total} ${tr('steps', 'مورد')}</strong></summary><p>${tr('Tasks', 'کارها')}: ${r.tasks_done}/${r.tasks_total} · ${tr('Routines', 'روتین‌ها')}: ${r.routines_done}/${r.routines_total} · ${tr('Focus', 'تمرکز')}: ${Math.round(r.focus_seconds / 60)}m · ${tr('Actions', 'اقدام‌ها')}: ${r.actions}</p>${r.details.map(d => `<div class="stats-item"><span>${d.done ? '✓' : '○'} ${esc(d.title)}</span><small>${esc(d.kind)} · ${esc(d.category)}</small></div>`).join('')}${r.events?.length ? `<h4>${tr('Recent actions', 'اقدام‌های اخیر')}</h4>${r.events.map(e => `<div class="stats-item"><span>${esc(e.title || e.kind)}</span><small>${esc(e.kind)} · ${new Date(e.at * 1000).toLocaleTimeString(fa ? 'fa-IR' : 'en', { hour: '2-digit', minute: '2-digit' })}</small></div>`).join('')}` : ''}</details>`).join('') || `<p>${tr('Start using Rooz to record a daily history.', 'با استفاده از روز، تاریخچه روزانه ثبت می‌شود.')}</p>`}</div></section>`;
}

__mods.views = {icon,esc,strip,categories,t,today,dayLabel,greeting,taskCard,miniCalendar,labView,dailyTaskResults,renderNoteCards,routineChecklistEditorItem,renderRoutineResults,render};
})();
(() => {
const {cityPicker, cityName} = __mods.cities;
const {esc, icon} = __mods.views;
const {dailyTools, durationLabel, localIranDates, verifiedPrayers, focusBeforeEvent} = __mods.day_tools;
/** Time.ir read-only daily briefing. Data is validated in the native backend. */



const iranDate = () => { const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()); return ['year', 'month', 'day'].map(k => p.find(v => v.type === k)?.value).join('-'); };
const iranClock = () => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date());
const labels = [['azan_morning', 'Fajr', 'اذان صبح'], ['sunrise', 'Sunrise', 'طلوع خورشید'], ['azan_noon', 'Dhuhr', 'اذان ظهر'], ['sunset', 'Sunset', 'غروب خورشید'], ['azan_night', 'Maghrib', 'اذان مغرب'], ['mid_night', 'Religious midnight', 'نیمه‌شب شرعی']];
/** Current-month verified occasions; never treat absent data as no events. */
function occasionRadar(data, reference = iranDate()) {
    if (data?.date !== reference || !Array.isArray(data.upcoming))
        return [];
    const unique = new Map();
    for (const e of data.upcoming) {
        if (!e || typeof e.title !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(e.date) || e.date < reference || !/^\d{4}-\d{2}-\d{2}$/.test(e.jalali))
            continue;
        unique.set(e.date + '|' + e.title, e);
    }
    return [...unique.values()].sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
}
function daysUntil(date, reference) { return Math.round((Date.parse(date + 'T00:00:00Z') - Date.parse(reference + 'T00:00:00Z')) / 86400000); }
function occasionRow(e, lang, reference) { const fa = lang === 'fa', n = daysUntil(e.date, reference); return `<article class="occasion-row"><span class="occasion-date"><b>${esc(e.jalali.slice(8))}</b><small>${n === 0 ? (fa ? 'امروز' : 'Today') : fa ? `${n.toLocaleString('fa-IR')} روز` : `${n}d`}</small></span><div><strong dir="rtl">${esc(e.title)}</strong><small>${esc(e.jalali)} · ${e.holiday ? (fa ? 'تعطیل رسمی' : 'Official holiday') : (fa ? 'مناسبت' : 'Occasion')}</small></div><button type="button" data-action="occasion-calendar" data-date="${esc(e.date)}" title="${fa ? 'تقویم' : 'Open date'}">${icon('calendar', 15)}</button><button type="button" data-action="occasion-task" data-date="${esc(e.date)}" data-title="${esc(e.title)}" title="${fa ? 'افزودن کار' : 'Create task'}">${icon('plus', 15)}</button></article>`; }
function occasionDayView(data, date, lang) { const events = occasionRadar(data).filter(e => e.date === date); return events.length ? `<section class="occasion-radar"><strong>${lang === 'fa' ? 'مناسبت‌های تاریخ انتخابی' : 'Occasions on selected date'}</strong>${events.map(e => occasionRow(e, lang, iranDate())).join('')}</section>` : ''; }
function radarView(data, lang) { const events = occasionRadar(data); if (!events.length)
    return ''; const fa = lang === 'fa', holiday = events.find(e => e.holiday); return `<details class="occasion-radar"><summary><strong>${fa ? 'رادار مناسبت‌ها' : 'Occasion radar'}</strong><span>${events.length} ${fa ? 'مناسبت' : 'events'}</span></summary>${holiday ? `<div class="occasion-holiday">${fa ? 'تعطیلی رسمی بعدی' : 'Next listed official holiday'} · ${esc(holiday.jalali)} · ${daysUntil(holiday.date, iranDate())} ${fa ? 'روز' : 'days'}</div>` : ''}<small>${fa ? 'فقط مناسبت‌های باقی‌مانده همین ماه' : 'Remaining occasions in this month only'}</small>${events.map(e => occasionRow(e, lang, iranDate())).join('')}</details>`; }
/** Reject stale or wrong-city responses even if a previous request finishes late. */
function currentBriefing(data, cityId, day = iranDate()) {
    return data?.date === day && data.source === 'https://www.time.ir/' && String(data.city_id ?? 234) === cityId && (data.city_id !== undefined || data.city === 'قم') ? data : null;
}
function briefingView(data, lang, loading = false, failed = false, error = "", cityId = "234") {
    const fa = lang === 'fa', tr = (en, ps) => fa ? ps : en;
    const v = currentBriefing(data, cityId);
    const now = iranClock();
    const tools = dailyTools(v);
    const future = new Set(verifiedPrayers(v).filter(p => p.at.getTime() > Date.now()).map(p => String(p.key)));
    const local = localIranDates();
    const focus = focusBeforeEvent(v);
    return `<section class="iran-briefing" aria-label="${tr('Iran daily briefing', 'گزارش روز ایران')}"><header><span class="brief-symbol">${icon('sun', 23)}</span><div><small>${tr('IRAN DAILY', 'گزارش روز') + ' · ' + esc(cityName(cityId))}</small><strong>${tr('Today in Iran', 'امروز در ایران')}</strong></div><button type="button" class="icon-button" data-action="refresh-briefing" title="${tr('Refresh from Time.ir', 'به‌روزرسانی از تایم')}">${icon('reset', 17)}</button></header><details><summary>${tr("Change city", "تغییر شهر")} · ${esc(cityName(cityId))}</summary>${cityPicker(cityId, fa)}</details><div class="iran-clock"><span>${tr('Iran time', 'ساعت ایران')}</span><strong dir="ltr" data-iran-clock>${now}</strong></div>${v ? `<div class="iran-dates">${[[tr('Solar Hijri', 'شمسی'), v.jalali], [tr('Gregorian', 'میلادی'), v.date], [tr('Lunar Hijri', 'قمری'), v.hijri]].map(([label, date]) => `<div><small>${label}</small><b dir="ltr">${esc(date || '—')}</b></div>`).join('')}</div><div class="iran-meta"><span>${esc(v.weekday || '')}</span><span>${esc(v.sign || '')}</span>${v.events?.some(e => e.holiday) ? `<span>${tr('Official holiday', 'تعطیل رسمی')}</span>` : ''}</div>${tools.next || tools.daylight !== null ? `<div class="day-tools"><div><small>${tr('Next city event', 'زمان بعدی شهر')}</small><strong data-prayer-countdown>${tools.next ? `${fa ? tools.next.fa : tools.next.en} · ${durationLabel(tools.minutes, lang)}` : tr('All listed times passed', 'همه اوقات امروز گذشته‌اند')}</strong></div>${tools.daylight !== null ? `<div><small>${tr('Daylight today', 'طول روز')}</small><strong>${durationLabel(tools.daylight, lang)}</strong></div>` : ''}</div>` : ''}${v.prayers ? `<div class="prayer-grid">${labels.map(([key, en, ps]) => `<div data-prayer-key="${key}" class="${tools.next?.key === key ? 'next' : ''}"><span>${fa ? ps : en}</span><b dir="ltr">${esc(v.prayers[key])}</b>${future.has(key) ? `<button class="prayer-reminder" type="button" data-action="prayer-reminder" data-prayer="${key}">${tr('Remind me', 'یادآوری')}</button>` : ''}</div>`).join('')}</div>` : `<p class="brief-warning">${tr('Verified times for the selected city are unavailable. No other city is substituted.', 'اوقات تأییدشده شهر انتخابی در دسترس نیست؛ شهر دیگری جایگزین نمی‌شود.')}</p>`}<div class="iran-events"><strong>${tr('Today’s occasions', 'مناسبت‌های امروز')}</strong>${v.events === null ? `<p>${tr('Occasion data unavailable', 'مناسبت‌ها در دسترس نیستند')}</p>` : v.events.length ? v.events.map(e => `<p dir="rtl">${e.holiday ? '◆ ' : ''}${esc(e.title)}</p>`).join('') : `<p>${tr('No listed occasion today', 'امروز مناسبتی ثبت نشده است')}</p>`}</div>` : `<div class="iran-dates"><div><small>${tr('Solar Hijri · local', 'شمسی · محلی')}</small><b dir="ltr">${local.solar}</b></div><div><small>${tr('Gregorian · local', 'میلادی · محلی')}</small><b dir="ltr">${local.gregorian}</b></div></div><p class="brief-warning">${loading ? tr('Fetching the official calendar…', 'دریافت تقویم ایران…') : failed ? tr('Could not reach Time.ir. Refresh when online.', 'دسترسی به تایم ممکن نیست؛ پس از اتصال به‌روز کنید.') : tr('Open or refresh to fetch verified dates and prayer times.', 'برای دریافت تاریخ و اوقات شرعی به‌روزرسانی کنید.')}</p>`}<div class="day-actions">${focus ? `<button type="button" data-action="focus-before-prayer" data-focus-before>${icon('focus', 15)} ${tr(`Focus ${focus}m before next event`, `تمرکز ${focus} دقیقه تا زمان بعدی`)}</button>` : ''}<button type="button" data-action="briefing-journal">${icon('notes', 15)} ${tr('Journal from today', 'روزنگار امروز')}</button><button type="button" data-action="copy-briefing">${icon('list', 15)} ${tr('Copy briefing', 'کپی گزارش')}</button></div>${radarView(v, lang)}<div class="day-actions">${v?.prayers && future.size ? `<button type="button" data-action="batch-prayer-reminders">${icon('bell', 15)} ${tr('Add remaining prayer reminders', 'افزودن یادآوری اذان‌های باقی‌مانده')}</button>` : ''}<button type="button" data-action="import-iran-page">${icon('archive', 15)} ${tr('Import saved Time.ir page', 'ورود صفحه ذخیره‌شده تایم')}</button><input type="file" id="iran-page-file" accept=".html,.htm,text/html" hidden/><button type="button" data-action="copy-iran-diagnostics">${icon('list', 15)} ${tr('Copy diagnostics', 'کپی جزئیات اتصال')}</button></div>${v?.attempts?.length || error ? `<details class="brief-diagnostics"><summary>${tr('Connection details', 'جزئیات اتصال')}</summary>${(v?.attempts || []).map(a => `<p><b>${esc(a.route)} · ${a.ok ? tr('verified', 'تأیید شد') : tr('incomplete', 'ناموفق')} · ${Math.round(a.ms / 1000)}s</b>${a.detail ? `<small>${esc(a.detail)}</small>` : ''}</p>`).join('')}${error ? `<p>${esc(error)}</p>` : ''}${v?.cached_prayers ? `<p>${tr('Using verified same-day cached times', 'استفاده از اوقات تأییدشده امروز در کش')}</p>` : ''}<button type="button" data-action="open-settings">${tr('Network settings', 'تنظیمات شبکه')}</button></details>` : ''}<footer><span>${loading ? tr('Updating…', 'در حال به‌روزرسانی…') : (v?.offline || failed && v) ? tr('Today’s offline cache', 'کش امروز · آفلاین') : v?.imported ? tr('Imported same-day page', 'صفحه ذخیره‌شده امروز') : v?.cached ? tr('Today’s cached data', 'کش امروز') : v ? tr('Retrieved today', 'دریافت شده امروز') : tr('No current data', 'بدون داده امروز')}</span><button type="button" data-action="open-url" data-url="https://www.time.ir/">Time.ir ${icon('external', 12)}</button></footer></section>`;
}
/** Local answers about verified briefing data: no invented or remote AI timings. */
function briefingAnswer(query, data, lang) {
    const normalized = query.toLowerCase().replace(/[يى]/g, 'ی').replace(/ك/g, 'ک');
    if (!/\b(qom|prayer times?|azan|adhan|iran time|iran calendar|iran briefing|fajr|maghrib)\b|اوقات شرعی|اذان|ساعت ایران|تقویم ایران|مناسبت امروز/.test(normalized))
        return null;
    const fa = lang === 'fa' || /[\u0600-\u06ff]/.test(query), v = data?.date === iranDate() && (data.city_id !== undefined || data.city === 'قم') ? data : null;
    if (!v)
        return fa ? 'گزارش تأییدشده امروز در دسترس نیست؛ بخش گزارش ایران را به‌روز کنید.' : 'Today’s verified Iran briefing is unavailable. Refresh the Iran briefing card.';
    if (/\bqom\b|قم/.test(normalized) && v.city_id !== undefined && v.city_id !== 234)
        return fa ? `شهر انتخابی ${v.city} است؛ برای اوقات قم ابتدا شهر را تغییر دهید.` : `Selected city is ${v.city}. Select Qom before asking for its times.`;
    const tools = dailyTools(v);
    if (/\b(next|until|remaining)\b|بعدی|مانده/.test(normalized))
        return tools.next ? (fa ? `${tools.next.fa} ${v.city} ساعت ${tools.next.time}؛ ${durationLabel(tools.minutes, 'fa')} مانده.` : `Next ${v.city} event: ${tools.next.en} at ${tools.next.time} Iran time, in ${durationLabel(tools.minutes, lang)}.`) : (fa ? 'زمان بعدی تأییدشده امروز در دسترس نیست.' : 'No later verified selected-city event is available today.');
    const date = fa ? `امروز ${v.jalali}، ساعت ایران ${iranClock()}.` : `Iran: ${v.jalali} (Solar Hijri), ${v.date} (Gregorian), ${v.hijri} (Lunar Hijri); time ${iranClock()}.`;
    const times = v.prayers ? labels.map(([key, en, ps]) => `${fa ? ps : en}: ${v.prayers[key]}`).join(' · ') : fa ? 'اوقات شرعی تأییدشده شهر انتخابی در دسترس نیست.' : 'Verified selected-city prayer times are unavailable.';
    const events = v.events === null ? '' : v.events.map(e => e.title).join('، ');
    return `${date} · ${v.city}\n${times}${events ? '\n' + events : ''}\nTime.ir`;
}

__mods.briefing = {iranDate,iranClock,occasionRadar,occasionDayView,currentBriefing,briefingView,briefingAnswer};
})();
(() => {
const {backend} = __mods.backend;
const {icon, esc, categories, t} = __mods.views;


const safeUrl = (x) => { try {
    const u = new URL(x);
    return ['https:', 'http:'].includes(u.protocol) ? u.toString() : '';
}
catch {
    return '';
} };
function sanitizedHTML(raw) {
    const root = document.createElement('div');
    root.innerHTML = raw;
    const allowed = new Set(['P', 'BR', 'STRONG', 'B', 'EM', 'I', 'U', 'S', 'MARK', 'H1', 'H2', 'H3', 'UL', 'OL', 'LI', 'BLOCKQUOTE', 'PRE', 'CODE', 'A', 'DIV', 'SPAN', 'HR']);
    const blocked = new Set(['SCRIPT', 'STYLE', 'IFRAME', 'OBJECT', 'EMBED', 'SVG', 'FORM', 'VIDEO', 'AUDIO', 'IMG', 'META', 'LINK']);
    function walk(parent) {
        for (const child of Array.from(parent.children)) {
            if (blocked.has(child.tagName)) {
                child.remove();
                continue;
            }
            if (!allowed.has(child.tagName)) {
                child.replaceWith(document.createTextNode(child.textContent || ''));
                continue;
            }
            for (const a of Array.from(child.attributes)) {
                if (a.name === 'href' && child.tagName === 'A') {
                    const ok = safeUrl(a.value);
                    if (ok) {
                        child.setAttribute('href', ok);
                        child.setAttribute('rel', 'noreferrer noopener');
                    }
                    else {
                        child.removeAttribute('href');
                    }
                }
                else if (a.name === 'style' && child.tagName === 'SPAN') {
                    const value = a.value;
                    if (/^\s*background-color:\s*(#[\da-fA-F]{3,8}|rgb\([\d\s,.%]+\))\s*;?\s*$/.test(value)) { }
                    else
                        child.removeAttribute('style');
                }
                else
                    child.removeAttribute(a.name);
            }
            walk(child);
        }
    }
    walk(root);
    return root.innerHTML;
}
function inlineMd(s) {
    return esc(s)
        .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_match, name, url) => `<a href="${esc(url)}" target="_blank" rel="noreferrer noopener">${name}</a>`)
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*]+)\*/g, '<em>$1</em>')
        .replace(/`([^`]+)`/g, '<code>$1</code>');
}
function fromMarkdown(source) {
    const lines = source.split(/\r?\n/);
    let html = '';
    let list = '';
    function close() { if (list) {
        html += `</${list}>`;
        list = '';
    } }
    for (const line of lines) {
        if (/^\s*[-*] /.test(line)) {
            if (list !== 'ul') {
                close();
                html += '<ul>';
                list = 'ul';
            }
            html += `<li>${inlineMd(line.replace(/^\s*[-*] /, ''))}</li>`;
            continue;
        }
        if (/^\s*\d+\. /.test(line)) {
            if (list !== 'ol') {
                close();
                html += '<ol>';
                list = 'ol';
            }
            html += `<li>${inlineMd(line.replace(/^\s*\d+\. /, ''))}</li>`;
            continue;
        }
        close();
        if (/^### /.test(line))
            html += `<h3>${inlineMd(line.slice(4))}</h3>`;
        else if (/^## /.test(line))
            html += `<h2>${inlineMd(line.slice(3))}</h2>`;
        else if (/^# /.test(line))
            html += `<h1>${inlineMd(line.slice(2))}</h1>`;
        else if (/^> /.test(line))
            html += `<blockquote>${inlineMd(line.slice(2))}</blockquote>`;
        else if (line.trim())
            html += `<p>${inlineMd(line)}</p>`;
        else
            html += '<p><br></p>';
    }
    close();
    return sanitizedHTML(html);
}
function toMarkdown(html) {
    const root = document.createElement('div');
    root.innerHTML = sanitizedHTML(html);
    function translate(node) {
        if (node.nodeType === Node.TEXT_NODE)
            return node.textContent || '';
        if (!(node instanceof HTMLElement))
            return '';
        const content = Array.from(node.childNodes).map(translate).join('');
        switch (node.tagName) {
            case 'H1': return '# ' + content + '\n\n';
            case 'H2': return '## ' + content + '\n\n';
            case 'H3': return '### ' + content + '\n\n';
            case 'P':
            case 'DIV': return content + '\n\n';
            case 'BR': return '\n';
            case 'B':
            case 'STRONG': return `**${content}**`;
            case 'EM':
            case 'I': return `*${content}*`;
            case 'CODE': return '`' + content + '`';
            case 'A': return `[${content}](${node.getAttribute('href') || ''})`;
            case 'LI': return '- ' + content + '\n';
            case 'UL':
            case 'OL': return content + '\n';
            case 'BLOCKQUOTE': return '> ' + content + '\n\n';
            default: return content;
        }
    }
    return Array.from(root.childNodes).map(translate).join('').replace(/\n{3,}/g, '\n\n').trim();
}
function editorView(note, s, snapshot) {
    const tr = (en, fa) => s.language === 'fa' ? fa : en;
    return `<section class="editor-screen" id="note-editor" aria-label="Note editor">
   <div class="editor-header"><button class="icon-button editor-back" data-action="close-note" title="${tr('Back', 'بازگشت')}">${icon('chevronLeft', 20)}</button><div class="editor-head-center"><span class="eyebrow">${tr('YOUR THOUGHTS, SAFE HERE', 'اینجا فکرهایت امن هستند')}</span><strong>${tr('Editor', 'ویرایشگر')}</strong></div><div class="editor-actions"><span class="save-indicator" id="editor-save-indicator">${tr('Saved', 'ذخیره شد')}</span><button class="icon-button" data-action="export-note" title="${tr('Export Markdown', 'خروجی مارک‌داون')}">${icon('download', 19)}</button><button class="icon-button" data-action="delete-note" title="${tr('Delete note', 'حذف یادداشت')}">${icon('trash', 18)}</button></div></div>
   <div class="editor-properties"><div class="property-tag">${icon('notes', 16)} <select id="note-category">${categories(snapshot).map(c => `<option ${note.category === c ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div><button class="editor-mode-toggle" data-action="toggle-markdown" id="markdown-toggle">${icon('command', 15)} Markdown</button></div>
   <input id="note-title" class="note-title-input" placeholder="${t('title', s)}…" maxlength="250" value="${esc(note.title)}"/>
   <div class="editor-tool-strip"><button class="format-button" data-format="bold" title="${tr('Bold (Ctrl+B)', 'پررنگ')}">${icon('bold', 18)}</button><button class="format-button" data-format="italic" title="${tr('Italic (Ctrl+I)', 'مورب')}">${icon('italic', 18)}</button><button class="format-button" data-format="underline" title="${tr('Underline', 'زیرخط')}">${icon('underline', 17)}</button><span class="strip-divider"></span><button class="format-button" data-format="formatBlock" data-value="h2" title="${tr('Heading', 'عنوان')}">${icon('heading', 18)}</button><button class="format-button" data-format="insertUnorderedList" title="${tr('List', 'فهرست')}">${icon('list', 18)}</button><button class="format-button" data-format="hiliteColor" data-value="#ad9cff" title="${tr('Highlight', 'برجسته‌سازی')}">${icon('highlight', 18)}</button><button class="format-button" data-format="link" title="${tr('Link (Ctrl+K)', 'پیوند')}">${icon('link', 18)}</button><button class="format-button" data-format="insertOrderedList" title="${tr('Numbered list', 'فهرست شماره‌دار')}">1.</button><button class="format-button" data-format="formatBlock" data-value="blockquote" title="${tr('Quote', 'نقل‌قول')}">❝</button><button class="format-button" data-format="formatBlock" data-value="pre" title="${tr('Code block', 'قطعه کد')}">&lt;/&gt;</button><button class="format-button" data-format="undo" title="${tr('Undo', 'واگرد')}">${icon('reset', 17)}</button><button class="format-button" data-format="redo" title="${tr('Redo', 'بازانجام')}">${icon('arrow', 17)}</button></div>
   <div class="editor-body-scroll" dir="auto"><div class="editor-prose" id="rich-editor" contenteditable="true" spellcheck="true" data-placeholder="${esc(t('editorPlaceholder', s))}"></div><textarea class="markdown-source hidden" id="markdown-editor" spellcheck="false" placeholder="# Markdown"></textarea><div class="note-links" id="note-links"></div></div>
   <div class="selection-bubble" id="selection-bubble" hidden><button class="format-button" data-format="bold">${icon('bold', 15)}</button><button class="format-button" data-format="italic">${icon('italic', 15)}</button><button class="format-button" data-format="hiliteColor" data-value="#ad9cff">${icon('highlight', 15)}</button><button class="format-button" data-format="link">${icon('link', 15)}</button></div>
   <div class="link-flyout hidden" id="link-flyout"><span>${tr('Add a URL', 'افزودن پیوند')}</span><input id="link-input" type="url" placeholder="https://example.com"/><button data-action="apply-link" class="primary-button">${icon('check', 16)}</button><button data-action="cancel-link" class="icon-button">${icon('x', 16)}</button></div>
   <div class="editor-footer"><span>${icon('sparkles', 16)} ${tr('Every thought deserves a place.', 'هر اندیشه‌ای شایستهٔ ثبت است.')}</span><span><kbd>Ctrl</kbd> + <kbd>S</kbd> to save</span></div>
 </section>`;
}
let sourceMode = false;
let pending;
let savedRange = null;
let currentNote = null;
let parentSnapshot = null;
let parentUI = null;
let saveQueue = Promise.resolve();
let generation = 0;
let onChange = () => { };
function setupEditor(snapshot, s, changed) {
    const note = s.editingNote;
    generation++;
    currentNote = { ...note };
    parentSnapshot = snapshot;
    parentUI = s;
    onChange = changed;
    sourceMode = false;
    const content = document.querySelector('#rich-editor');
    const source = document.querySelector('#markdown-editor');
    content.innerHTML = note.body_format === 'markdown' ? fromMarkdown(note.body) : sanitizedHTML(note.body);
    source.value = toMarkdown(content.innerHTML);
    refreshLinks();
    const title = document.querySelector('#note-title');
    const cat = document.querySelector('#note-category');
    const schedule = () => { const badge = document.querySelector('#editor-save-indicator'); if (badge)
        badge.textContent = s.language === 'fa' ? 'در حال ویرایش…' : 'Editing…'; window.clearTimeout(pending); pending = window.setTimeout(() => { void flushEditor(); }, 650); };
    content.addEventListener('input', schedule);
    source.addEventListener('input', schedule);
    title.addEventListener('input', schedule);
    cat.addEventListener('change', schedule);
    content.addEventListener('paste', event => { event.preventDefault(); const plain = event.clipboardData?.getData('text/plain') || ''; document.execCommand('insertText', false, plain); });
    const showBubble = () => {
        const bubble = document.querySelector('#selection-bubble');
        if (sourceMode) {
            bubble.hidden = true;
            return;
        }
        const sel = window.getSelection();
        if (!sel || sel.isCollapsed || !content.contains(sel.anchorNode)) {
            bubble.hidden = true;
            return;
        }
        const rect = sel.getRangeAt(0).getBoundingClientRect();
        const host = document.querySelector('#note-editor');
        const bounds = host.getBoundingClientRect();
        bubble.hidden = false;
        bubble.style.left = Math.max(15, Math.min(bounds.width - 180, rect.left - bounds.left + rect.width / 2 - 88)) + 'px';
        bubble.style.top = Math.max(55, rect.top - bounds.top - 48) + 'px';
    };
    content.addEventListener('mouseup', () => window.setTimeout(showBubble, 10));
    content.addEventListener('keyup', () => window.setTimeout(showBubble, 10));
    document.querySelectorAll('[data-format]').forEach(button => {
        button.addEventListener('mousedown', e => e.preventDefault());
        button.addEventListener('click', () => {
            if (sourceMode)
                return;
            const fmt = button.dataset.format || 'bold';
            if (fmt === 'link') {
                const selection = window.getSelection();
                if (selection && !selection.isCollapsed)
                    savedRange = selection.getRangeAt(0).cloneRange();
                document.querySelector('#link-flyout')?.classList.remove('hidden');
                document.querySelector('#link-input')?.focus();
                return;
            }
            content.focus();
            document.execCommand(fmt, false, button.dataset.value || undefined);
            schedule();
            document.querySelector('#selection-bubble').hidden = true;
        });
    });
    const flyout = document.querySelector('#link-input');
    flyout?.addEventListener('keydown', e => { if (e.key === 'Enter') {
        e.preventDefault();
        applyLink();
    } });
}
function refreshLinks() {
    const links = document.querySelector('#note-links');
    if (!links)
        return;
    const text = document.querySelector('#rich-editor')?.textContent || '';
    const matches = Array.from(new Set(text.match(/https?:\/\/[^\s<>()]+/gi) || [])).slice(0, 5);
    if (!matches.length) {
        links.innerHTML = '';
        return;
    }
    links.innerHTML = `<div class="link-previews-header">${icon('link', 15)} LINKS IN THIS NOTE</div>${matches.map(x => { const safe = safeUrl(x); if (!safe)
        return ''; const host = new URL(safe).hostname; return `<button class="link-preview-card" data-action="open-url" data-url="${esc(safe)}"><span class="link-favicon">${icon('globe', 18)}</span><span><strong>${esc(host)}</strong><small>${esc(safe).slice(0, 95)}</small></span>${icon('external', 16)}</button>`; }).join('')}`;
}
function flushEditor() {
    window.clearTimeout(pending);
    const requested = generation;
    const job = saveQueue.then(() => { if (requested === generation)
        return saveEditorNow(); });
    saveQueue = job.catch(() => { });
    return job;
}
async function saveEditorNow() {
    if (!currentNote || !parentSnapshot)
        return;
    const root = document.querySelector('#note-editor');
    if (!root)
        return;
    const session = generation;
    const rich = document.querySelector('#rich-editor');
    const source = document.querySelector('#markdown-editor');
    currentNote = { ...currentNote, title: document.querySelector('#note-title').value,
        category: document.querySelector('#note-category').value,
        body: sourceMode ? source.value : sanitizedHTML(rich.innerHTML), body_format: sourceMode ? 'markdown' : 'html' };
    try {
        const saved = await backend.saveNote(currentNote);
        if (session !== generation || !document.querySelector('#note-editor'))
            return;
        currentNote = saved;
        if (parentUI)
            parentUI.editingNote = { ...saved };
        parentSnapshot.notes = parentSnapshot.notes.filter(n => n.id !== saved.id);
        parentSnapshot.notes.unshift(saved);
        onChange();
        refreshLinks();
        const badge = document.querySelector('#editor-save-indicator');
        if (badge)
            badge.textContent = parentUI?.language === 'fa' ? 'ذخیره شد ✓' : 'Saved ✓';
    }
    catch (err) {
        const badge = document.querySelector('#editor-save-indicator');
        if (badge)
            badge.textContent = parentUI?.language === 'fa' ? 'خطا در ذخیره' : 'Save failed';
        console.error(err);
    }
}
async function leaveEditor() { await flushEditor(); currentNote = null; parentSnapshot = null; parentUI = null; generation++; }
function toggleMarkdown() {
    const rich = document.querySelector('#rich-editor');
    const source = document.querySelector('#markdown-editor');
    if (sourceMode) {
        rich.innerHTML = fromMarkdown(source.value);
        rich.classList.remove('hidden');
        source.classList.add('hidden');
        sourceMode = false;
    }
    else {
        source.value = toMarkdown(rich.innerHTML);
        rich.classList.add('hidden');
        source.classList.remove('hidden');
        sourceMode = true;
    }
    document.querySelector('#markdown-toggle')?.classList.toggle('is-active', sourceMode);
    window.clearTimeout(pending);
    pending = window.setTimeout(() => void flushEditor(), 400);
}
function applyLink() {
    const url = safeUrl(document.querySelector('#link-input').value.trim());
    if (!url)
        return;
    const rich = document.querySelector('#rich-editor');
    rich.focus();
    if (savedRange) {
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(savedRange);
    }
    document.execCommand('createLink', false, url);
    document.querySelector('#link-flyout')?.classList.add('hidden');
    savedRange = null;
    window.clearTimeout(pending);
    pending = window.setTimeout(() => void flushEditor(), 400);
}
function cancelLink() { document.querySelector('#link-flyout')?.classList.add('hidden'); savedRange = null; }
function downloadNote() {
    const title = document.querySelector('#note-title')?.value || 'Untitled';
    const body = sourceMode ? document.querySelector('#markdown-editor').value : toMarkdown(document.querySelector('#rich-editor').innerHTML);
    const blob = new Blob([`# ${title}\n\n${body}\n`], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = (title.trim() || 'note').replace(/[\\/:*?"<>|]/g, '_').slice(0, 90) + '.md';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

__mods.editor = {sanitizedHTML,fromMarkdown,toMarkdown,editorView,setupEditor,flushEditor,leaveEditor,toggleMarkdown,applyLink,cancelLink,downloadNote};
})();
(() => {
const {shiftDay, scheduledRoots} = __mods.routines;

function normalized(s) {
    return s.toLocaleLowerCase().replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[\u200c\u064b-\u065f]/g, ' ').replace(/\s+/g, ' ').trim();
}
const isFa = (s) => /[\u0600-\u06ff]/.test(s);
function listItems(r, snapshot, seen = new Set(), depth = 0) {
    if (seen.has(r.id) || depth > 3)
        return [];
    const visited = new Set(seen);
    visited.add(r.id);
    const items = snapshot.routine_items.filter(x => x.routine_id === r.id).sort((a, b) => a.position - b.position);
    return items.flatMap(i => {
        const child = i.linked_routine_id ? snapshot.routines.find(x => x.id === i.linked_routine_id) : undefined;
        return [`${'  '.repeat(depth + i.depth)}• ${i.title}${i.details ? ` — ${i.details}` : ''}`, ...(child ? listItems(child, snapshot, visited, depth + 1) : [])];
    });
}
/** Return null when the assistant should use a real AI model. */
function localPlanAnswer(text, snapshot, day) {
    const q = normalized(text);
    const fa = isFa(text);
    const named = snapshot.routines.filter(r => r.title.length > 2 && q.includes(normalized(r.title)));
    if (named.length === 1 && /\b(routine|checklist|steps|details|inside|what|show|plan)\b|روتین|چک|برنامه|جزئیات|مرحله|موارد/.test(q)) {
        const r = named[0];
        const items = listItems(r, snapshot);
        return `${r.title}${r.details ? `: ${r.details}` : ''}\n${items.length ? items.join('\n') : (fa ? 'هنوز چک‌لیستی ندارد.' : 'No checklist items yet.')}`;
    }
    const overdue = /\b(overdue|late tasks|missed tasks|backlog)\b|عقب افتاده|عقب‌افتاده|معوق|دیرکرد/.test(q);
    if (overdue) {
        const list = snapshot.tasks.filter(t => !t.done && t.recurrence === 'none' && t.due_date < day).sort((a, b) => a.due_date.localeCompare(b.due_date));
        return list.length ? (fa ? `${list.length} کار عقب‌افتاده:\n` : `${list.length} overdue tasks:\n`) + list.slice(0, 15).map(t => `• ${t.title} (${t.due_date})`).join('\n') + (list.length > 15 ? (fa ? '\nو موارد بیشتر…' : '\nand more…') : '') : (fa ? 'هیچ کار عقب‌افتاده‌ای نداری.' : 'No overdue tasks.');
    }
    if (/\b(show|list|view|display|my|all)\s+(?:the\s+)?routines?\b|نمایش روتین|لیست روتین|روتین های من|روتین‌های من/.test(q)) {
        const routines = snapshot.routines;
        return routines.length ? (fa ? `${routines.length} روتین:\n` : `${routines.length} saved routines:\n`) + routines.slice(0, 18).map(r => `• ${r.title}${r.details ? ` — ${r.details.slice(0, 90)}` : ''}`).join('\n') + (routines.length > 18 ? '\n…' : '') : (fa ? 'هنوز روتینی ساخته نشده.' : 'No routines saved yet.');
    }
    const todayWords = /\b(today|daily agenda|this day|todays)\b|امروز|برنامه روز/.test(q);
    const tomorrowWords = /\b(tomorrow)\b|فردا/.test(q);
    const taskWords = /\b(tasks?|todos?|to.dos?|agenda|schedule|plan|remaining|left|priorities)\b|کارها|کارهای|وظیفه|کار |برنامه|فهرست/.test(q);
    const routineWords = /\b(routines?|habits?|checklists?)\b|روتین|عادت/.test(q);
    if ((todayWords || tomorrowWords) && (taskWords || routineWords)) {
        const date = tomorrowWords ? shiftDay(day, 1) : day;
        const tasks = snapshot.tasks.filter(t => t.due_date === date && !t.done).sort((a, b) => b.priority - a.priority || a.position - b.position);
        const routines = scheduledRoots(snapshot, date);
        const header = fa ? `${tomorrowWords ? 'فردا' : 'امروز'}: ${tasks.length} کار باقی‌مانده، ${routines.length} روتین.\n` : `${tomorrowWords ? 'Tomorrow' : 'Today'}: ${tasks.length} open tasks and ${routines.length} scheduled routines.\n`;
        const details = [...(routineWords && !taskWords ? [] : tasks.slice(0, 10).map(t => `• ${t.title}${t.due_time ? ` @${t.due_time}` : ''}`)), ...(taskWords && !routineWords ? [] : routines.slice(0, 10).map(r => `◦ ${r.title}${r.due_time ? ` @${r.due_time}` : ''}`))];
        return header + (details.length ? details.join('\n') : (fa ? 'موردی برای نمایش نیست.' : 'Nothing pending.'));
    }
    if (/\b(this week|next seven days|week ahead|weekly workload)\b|این هفته|هفت روز آینده|هفته آینده/.test(q)) {
        const days = Array.from({ length: 7 }, (_, i) => shiftDay(day, i));
        return (fa ? 'برنامهٔ هفت‌روزه:\n' : 'Next seven days:\n') + days.map(d => {
            const tasks = snapshot.tasks.filter(t => t.due_date === d && !t.done).length;
            const routines = scheduledRoots(snapshot, d).length;
            return `${d}: ${tasks} ${fa ? 'کار' : 'tasks'}, ${routines} ${fa ? 'روتین' : 'routines'}`;
        }).join('\n');
    }
    return null;
}

__mods.plan_answers = {localPlanAnswer};
})();
(() => {
const {backend, newTask, native} = __mods.backend;
const {esc, icon} = __mods.views;
const {routineDraft, occursOn} = __mods.routines;
const {briefingAnswer} = __mods.briefing;
const {localPlanAnswer} = __mods.plan_answers;
/** Rooz AI studio: opt-in provider routing, local lexical RAG and hands-free microphone workflow. */





let root;
let open = false;
let mode = 'chat';
let lang = 'en';
let data;
let onDataUpdate = async () => { };
let onNavigate = () => { };
let messages = [];
let aiStatus = { has_keys: {}, has_whisper: false, has_vosk: false, local_stt_ready: false, stt_model_path: null, local_tts_ready: false, local_tts_en_ready: false, local_tts_fa_ready: false, tts_model_path: '' };
let models = [];
let busy = false;
let showModels = false;
let error = '';
let info = '';
let flow = 'idle';
let draft = [];
let candidate = null;
let routineCandidate = null;
let draftKind = 'task';
let nativeSession = null;
let starting = false;
function releaseSession() { const id = nativeSession; nativeSession = null; if (id !== null)
    void backend.cancelNativeVoice(id).catch(() => { }); }
let finishing = false;
let recording = false;
let speaking = false;
let voiceTesting = false;
let level = 0;
let runID = 0;
let lastAsk = 0;
let lastCapture = null;
let speechWarned = false;
let correctionFlow = 'listening';
let routineDetailsPending = [];
let getBriefing = () => null;
function setBriefingProvider(provider) { getBriefing = provider; }
let taskCommandHandler = () => false;
function setTaskCommandHandler(handler) { taskCommandHandler = handler; }
const t = (en, fa) => lang === 'fa' ? fa : en;
const setting = (key, def = '') => data?.settings?.[key] ?? def;
function row(role, text) { messages.push({ role, text }); if (messages.length > 60)
    messages.splice(0, messages.length - 60); }
function aiIsOpen() { return open; }
function mountAssistant(container, snapshot, language, refresh, navigate) {
    root = container;
    data = snapshot;
    lang = language;
    onDataUpdate = refresh;
    onNavigate = navigate;
    if (open) {
        render();
    }
}
function markdown(text) {
    // Always escape untrusted model output before applying minimal inline formatting.
    return esc(text).replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\n/g, '<br>');
}
function button(name, title, body, selected = false) { return `<button type="button" data-ai-action="${name}" class="ai-tab ${selected ? 'selected' : ''}" aria-label="${title}">${body}</button>`; }
function voiceStatus() {
    return finishing ? t('Converting speech…', 'در حال تبدیل گفتار…') : starting ? t('Loading local voice model…', 'در حال بارگذاری مدل محلی…') : voiceTesting ? t('Testing microphone…', 'در حال آزمایش میکروفون…') : speaking ? t('Speaking…', 'در حال پاسخ صوتی…') : busy ? t('Understanding your words…', 'در حال تشخیص گفتار…') : recording ? t('Listening for speech…', 'منتظر شنیدن گفتار…') : lastCapture?.text ? t('Ready to review', 'آماده بررسی') : flow === 'wake' ? t('Say “help” to activate', 'برای شروع «help» بگویید') : flow === 'collect' ? t('Describe the task, then say “finish”', 'کار را توضیح دهید و سپس بگویید «finish»') : flow === 'confirm_add' || flow === 'confirm_add_routine' || flow === 'confirm_delete' || flow === 'confirm_complete' || flow === 'confirm_routine_details' ? t('Say “OK”, “wrong”, or “stop”', 'بگویید «تأیید»، «اشتباه» یا «توقف»') : t('Ready to start', 'آماده برای شروع');
}
function voiceDiagnostic() {
    if (!lastCapture)
        return `<span>${t('Test your mic to check accuracy and delay without calling AI.', 'میکروفون را بدون تماس با هوش مصنوعی آزمایش کنید.')}</span>`;
    const result = lastCapture;
    const recognized = result.text.trim();
    const hint = !recognized ? (result.peak_rms < 0.01 ? t('Very quiet input: check microphone gain and mute.', 'صدای ورودی ضعیف است؛ بلندی میکروفون و بی‌صدا نبودن آن را بررسی کنید.') : t('No reliable words detected. Try a quieter room or the sensitivity control.', 'گفتار قابل‌اعتماد شناسایی نشد؛ حساسیت را تنظیم کنید یا در محیط ساکت‌تر امتحان کنید.')) : result.confidence < 0.58 ? t('Uncertain recognition: check the text before acting.', 'تشخیص نامطمئن است؛ متن را قبل از هر عملی بررسی کنید.') : t('Ready for the next command.', 'آماده فرمان بعدی است.');
    return `<strong>${recognized ? t('What Rooz heard', 'متنی که روز شنید') : t('No words detected', 'کلمه‌ای شناسایی نشد')}</strong>${recognized ? `<input class="ai-transcript-correction" aria-label="${t('Correct recognized words', 'اصلاح متن تشخیص داده شده')}" value="${esc(recognized)}" maxlength="3000" spellcheck="true"/>` : ''}<small>${t('Confidence', 'اطمینان')}: ${Math.round(result.confidence * 100)}% · ${t('Capture', 'ضبط')}: ${(result.capture_ms / 1000).toFixed(1)}s · ${t('Finalize', 'نهایی‌سازی')}: ${(result.recognition_ms / 1000).toFixed(1)}s</small><span>${hint}</span>${recognized ? `<button type="button" data-ai-action="use-transcript">${t('Ask with corrected text', 'پرسش با متن اصلاح‌شده')}</button>` : ''}`;
}
function notices() {
    return `${error ? `<div class="ai-error" role="alert">${esc(error)}</div>` : ''}${info ? `<div class="ai-info">${esc(info)}</div>` : ''}`;
}
function render(force = false) {
    if (!open)
        return;
    const existing = root.querySelector('.ai-overlay');
    // Audio activity must never recreate the panel: it interrupts focus, animation,
    // live microphone UI and WebKit layout, and looks like an app refresh.
    if (existing && !force && existing.dataset.mode === mode) {
        const notice = existing.querySelector('.ai-notices');
        if (notice) {
            const markup = notices();
            if (notice.innerHTML !== markup)
                notice.innerHTML = markup;
        }
        if (mode === 'voice') {
            const heading = existing.querySelector('.ai-voice-stage h2');
            if (heading)
                heading.textContent = voiceStatus();
            const mic = existing.querySelector('.ai-mic-disc');
            mic?.classList.toggle('active', recording);
            mic?.style.setProperty('--mic-level', `${Math.round(level * 100)}%`);
            const control = existing.querySelector('.ai-voice-start');
            if (control) {
                const isRunning = starting || recording || voiceTesting || flow !== 'idle';
                const action = isRunning ? 'stop-voice' : 'start-voice';
                const label = isRunning ? t('Stop session', 'پایان گفتگو') : t('Start voice assistant', 'شروع دستیار صوتی');
                if (control.dataset.aiAction !== action) {
                    control.dataset.aiAction = action;
                    control.innerHTML = `${icon(isRunning ? 'x' : 'play', 17)} ${label}`;
                }
            }
            const recent = existing.querySelector('.ai-voice-recent');
            const markup = messages.slice(-3).map(m => `<p class="${m.role}">${markdown(m.text)}</p>`).join('');
            if (recent && recent.innerHTML !== markup)
                recent.innerHTML = markup;
            const diagnosis = existing.querySelector('.ai-voice-diagnostics');
            const diagnosticMarkup = voiceDiagnostic();
            if (diagnosis && !diagnosis.contains(document.activeElement) && diagnosis.innerHTML !== diagnosticMarkup)
                diagnosis.innerHTML = diagnosticMarkup;
            const testButton = existing.querySelector('.ai-voice-test');
            if (testButton)
                testButton.disabled = recording || speaking || voiceTesting || flow !== 'idle';
            const directButton = existing.querySelector('.ai-direct-command');
            if (directButton)
                directButton.disabled = recording || speaking || voiceTesting || flow !== 'idle';
            const speechButton = existing.querySelector('.ai-speech-toggle');
            if (speechButton) {
                const enabled = setting('ai_local_voice_reply', 'false') === 'true';
                speechButton.textContent = enabled ? t('Voice reply: ON', 'پاسخ صوتی: روشن') : t('Voice reply: OFF', 'پاسخ صوتی: خاموش');
                speechButton.setAttribute('aria-pressed', String(enabled));
            }
        }
        else if (mode === 'chat') {
            const msgs = existing.querySelector('.ai-messages');
            const markup = messages.length ? messages.map(m => `<div class="ai-bubble ${m.role}">${m.role === 'assistant' ? icon('sparkles', 15) : ''}<div>${markdown(m.text)}</div></div>`).join('') : '';
            if (msgs && markup && msgs.innerHTML !== markup) {
                msgs.innerHTML = markup;
                msgs.scrollTop = msgs.scrollHeight;
            }
            const input = existing.querySelector('#ai-chat-form textarea');
            const send = existing.querySelector('.ai-send');
            if (input)
                input.disabled = busy;
            if (send) {
                send.disabled = busy;
                send.innerHTML = busy ? '<span class="ai-spinner"></span>' : icon('arrow', 20);
            }
        }
        return;
    }
    existing?.remove();
    let content = '';
    if (mode === 'settings')
        content = renderSettings();
    else if (mode === 'voice')
        content = renderVoice();
    else
        content = renderChat();
    // A previously auto-scrolled dialog must never shift the fixed overlay.
    const shell = root.querySelector('.shell');
    if (shell)
        shell.scrollLeft = 0;
    root.querySelector('.shell')?.insertAdjacentHTML('beforeend', `<section class="ai-overlay" data-mode="${mode}" aria-label="Rooz AI Assistant"><div class="ai-panel">
  <header class="ai-top"><div class="ai-symbol">${icon('sparkles', 22)}</div><span><strong>Rooz <em>Intelligence</em></strong><small>${t('Local context · Your choice of AI', 'اطلاعات محلی · انتخاب هوش مصنوعی با شما')} · v0.5.8</small></span><button type="button" class="icon-button" data-ai-action="close" title="Close">${icon('x', 19)}</button></header>
  <div class="ai-tabs">${button('chat', 'Chat', icon('notes', 15) + ' ' + t('Chat', 'گفتگو'), mode === 'chat')}${button('voice', 'Voice', icon('volume', 15) + ' ' + t('Voice', 'صدا'), mode === 'voice')}${button('settings', 'Settings', icon('settings', 15) + ' ' + t('Settings', 'تنظیمات'), mode === 'settings')}</div>
  ${content}
  <div class="ai-notices">${notices()}</div>
 </div></section>`);
    const transcript = root.querySelector('.ai-messages');
    if (transcript)
        transcript.scrollTop = transcript.scrollHeight;
}
function renderChat() {
    return `<div class="ai-intro"><span class="eyebrow">${t('ASK • PLAN • REFLECT', 'پرسش • برنامه‌ریزی • مرور')}</span><h2>${t('Think with your day.', 'همراه هوشمند روزت.')}</h2><p>${t('Ask about your schedule or brainstorm using your notes. Only the question you explicitly approve is sent to an external provider.', 'از برنامه‌ها و یادداشت‌ها بپرسید. فقط پرسشی که صریحاً تأیید کنید به سرویس بیرونی ارسال می‌شود.')}</p><div class="ai-quick-prompts"><button type="button" data-ai-action="quick-ask" data-prompt="${t('What tasks today?', 'کارهای امروز')} ">${icon('checkCircle', 13)} ${t('Today', 'امروز')}</button><button type="button" data-ai-action="quick-ask" data-prompt="${t('Show overdue tasks', 'کارهای عقب افتاده')}">${icon('clock', 13)} ${t('Overdue', 'عقب‌افتاده')}</button><button type="button" data-ai-action="quick-ask" data-prompt="${t('Show my routines', 'نمایش روتین ها')}">${icon('routine', 13)} ${t('Routines', 'روتین‌ها')}</button><button type="button" data-ai-action="quick-ask" data-prompt="${t('Prayer times for selected city', 'اوقات شرعی شهر انتخابی')}">${icon('sun', 13)} ${t('Prayer times', 'اوقات شرعی')}</button><button type="button" data-ai-action="quick-ask" data-prompt="${t('This week', 'این هفته')}">${icon('calendar', 13)} ${t('Week', 'هفته')}</button></div></div>
 <div class="ai-messages" aria-live="polite">${messages.length ? messages.map(m => `<div class="ai-bubble ${m.role}">${m.role === 'assistant' ? icon('sparkles', 15) : ''}<div>${markdown(m.text)}</div></div>`).join('') : `<div class="ai-empty">${icon('flower', 28)}<strong>${t('What shall we tackle?', 'از کجا شروع کنیم؟')}</strong><small>${t('Try “What should I prioritize today?” or open Voice.', 'مثلاً «امروز روی چه چیزی تمرکز کنم؟»')}</small></div>`}</div>
 <form id="ai-chat-form" class="ai-chat-form"><textarea name="message" rows="2" maxlength="3000" placeholder="${t('Ask Rooz…', 'از روز بپرس…')}" required ${busy ? 'disabled' : ''}></textarea><button class="ai-send" type="submit" ${busy ? 'disabled' : ''}>${busy ? '<span class="ai-spinner"></span>' : icon('arrow', 20)}</button></form>
 <footer class="ai-footer">${icon('info', 13)} ${t('Check AI answers before acting. Nothing is edited by chat replies.', 'پاسخ هوش مصنوعی را بررسی کنید؛ گفتگو چیزی را بدون تأیید تغییر نمی‌دهد.')}</footer>`;
}
function renderVoice() {
    const status = voiceStatus();
    return `<div class="ai-voice-stage"><div class="ai-orbit orbit-a"></div><div class="ai-orbit orbit-b"></div><div class="ai-mic-disc ${recording ? 'active' : ''}" style="--mic-level:${Math.round(level * 100)}%">${icon('mic', 34)}</div>
 <span class="ai-voice-label">${t('VOICE COMPANION', 'همراه صوتی')}</span><h2>${status}</h2><p>${t('Local dictation · review text before sending', 'ضبط محلی · بررسی متن پیش از ارسال')}</p>
 <div class="ai-voice-languages" role="group" aria-label="Recognition language"><button type="button" data-ai-action="lang-en" class="${setting('ai_stt_language', 'fa') === 'en' ? 'selected' : ''}">English</button><button type="button" data-ai-action="lang-fa" class="${setting('ai_stt_language', 'fa') === 'fa' ? 'selected' : ''}">فارسی</button></div>
 <button class="primary-wide ai-voice-start" type="button" data-ai-action="${starting || recording || voiceTesting || flow !== 'idle' ? 'stop-voice' : 'start-voice'}">${starting || recording || voiceTesting || flow !== 'idle' ? icon('x', 16) + t('Stop session', 'پایان گفتگو') : icon('play', 17) + t('Start voice assistant', 'شروع دستیار صوتی')}</button>
 <button type="button" class="ai-direct-command" data-ai-action="direct-voice" ${recording || voiceTesting || flow !== 'idle' ? 'disabled' : ''}>${t('Dictate another sentence', 'ضبط یک جمله دیگر')}</button>
 <div class="ai-voice-tools"><button type="button" class="ai-voice-test" data-ai-action="test-voice" ${recording || voiceTesting || flow !== 'idle' ? 'disabled' : ''}>${icon('mic', 15)} ${t('Test microphone', 'آزمایش میکروفون')}</button></div>
 <div class="ai-voice-diagnostics" aria-live="polite">${voiceDiagnostic()}</div>
 <div class="ai-voice-commands"><strong>${t('Review every transcript', 'بررسی متن پیش از ارسال')}</strong><span>Local STT · no audio upload</span><span>${t('“Show routines” or “What tasks today?”', '«نمایش روتین‌ها»، «برنامه امروز»')}</span></div>
 </div><div class="ai-voice-recent">${messages.slice(-3).map(m => `<p class="${m.role}">${markdown(m.text)}</p>`).join('')}</div>`;
}
function renderSettings() {
    const provider = setting('ai_provider', 'openrouter');
    const policy = setting('ai_policy', 'free');
    const selected = setting('ai_model', 'auto');
    const select = (name, opts, value) => `<select name="${name}">${opts.map(([v, label]) => `<option value="${esc(v)}" ${v === value ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select>`;
    return `<form id="ai-settings-form" class="ai-settings-form"><div class="ai-settings-scroll">
 <div class="ai-setting-title">${icon('sparkles', 17)} <strong>${t('Model routing', 'انتخاب هوشمند مدل')}</strong></div>
 <div class="ai-setting-row"><label>${t('Provider', 'سرویس‌دهنده')}${select('ai_provider', [['auto', 'Auto · available key'], ['openrouter', 'OpenRouter'], ['groq', 'Groq'], ['nvidia', 'NVIDIA NIM']], provider)}</label><label>${t('Model policy', 'روش انتخاب')}${select('ai_policy', [['free', 'Verified free only'], ['cheap', 'Lowest published cost'], ['best', 'Largest known context']], policy)}</label></div>
 <div class="ai-setting-row"><label>${t('Model ID', 'مدل')}${select('ai_model', [['auto', 'Auto select'], ...models.map(m => [m.id, `${m.name.slice(0, 30)} ${m.free ? '· FREE' : m.output_price != null ? `· $${(m.output_price * 1e6).toFixed(3)}/1M` : '· price unknown'}`])], selected)}</label><button type="button" class="ai-discover" data-ai-action="models">${icon('search', 15)} ${t('Discover', 'جست‌وجوی مدل‌ها')}</button></div>
 <div class="ai-keys"><strong>${t('Provider API keys', 'کلیدهای API')}</strong><small>${t('Stored outside SQLite in a local 0600 file. Leave blank to keep existing key; clear with the remove control.', 'کلیدها در فایل محلی با دسترسی محدود نگهداری می‌شوند.')}</small>
 ${['openrouter', 'groq', 'nvidia'].map(p => `<label>${p.toUpperCase()} <span class="ai-key-status ${aiStatus.has_keys[p] ? 'ok' : ''}">${aiStatus.has_keys[p] ? t('Connected', 'متصل') : t('Not configured', 'تنظیم نشده')}</span><input type="password" autocomplete="off" name="key_${p}" placeholder="${t('Enter a new key', 'کلید جدید را وارد کنید')}"/><button type="button" class="ai-remove-key" data-ai-action="remove-key" data-provider="${p}" title="Remove saved key">${icon('x', 14)}</button></label>`).join('')}</div>
 <div class="ai-setting-title">${icon('globe', 17)} <strong>${t('Connection · V2Ray', 'اتصال · وی‌توری')}</strong></div>
 <label class="ai-checkbox"><input type="checkbox" name="ai_proxy_enabled" ${setting('ai_proxy_enabled') === 'true' ? 'checked' : ''}/> ${t('Use proxy for text-only AI requests', 'استفاده از پروکسی فقط برای درخواست‌های متنی هوش مصنوعی')}</label>
 <label class="ai-wide-field">${t('Proxy URL', 'نشانی پروکسی')}<input name="ai_proxy_url" value="${esc(setting('ai_proxy_url', 'socks5h://127.0.0.1:10808'))}" placeholder="socks5h://127.0.0.1:10808"/></label>
 <small class="ai-hint">${t('V2Ray common defaults: SOCKS 10808, HTTP 10809. Verify your local client ports.', 'پورت‌های رایج وی‌توری: SOCKS 10808 و HTTP 10809. پورت واقعی خود را بررسی کنید.')}</small>
 <div class="ai-setting-title">${icon('mic', 17)} <strong>${t('Fast offline speech · Vosk', 'تشخیص گفتار سریع و آفلاین · Vosk')}</strong></div>
 <small class="ai-hint">${aiStatus.local_stt_ready ? t('Vosk ready · Microphone audio stays local', 'ووسک آماده است · صدا فقط در رایانه پردازش می‌شود') : t('Run: bash scripts/setup-local-voice.sh english (or persian)', 'دستور نصب: bash scripts/setup-local-voice.sh english یا persian')}</small>
 <label class="ai-wide-field">${t('Recognition language (no automatic guessing)', 'زبان تشخیص گفتار؛ بدون تشخیص حدسی')}${select('ai_stt_language', [['en', 'English (fast, dedicated model)'], ['fa', 'فارسی (مدل مخصوص فارسی)']], setting('ai_stt_language', 'fa'))}</label>
 <label class="ai-wide-field">${t('Input source', 'ورودی میکروفون')}<input name="ai_input_source" list="rooz-mics" value="${esc(setting('ai_input_source', '@DEFAULT_SOURCE@'))}"/><datalist id="rooz-mics"><option value="@DEFAULT_SOURCE@"></option>${micSources.map(v => `<option value="${esc(v)}"></option>`).join('')}</datalist></label><label class="ai-wide-field">${t('Microphone sensitivity', 'حساسیت میکروفون')}${select('ai_voice_sensitivity', [['low', t('Low · noisy rooms', 'کم · محیط پرسر‌وصدا')], ['normal', t('Normal · recommended', 'معمولی · پیشنهادی')], ['high', t('High · quiet voices', 'زیاد · صدای آرام')]], setting('ai_voice_sensitivity', 'normal'))}</label>
 
 
 <small class="ai-hint">${t('Automatic cloud context and speech output are disabled. Local planner questions work offline.', 'ارسال خودکار اطلاعات به ابر و پاسخ صوتی غیرفعال است. پرسش‌های محلی آفلاین پاسخ داده می‌شوند.')}</small>
 </div><div class="ai-settings-actions"><button class="primary-button" type="submit">${icon('check', 16)} ${t('Save AI preferences', 'ذخیره تنظیمات')}</button></div></form>`;
}
let micSources = [];
async function openAssistant(voice = false) {
    if (!root)
        return;
    if (open && mode === (voice ? 'voice' : 'chat'))
        return;
    if (native)
        void backend.microphoneSources().then(x => { micSources = x; if (open && mode === 'settings') {
            const list = root.querySelector('#rooz-mics');
            if (list)
                list.innerHTML = '<option value="@DEFAULT_SOURCE@"></option>' + micSources.map(v => `<option value="${esc(v)}"></option>`).join('');
        } }).catch(() => { });
    if (open) {
        runID++;
        releaseSession();
        void backend.stopLocalSpeech();
        endCapture();
        flow = 'idle';
        voiceTesting = false;
        speaking = false;
    }
    open = true;
    mode = voice ? 'voice' : 'chat';
    error = '';
    info = '';
    // Display the panel immediately. Checking the host's Vosk/Piper binaries can
    // take noticeable time, especially on a cold AppImage start. Do not leave
    // the user staring at the underlying page while those probes run.
    render();
    const expectedMode = mode;
    const expectedRun = runID;
    try {
        const [status, history] = await Promise.all([
            backend.aiStatus(), messages.length ? Promise.resolve([]) : backend.aiHistory()
        ]);
        if (!open || mode !== expectedMode || runID !== expectedRun)
            return;
        aiStatus = status;
        if (!messages.length)
            messages = history.map((m) => ({ role: m.role, text: m.body }));
    }
    catch (e) {
        if (open && mode === expectedMode && runID === expectedRun)
            error = String(e);
    }
    if (!open || mode !== expectedMode || runID !== expectedRun)
        return;
    render(); // Opening the panel never starts a microphone.
}
function closeAssistant() { runID++; releaseSession(); void backend.stopLocalSpeech(); endCapture(); speaking = false; voiceTesting = false; flow = 'idle'; open = false; root.querySelector('.ai-overlay')?.remove(); }
function setError(e) { error = String(e instanceof Error ? e.message : e); info = ''; render(); }
async function saveSettings(form) {
    const fd = new FormData(form);
    busy = true;
    error = '';
    render();
    try {
        for (const key of ['ai_provider', 'ai_policy', 'ai_model', 'ai_proxy_url', 'ai_stt_language', 'ai_voice_sensitivity', 'ai_input_source']) {
            const val = String(fd.get(key) || '');
            await backend.saveSetting(key, val);
            data.settings[key] = val;
        }
        for (const key of ['ai_proxy_enabled', 'ai_rag_enabled', 'ai_local_voice_reply']) {
            const value = String(fd.get(key) === 'on');
            await backend.saveSetting(key, value);
            data.settings[key] = value;
        }
        for (const provider of ['openrouter', 'groq', 'nvidia']) {
            const key = String(fd.get('key_' + provider) || '').trim();
            if (key)
                await backend.aiSetKey(provider, key);
        }
        aiStatus = await backend.aiStatus();
        speechWarned = false;
        info = t('Settings saved.', 'تنظیمات ذخیره شد.');
    }
    catch (e) {
        error = String(e);
    }
    finally {
        busy = false;
        render(true);
    }
}
async function discover() {
    const selected = root.querySelector('#ai-settings-form select[name="ai_provider"]')?.value || setting('ai_provider', 'openrouter');
    if (selected === 'auto') {
        setError(t('Select a specific provider to list models.', 'برای نمایش مدل‌ها یک سرویس‌دهنده انتخاب کنید.'));
        return;
    }
    busy = true;
    info = '';
    error = '';
    render();
    try {
        models = await backend.aiModels(selected);
        info = `${models.length} ${t('text models found · prices shown when published', 'مدل متنی یافت شد')}`;
    }
    catch (e) {
        error = String(e);
    }
    finally {
        busy = false;
        render(true);
    }
}
async function showLocalAssistant(message) { await openAssistant(false); row('assistant', message); info = t('Local section insights · Ask a follow-up below', 'خلاصه محلی این بخش · پرسش بعدی را بنویسید'); render(); }
async function askAssistant(text, forceRemote = false) { await chat(text, forceRemote); }
async function chat(text, forceRemote = false) {
    if (busy)
        return;
    if (!forceRemote && taskCommandHandler(text))
        return;
    const requestId = runID;
    const started = performance.now();
    busy = true;
    error = '';
    row('user', text);
    render();
    try {
        const instant = forceRemote ? null : (briefingAnswer(text, getBriefing(), lang) || localPlanAnswer(text, data, newTask().due_date));
        if (instant) {
            row('assistant', instant);
            info = t('Answered instantly from your local planner · no API request', 'پاسخ فوری از داده‌های محلی · بدون درخواست API');
        }
        else {
            if (!forceRemote && !confirm(t('Send only this text to the configured online AI provider?', 'فقط همین متن به سرویس هوش مصنوعی بیرونی ارسال شود؟')))
                return;
            const answer = await backend.aiChat(text);
            if (requestId !== runID || !open)
                return;
            row('assistant', answer.answer);
            info = `${answer.provider} / ${answer.model} · ${answer.context.length} ${t('retrieved items', 'نتیجه بازیابی')}`;
        }
    }
    catch (e) {
        error = String(e);
    }
    finally {
        if (requestId === runID) {
            busy = false;
            if (!error)
                info += ` · ${t('Text to answer', 'متن تا پاسخ')}: ${Math.round(performance.now() - started)} ms`;
            render();
        }
    }
}
// The microphone pauses while Piper speaks to prevent self-transcription.
// Await playback so the microphone does not transcribe the assistant itself.
async function voiceResponse(_text, _extended = false) { }
async function say(text, extended = false) { row('assistant', text); render(); await voiceResponse(text, extended); }
async function startVoice(_skipWake = false) {
    if (!open)
        return;
    if (flow !== 'idle' || voiceTesting || recording || starting)
        return;
    starting = true;
    const startId = ++runID;
    try {
        if (!aiStatus.local_stt_ready)
            aiStatus = await backend.aiStatus();
    }
    catch (e) {
        if (startId === runID) {
            starting = false;
            setError(e);
        }
        return;
    }
    if (startId !== runID)
        return;
    starting = false;
    if (!open || mode !== 'voice' || flow !== 'idle' || voiceTesting || recording)
        return;
    if (native && !aiStatus.local_stt_ready) {
        setError(t('Local Vosk is not ready. Run bash scripts/setup-local-voice.sh english (or persian), then reopen Voice.', 'مدل محلی Vosk آماده نیست. اسکریپت setup-local-voice.sh را اجرا کنید.'));
        return;
    }
    const id = runID;
    lastCapture = null;
    correctionFlow = 'listening';
    flow = 'listening';
    draft = [];
    candidate = null;
    routineCandidate = null;
    routineDetailsPending = [];
    draftKind = 'task';
    error = '';
    info = t('Speak once, then review the transcript.', 'یک جمله بگویید و سپس متن را بررسی کنید.');
    render();
    try {
        starting = true;
        busy = true;
        render();
        await backend.warmLocalVoice();
        if (id !== runID || !open)
            return;
        const session = await backend.beginVoiceSession();
        if (id !== runID || !open) {
            await backend.cancelNativeVoice(session);
            return;
        }
        nativeSession = session;
    }
    catch (e) {
        if (id === runID) {
            flow = 'idle';
            setError(e);
        }
        return;
    }
    finally {
        if (id === runID) {
            starting = false;
            busy = false;
            render();
        }
    }
    await beginCapture(id);
}
function endCapture() { finishing = false; starting = false; recording = false; busy = false; speaking = false; level = 0; }
async function beginCapture(id) {
    if (id !== runID || !open || mode !== 'voice' || flow === 'idle' || recording || nativeSession === null)
        return;
    if (!native) {
        setError(t('Voice capture needs the installed desktop app.', 'برای ضبط صدا نسخه نصب‌شده برنامه را اجرا کنید.'));
        flow = 'idle';
        return;
    }
    recording = true;
    busy = false;
    render();
    let watchdog = 0;
    const session = nativeSession;
    try {
        const phase = flow.startsWith('confirm_') ? 'confirm' : 'dictation';
        const recognition = backend.captureLocalSpeechDetailed(session, phase);
        const result = await Promise.race([recognition, new Promise((_, reject) => { watchdog = window.setTimeout(() => reject(Error('Microphone recognition timed out')), 48000); })]);
        if (id !== runID || !open || mode !== 'voice')
            return;
        window.clearTimeout(watchdog);
        const spoken = result.text.replace(/\s+/g, ' ').trim().replace(/\[(?:blank[_ ]audio|music|noise|silence|unk)\]/gi, '').trim();
        lastCapture = { ...result, text: spoken };
        level = Math.min(1, result.peak_rms * 12);
        flow = 'idle';
        recording = false;
        busy = false;
        info = spoken ? t('Review or correct your transcript before sending.', 'متن را بررسی یا اصلاح کنید و سپس ارسال کنید.') : t('No clear speech. Session paused; start again or test the microphone.', 'گفتار واضح دریافت نشد؛ جلسه متوقف شد. میکروفون را آزمایش کنید.');
    }
    catch (e) {
        if (id === runID) {
            flow = 'idle';
            setError(t('Local microphone or speech recognition failed: ', 'خطا در ضبط یا تبدیل گفتار محلی: ') + String(e));
        }
    }
    finally {
        window.clearTimeout(watchdog);
        if (id === runID) {
            finishing = false;
            recording = false;
            busy = false;
            if (flow === 'idle')
                releaseSession();
            render();
        }
    }
}
async function testMicrophone() {
    if (!open || mode !== 'voice' || flow !== 'idle' || voiceTesting || recording || starting || !native)
        return;
    const id = ++runID;
    voiceTesting = true;
    recording = true;
    error = '';
    info = t('Speak one short sentence. The test is fully offline.', 'یک جمله کوتاه بگویید؛ آزمایش کاملاً آفلاین است.');
    render();
    try {
        const session = await backend.beginVoiceSession();
        if (id !== runID) {
            await backend.cancelNativeVoice(session);
            return;
        }
        nativeSession = session;
        const result = await backend.captureLocalSpeechDetailed(session);
        if (id !== runID || !open)
            return;
        lastCapture = result;
        info = result.text ? t('Transcript and timing shown below.', 'متن و زمان‌بندی تشخیص در پایین نمایش داده شد.') : t('No reliable transcript. Try adjusting input gain or microphone sensitivity.', 'متن قابل اعتمادی دریافت نشد؛ بلندی صدا یا حساسیت میکروفون را تنظیم کنید.');
    }
    catch (e) {
        if (id === runID)
            setError(e);
    }
    finally {
        if (id === runID) {
            releaseSession();
            voiceTesting = false;
            endCapture();
            render();
        }
    }
}
function wordsLike(text, re) { return re.test(text.toLowerCase()); }
async function handleSpoken(text, id) {
    if (id !== runID)
        return;
    const clean = text.toLocaleLowerCase().replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/\u200c/g, ' ').replace(/[.!?،؛]/g, '').trim();
    row('user', text);
    render();
    if (wordsLike(clean, /^(stop|cancel|توقف|لغو|بس|بسه)$/i)) {
        await say(t('Stopped.', 'متوقف شد.'));
        flow = 'idle';
        return;
    }
    if (flow === 'wake') {
        const wake = /(^|\s)(help|hey rooz|hi rooz|hello rooz|hey rose|hi rose|hey rows|کمک|سلام روز|هی روز)(\s|$)/i;
        if (!wordsLike(clean, wake)) {
            correctionFlow = 'wake';
            flow = 'idle';
            info = t('Wake word was not recognized. Correct the transcript, or use Skip “help”.', 'کلمه بیدارباش تشخیص داده نشد؛ متن را اصلاح کنید یا بدون help شروع کنید.');
            return;
        }
        flow = 'listening';
        const remainder = clean.replace(wake, ' ').trim();
        if (!remainder) {
            await say(t('I’m listening. What can I do?', 'گوش می‌دهم. چه کمکی می‌توانم بکنم؟'));
            return;
        }
        await processIntent(remainder);
        return;
    }
    if (flow === 'collect') {
        const finished = wordsLike(clean, /(\bfinish\b|پایان|تمام شد|تموم شد)/i);
        const fragment = text.replace(/\bfinish\b|پایان|تمام شد|تموم شد/gi, '').trim();
        if (fragment)
            draft.push(fragment);
        if (finished) {
            const title = draft.join(' ').trim();
            if (!title) {
                await say(t('I did not hear the task. Please describe it again.', 'عنوان کار را نشنیدم. دوباره بگویید.'));
                return;
            }
            if (draftKind === 'routine') {
                routineCandidate = parseRoutine(title);
                flow = 'confirm_add_routine';
                await say(t(`Create routine “${routineCandidate.title}” (${routineCandidate.schedule_kind})? Say OK, wrong, or stop.`, `روتین «${routineCandidate.title}» ساخته شود؟ تأیید، اشتباه یا توقف.`));
            }
            else {
                candidate = parseTask(title);
                flow = 'confirm_add';
                await say(t(`Add “${candidate.title}”? Say OK, wrong or stop.`, `کار «${candidate.title}» اضافه شود؟ بگویید تأیید، اشتباه یا توقف.`));
            }
        }
        else {
            info = t('Got it. Keep talking; say “finish” when done.', 'ثبت شد؛ ادامه دهید و در پایان finish بگویید.');
            render();
        }
        return;
    }
    if (flow === 'confirm_routine_details') {
        flow = 'listening';
        if (wordsLike(clean, /^(yes|ok|okay|sure|read|details|بله|اوکی|تأیید|تایید|آره|جزئیات|بخون)$/i)) {
            const selectedIds = routineDetailsPending.splice(0, 3);
            const list = data.routines.filter(r => selectedIds.includes(r.id));
            const details = list.map(r => {
                const items = data.routine_items.filter(item => item.routine_id === r.id);
                return `${r.title}: ${r.details ? `${r.details}. ` : ''}${items.length ? items.map(x => x.title).join(', ') : t('No checklist items yet', 'هنوز موردی در چک‌لیست ندارد')}`;
            }).join('. ');
            const followup = routineDetailsPending.length ? t(`. ${routineDetailsPending.length} more. Say yes to hear the next routines, or no to stop.`, `. ${routineDetailsPending.length} روتین دیگر مانده؛ برای ادامه بله بگویید.`) : '';
            if (routineDetailsPending.length)
                flow = 'confirm_routine_details';
            await say(details + followup || t('No details available.', 'جزئیاتی موجود نیست.'), true);
        }
        else {
            routineDetailsPending = [];
            await say(t('Okay. What else?', 'باشه؛ چه کار دیگری؟'));
        }
        return;
    }
    if (flow === 'confirm_add' || flow === 'confirm_add_routine' || flow === 'confirm_delete' || flow === 'confirm_complete') {
        if (wordsLike(clean, /^(ok|okay|yes|confirm|correct|sure|done|تأیید|تایید|بله|آره|درسته|اوکی)$/i)) {
            if (flow === 'confirm_add_routine' && routineCandidate) {
                try {
                    await backend.saveRoutine(routineCandidate);
                    await onDataUpdate();
                    await say(t('Routine saved.', 'روتین ثبت شد.'));
                }
                catch (e) {
                    await say(t('Could not save routine: ', 'ذخیره روتین موفق نشد: ') + String(e));
                }
            }
            else if (candidate) {
                try {
                    if (flow === 'confirm_add') {
                        await backend.saveTask(candidate);
                        await onDataUpdate();
                        await say(t('Task added successfully.', 'کار با موفقیت اضافه شد.'));
                    }
                    else if (flow === 'confirm_delete') {
                        await backend.deleteTask(candidate.id);
                        await onDataUpdate();
                        await say(t('Task deleted.', 'کار حذف شد.'));
                    }
                    else {
                        await backend.toggleTask(candidate.id);
                        await onDataUpdate();
                        await say(t('Marked complete.', 'انجام کار ثبت شد.'));
                    }
                }
                catch (e) {
                    await say(t('The action failed: ', 'عملیات موفق نبود: ') + String(e));
                }
            }
            candidate = null;
            routineCandidate = null;
            flow = 'listening';
            return;
        }
        if (wordsLike(clean, /(wrong|no|change|incorrect|اشتباه|نه|غلط|دوباره)/i)) {
            if (flow === 'confirm_add' || flow === 'confirm_add_routine') {
                draft = [];
                candidate = null;
                routineCandidate = null;
                flow = 'collect';
                await say(t('Okay, tell me the task again. Say finish when done.', 'دوباره کار را بگویید و در پایان finish بگویید.'));
            }
            else {
                candidate = null;
                flow = 'listening';
                await say(t('Cancelled. What next?', 'لغو شد. کار بعدی؟'));
            }
            return;
        }
        await say(t('Please say OK, wrong, or stop.', 'لطفاً بگویید تأیید، اشتباه یا توقف.'));
        return;
    }
    if (flow === 'delete_title' || flow === 'complete_title') {
        const found = chooseTask(clean);
        if (!found) {
            await say(t('I could not identify an exact task. Say the full title or stop.', 'کار مشخص نشد. عنوان دقیق را بگویید یا توقف را انتخاب کنید.'));
            return;
        }
        candidate = found;
        flow = flow === 'delete_title' ? 'confirm_delete' : 'confirm_complete';
        await say(t(`${flow === 'confirm_delete' ? 'Delete' : 'Complete'} “${found.title}”? Say OK to confirm.`, `کار «${found.title}» ${flow === 'confirm_delete' ? 'حذف' : 'انجام شده'} شود؟ برای تأیید بگویید اوکی.`));
        return;
    }
    await processIntent(clean);
}
function parseTask(title) {
    const task = newTask();
    task.title = title.trim();
    const when = task.title.match(/@([01]?\d|2[0-3]):([0-5]\d)/);
    if (when) {
        task.due_time = `${when[1].padStart(2, '0')}:${when[2]}`;
        task.title = task.title.replace(when[0], '').trim();
    }
    if (/\btomorrow\b|فردا/i.test(task.title)) {
        const d = new Date();
        d.setDate(d.getDate() + 1);
        task.due_date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        task.title = task.title.replace(/\btomorrow\b|فردا/ig, '').trim();
    }
    return task;
}
function parseRoutine(description) {
    const base = routineDraft(newTask().due_date);
    // Interpret a few common scheduling phrases without asking an LLM to mutate data.
    // The user always confirms the resulting routine before it is saved.
    let title = description.trim();
    base.schedule_kind = 'anytime';
    base.weekdays_mask = 127;
    if (/\b(every day|daily)\b|هر روز|روزانه/i.test(title)) {
        base.schedule_kind = 'daily';
        title = title.replace(/\b(every day|daily)\b|هر روز|روزانه/ig, '').trim();
    }
    if (/\b(weekends?)\b|آخر هفته/i.test(title)) {
        base.schedule_kind = 'daily';
        base.rule_json = JSON.stringify({ day_class: 'weekend', weekend_days: [4], calendar: 'jalali' });
        title = title.replace(/\b(weekends?)\b|آخر هفته/ig, '').trim();
    }
    const dayNames = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
    const bits = dayNames.flatMap((name, i) => new RegExp(`\\b${name}\\b`, 'i').test(title) ? [i] : []);
    if (bits.length) {
        base.schedule_kind = 'weekly';
        base.weekdays_mask = bits.reduce((m, i) => m | (1 << i), 0);
        title = title.replace(/\b(on|every)\b|\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/ig, '').trim();
    }
    if (/\b(every month|monthly)\b|ماهانه/i.test(title)) {
        base.schedule_kind = 'monthly';
        base.month_day = 1;
        title = title.replace(/\b(every month|monthly)\b|ماهانه/ig, '').trim();
    }
    base.title = title || description.trim();
    return base;
}
function chooseTask(name) {
    const openTasks = data.tasks.filter(x => !x.done);
    let list = openTasks.filter(x => x.title.toLowerCase() === name.toLowerCase());
    if (list.length === 1)
        return list[0];
    list = openTasks.filter(x => x.title.toLowerCase().includes(name.toLowerCase()));
    return list.length === 1 ? list[0] : null;
}
async function processIntent(text) {
    const requestId = runID;
    const clean = text.toLocaleLowerCase();
    const briefing = briefingAnswer(text, getBriefing(), lang);
    if (briefing) {
        await say(briefing, true);
        return;
    }
    // One-utterance commands avoid three extra record/recognize cycles. Actions
    // still require an explicit confirmation before anything is written.
    const directRoutine = clean.match(/^(?:add routine|create routine|new routine|روتین جدید|افزودن روتین|اضافه کردن روتین)\s+(.{3,})$/i);
    if (directRoutine) {
        routineCandidate = parseRoutine(directRoutine[1]);
        flow = 'confirm_add_routine';
        await say(t(`Create routine “${routineCandidate.title}”? Say OK to confirm.`, `روتین «${routineCandidate.title}» ساخته شود؟ برای تأیید اوکی بگویید.`));
        return;
    }
    const directTask = clean.match(/^(?:add task|create task|new task|add time|کار جدید|افزودن کار|اضافه کردن کار)\s+(.{3,})$/i);
    if (directTask) {
        candidate = parseTask(directTask[1]);
        flow = 'confirm_add';
        await say(t(`Add “${candidate.title}”? Say OK to confirm.`, `کار «${candidate.title}» ثبت شود؟ برای تأیید اوکی بگویید.`));
        return;
    }
    const directComplete = clean.match(/^(?:complete task|finish task|mark task|complete|انجام کار|تکمیل کار)\s+(.{2,})$/i);
    if (directComplete) {
        const match = chooseTask(directComplete[1]);
        if (match) {
            candidate = match;
            flow = 'confirm_complete';
            await say(t(`Mark “${match.title}” complete? Say OK.`, `کار «${match.title}» انجام شده ثبت شود؟ اوکی بگویید.`));
            return;
        }
    }
    const directDelete = clean.match(/^(?:delete task|remove task|حذف کار)\s+(.{2,})$/i);
    if (directDelete) {
        const match = chooseTask(directDelete[1]);
        if (match) {
            candidate = match;
            flow = 'confirm_delete';
            await say(t(`Delete “${match.title}”? Say OK.`, `کار «${match.title}» حذف شود؟ اوکی بگویید.`));
            return;
        }
    }
    if (/\b(what(?:'s| is) next|next task|next reminder)\b|کار بعدی|یادآوری بعدی/.test(clean)) {
        const pending = data.tasks.filter(x => !x.done).sort((a, b) => a.due_date.localeCompare(b.due_date) || a.due_time.localeCompare(b.due_time));
        await say(pending.length ? t(`Next on your list: ${pending[0].title}${pending[0].due_time ? ` at ${pending[0].due_time}` : ''}.`, `کار بعدی: ${pending[0].title}${pending[0].due_time ? ` ساعت ${pending[0].due_time}` : ''}.`) : t('All done. There are no pending tasks.', 'همه کارها انجام شده‌اند.'));
        return;
    }
    if (/\b(add routine|create routine|new routine)\b|روتین جدید|افزودن روتین|اضافه کردن روتین/.test(clean)) {
        draftKind = 'routine';
        flow = 'collect';
        draft = [];
        candidate = null;
        routineCandidate = null;
        await say(t('Describe the routine and its schedule. Say finish when done.', 'عنوان و زمان‌بندی روتین را بگویید و سپس finish بگویید.'));
        return;
    }
    if (/\b(add time|add task|new task|create task)\b|کار جدید|افزودن کار|اضافه کردن کار/.test(clean)) {
        draftKind = 'task';
        flow = 'collect';
        draft = [];
        candidate = null;
        routineCandidate = null;
        await say(t('What task shall I add? Speak freely, and say finish when done.', 'چه کاری اضافه کنم؟ توضیح دهید و در پایان finish بگویید.'));
        return;
    }
    if (/\b(delete task|remove task)\b|حذف کار/.test(clean)) {
        flow = 'delete_title';
        await say(t('Say the exact title of the task to delete.', 'عنوان دقیق کاری که می‌خواهید حذف شود را بگویید.'));
        return;
    }
    if (/\b(complete task|finish task|mark task)\b|انجام کار|تکمیل کار/.test(clean)) {
        flow = 'complete_title';
        await say(t('Tell me which task you completed.', 'بگویید کدام کار را انجام داده‌اید.'));
        return;
    }
    // Specific routine questions are answered from the actual local template,
    // including checklist entries. Never guess these facts via a remote model.
    const named = data.routines.filter(r => r.title.trim().length > 2 && clean.includes(r.title.toLocaleLowerCase()));
    if (named.length === 1 && /\broutine\b|\bplan\b|\bchecklist\b|\bwhat\b|\bshow\b|\bdetails\b|روتین|برنامه|جزئیات|چک/.test(clean)) {
        const r = named[0];
        onNavigate('routines');
        const items = data.routine_items.filter(i => i.routine_id === r.id).sort((a, b) => a.position - b.position);
        const list = items.map(i => `${i.title}${i.details ? ` (${i.details})` : ''}`).join(', ');
        await say(`${r.title}. ${r.details} ${list || t('No checklist items.', 'چک‌لیست خالی است.')}`, true);
        return;
    }
    const sections = [[/\b(show|open|list|display|view|see|go to|bring up)(?: (?:me|my|the|all|our))* (?:routines?|route teens|root teens|route teams|root teams)\b|^routines?$|\b(my|today'?s) routines?\b|روتین‌ها را نشان بده|روتین ها را نشان بده|نمایش روتین|^روتین(‌ها| ها)?$/, 'routines'], [/\b(show|open|view|go to) (?:the |my )?calendar\b|نمایش تقویم/, 'calendar'], [/\b(show today|today view|open today)\b|نمایش امروز/, 'today'], [/\b(show|open|view) (?:the |my )?notes\b|یادداشت‌ها/, 'notes']];
    for (const [regex, view] of sections) {
        if (regex.test(clean)) {
            onNavigate(view);
            const chosen = /\btoday\b|امروز/.test(clean) ? data.routines.filter(r => r.enabled && (r.schedule_kind === 'anytime' || occursOn(r, newTask().due_date))) : data.routines;
            const summary = chosen.slice(0, 3).map(r => r.title).join(', ');
            if (view === 'routines' && chosen.length) {
                routineDetailsPending = chosen.map(r => r.id);
                flow = 'confirm_routine_details';
            }
            await say(view === 'routines' ? t(chosen.length ? `Showing ${chosen.length} routines. Shall I read the details? Say yes or no. First: ${summary}.` : 'You do not have any routines for this selection.', chosen.length ? `${chosen.length} روتین دارم. جزئیات و چک‌لیست را بخوانم؟ بله یا خیر. نمونه: ${summary}.` : 'برای این زمان روتینی ثبت نشده.') : t(`Opening ${view}.`, `بخش ${view} باز شد.`));
            return;
        }
    }
    if (/\b(what.*today|today.*tasks|daily agenda)\b|کارهای امروز|برنامه امروز/.test(clean)) {
        const date = newTask().due_date;
        const tasks = data.tasks.filter(x => x.due_date === date && !x.done);
        await say(tasks.length ? t(`You have ${tasks.length} remaining tasks: `, `${tasks.length} کار باقی مانده: `) + tasks.slice(0, 6).map(x => x.title).join('، ') : t('Your task list is clear today.', 'فهرست کارهای امروز خالی است.'));
        return;
    }
    if (/\b(what can you do|your commands|voice commands|how do i use you)\b|راهنما|چه کارهایی بلدی/.test(clean)) {
        await say(t('I can show routines, list today’s tasks, create routines, add tasks and complete tasks. Say a command to begin.', 'می‌توانم روتین‌ها را نمایش دهم، کارهای امروز را بگویم و روتین یا کار جدید ثبت کنم. دستور خود را بگویید.'));
        return;
    }
    const instant = briefingAnswer(text, getBriefing(), lang) || localPlanAnswer(text, data, newTask().due_date);
    if (instant) {
        flow = 'listening';
        await say(instant, instant.length > 175);
        return;
    }
    if (!/^(?:ask|what|when|where|why|how|who|can|could|would|do|does|is|are|tell me|explain)\b|^(?:بپرس|چی|چه|چرا|چطور|چگونه|کِی|کی|کجا|آیا|توضیح بده)|[؟?]/i.test(clean)) {
        correctionFlow = flow;
        flow = 'idle';
        await say(t('I could not identify a command or question. Correct the transcript below, or start with “ask”.', 'فرمان یا سؤال مشخص نیست. متن را اصلاح کنید یا با «بپرس» شروع کنید.'));
        return;
    }
    flow = 'listening';
    busy = true;
    render();
    try {
        const reply = await backend.aiChat(text, true);
        if (requestId !== runID || !open || mode !== 'voice')
            return;
        row('assistant', reply.answer);
        render();
        await voiceResponse(reply.answer);
    }
    catch (e) {
        if (requestId === runID && open) {
            error = String(e);
            await say(t('That did not work. Check AI settings or rephrase your request.', 'پاسخ دریافت نشد. تنظیمات را بررسی کنید یا سؤال را واضح‌تر بگویید.'));
        }
    }
    finally {
        if (requestId === runID) {
            busy = false;
            render();
        }
    }
}
function initAssistant(container) {
    root = container;
    container.addEventListener('click', event => {
        const target = event.target.closest('[data-ai-action]');
        if (!target)
            return;
        const action = target.dataset.aiAction;
        if (action === 'close') {
            closeAssistant();
            return;
        }
        if (action === 'quick-ask') {
            void chat(target.dataset.prompt || '');
            return;
        }
        if (action === 'lang-en' || action === 'lang-fa') {
            const next = action === 'lang-fa' ? 'fa' : 'en';
            if (next === setting('ai_stt_language', 'fa'))
                return;
            runID++;
            releaseSession();
            void backend.stopLocalSpeech();
            endCapture();
            speaking = false;
            voiceTesting = false;
            flow = 'idle';
            void backend.saveSetting('ai_stt_language', next).then(async () => {
                data.settings.ai_stt_language = next;
                aiStatus = await backend.aiStatus();
                render(true);
            }).catch(setError);
            return;
        }
        if (action === 'chat' || action === 'voice' || action === 'settings') {
            if (action !== 'voice' && (flow !== 'idle' || recording || voiceTesting || starting)) {
                runID++;
                releaseSession();
                void backend.stopLocalSpeech();
                endCapture();
                voiceTesting = false;
                flow = 'idle';
            }
            mode = action;
            error = '';
            info = '';
            render();
            return;
        }
        if (action === 'start-voice') {
            void startVoice();
            return;
        }
        if (action === 'direct-voice') {
            void startVoice(true);
            return;
        }
        if (action === 'test-voice') {
            void testMicrophone();
            return;
        }
        if (action === 'use-transcript' && lastCapture?.text) {
            const query = (root.querySelector('.ai-transcript-correction')?.value ?? lastCapture.text).trim();
            if (!query)
                return;
            if (recording || starting || busy || voiceTesting)
                return;
            releaseSession();
            flow = 'idle';
            mode = 'chat';
            render(true);
            void chat(query);
            return;
        }
        if (action === 'toggle-speech') {
            const next = setting('ai_local_voice_reply', 'false') === 'true' ? 'false' : 'true';
            data.settings.ai_local_voice_reply = next;
            render();
            if (next === 'false')
                void backend.stopLocalSpeech();
            void backend.saveSetting('ai_local_voice_reply', next).catch(setError);
            return;
        }
        if (action === 'stop-voice') {
            if (recording && !voiceTesting && !finishing && nativeSession !== null) {
                finishing = true;
                info = t('Finishing recording…', 'پایان ضبط و تبدیل متن…');
                render();
                void backend.finishNativeVoice(nativeSession).catch(setError);
                return;
            }
            if (finishing)
                return;
            runID++;
            releaseSession();
            void backend.stopLocalSpeech();
            endCapture();
            voiceTesting = false;
            flow = 'idle';
            info = t('Voice session stopped.', 'گفتگوی صوتی پایان یافت.');
            render();
            return;
        }
        if (action === 'models') {
            void discover();
            return;
        }
        if (action === 'remove-key') {
            const provider = target.dataset.provider || '';
            if (confirm(t(`Remove ${provider} API key from this computer?`, `کلید ${provider} حذف شود؟`))) {
                void backend.aiSetKey(provider, '').then(async () => { aiStatus = await backend.aiStatus(); render(true); }).catch(setError);
            }
            return;
        }
    });
    container.addEventListener('submit', event => {
        const form = event.target;
        if (form.id === 'ai-chat-form') {
            event.preventDefault();
            const input = form.querySelector('textarea[name="message"]');
            const text = input.value.trim();
            if (text) {
                input.value = '';
                void chat(text);
            }
        }
        if (form.id === 'ai-settings-form') {
            event.preventDefault();
            void saveSettings(form);
        }
    });
    container.addEventListener('keydown', event => {
        const target = event.target;
        if (target.closest('#ai-chat-form') && event.key === 'Enter' && !event.shiftKey) {
            event.preventDefault();
            target.closest('form')?.requestSubmit();
        }
    });
}

__mods.assistant = {setBriefingProvider,setTaskCommandHandler,aiIsOpen,mountAssistant,openAssistant,closeAssistant,showLocalAssistant,askAssistant,parseRoutine,initAssistant};
})();
(() => {
const {parseIcs, foldIcs} = __mods.ics;
const {backend, native, newTask} = __mods.backend;
const {occursOn, shiftDay} = __mods.routines;

/** Local import/export. Native AppImages save directly to ~/Downloads. */


const quoted = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
const csv = (rows) => rows.map(row => row.map(quoted).join(',')).join('\r\n') + '\r\n';
const ical = (text) => text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/,/g, '\\,').replace(/;/g, '\\;');
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[T:]/g, '-');
function serializeExport(data, kind) {
    const prefix = `Rooz-${stamp()}`;
    // Build the routine checklist index once. Exporting 90 days of many nested
    // routines should not rescan every checklist item for every occurrence.
    const itemsByRoutine = new Map();
    for (const item of data.routine_items) {
        const items = itemsByRoutine.get(item.routine_id) || [];
        items.push(item);
        itemsByRoutine.set(item.routine_id, items);
    }
    const itemsOf = (id) => itemsByRoutine.get(id) || [];
    if (kind === 'json')
        return { name: `${prefix}-backup.json`, mime: 'application/json', content: JSON.stringify({ rooz_format: 'rooz-next', format_version: 2, exported_at: new Date().toISOString(), snapshot: { ...data, settings: Object.fromEntries(Object.entries(data.settings).filter(([k]) => ['language', 'calendar_system', 'categories', 'motion', 'performance_mode', 'window_dock', 'window_frame', 'iran_city_id', 'iran_briefing', 'iran_notifications', 'day_lab_enabled', 'day_lab_step_minutes', 'day_lab_buffer', 'day_lab_budget', 'day_lab_prayer_minutes', 'day_lab_prayer'].includes(k))) } }, null, 2) };
    if (kind === 'tasks-csv')
        return { name: `${prefix}-tasks.csv`, mime: 'text/csv', content: csv([['title', 'details', 'due_date', 'due_time', 'category', 'done', 'priority', 'recurrence', 'remind_before'], ...data.tasks.map(t => [t.title, t.details, t.due_date, t.due_time, t.category, t.done, t.priority, t.recurrence, t.remind_before])]) };
    if (kind === 'routines-csv')
        return { name: `${prefix}-routines.csv`, mime: 'text/csv', content: csv([['title', 'details', 'category', 'schedule_kind', 'start_date', 'time', 'checklist'], ...data.routines.map(r => [r.title, r.details, r.category, r.schedule_kind, r.start_date, r.due_time, itemsOf(r.id).map(x => '  '.repeat(Math.max(0, x.depth || 0)) + x.title).join(' | ')])]) };
    if (kind === 'focus-csv')
        return { name: `${prefix}-focus.csv`, mime: 'text/csv', content: csv([['completed_at', 'started_at', 'minutes', 'task'], ...(data.focus_sessions || []).map(s => [new Date(s.completed_at * 1000).toISOString(), new Date(s.started_at * 1000).toISOString(), Math.round(s.duration_seconds / 60), data.tasks.find(t => t.id === s.task_id)?.title || ''])]) };
    if (kind === 'markdown')
        return { name: `${prefix}-planner.md`, mime: 'text/markdown', content: [
                '# Rooz planner', '## Tasks', ...data.tasks.map(x => `- [${x.done ? 'x' : ' '}] ${x.title} (${x.due_date}${x.due_time ? ' ' + x.due_time : ''})${x.details ? ' — ' + x.details : ''}`),
                '## Routines', ...data.routines.flatMap(r => [`### ${r.title}`, r.details, `Schedule: ${r.schedule_kind} · ${r.start_date}`, ...itemsOf(r.id).map(i => `${'  '.repeat(Math.max(0, i.depth || 0))}- [ ] ${i.title}${i.details ? ' — ' + i.details : ''}`)]),
                '## Focus sessions', ...(data.focus_sessions || []).map(s => `- ${new Date(s.completed_at * 1000).toISOString().slice(0, 16)}: ${Math.round(s.duration_seconds / 60)} min${s.task_id ? ` — ${data.tasks.find(t => t.id === s.task_id)?.title || 'Archived task'}` : ''}`),
                '## Notes', ...data.notes.map(n => `### ${n.title}\n\n${n.body_format === 'markdown' ? n.body : n.body.replace(/<[^>]*>/g, ' ')}`)
            ].join('\n\n') + '\n' };
    const start = new Date();
    start.setHours(12, 0, 0, 0);
    const startDay = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`;
    const dt = (date) => date.replace(/-/g, '');
    let events = [];
    for (const task of data.tasks) {
        events.push(`BEGIN:VEVENT\r\nUID:rooz-task-${task.id}@local\r\nDTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}\r\n${task.due_time ? `DTSTART:${dt(task.due_date)}T${task.due_time.replace(':', '')}00` : `DTSTART;VALUE=DATE:${dt(task.due_date)}`}\r\n${task.recurrence === 'daily' ? 'RRULE:FREQ=DAILY\r\n' : task.recurrence === 'weekly' ? 'RRULE:FREQ=WEEKLY\r\n' : ''}SUMMARY:${ical(task.title)}\r\nDESCRIPTION:${ical(task.details)}\r\nEND:VEVENT`);
    }
    for (const r of data.routines.filter(r => r.enabled && r.schedule_kind !== 'anytime')) {
        const description = ical([r.details, ...itemsOf(r.id).map(x => x.title)].join('\n'));
        const title = ical(r.title);
        let day = startDay;
        for (let i = 0; i < 90; i++, day = shiftDay(day, 1)) {
            if (occursOn(r, day)) {
                events.push(`BEGIN:VEVENT\r\nUID:rooz-routine-${r.id}-${dt(day)}@local\r\nDTSTART;VALUE=DATE:${dt(day)}\r\nSUMMARY:${title}\r\nDESCRIPTION:${description}\r\nEND:VEVENT`);
            }
        }
    }
    return { name: `${prefix}-90days.ics`, mime: 'text/calendar', content: `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Rooz//Planner//EN\r\n${events.join('\r\n').split('\r\n').map(foldIcs).join('\r\n')}\r\nEND:VCALENDAR\r\n` };
}
async function saveExport(data, kind) {
    const { name, content, mime } = serializeExport(data, kind);
    if (native)
        return backend.saveExport(name, content);
    const url = URL.createObjectURL(new Blob([content], { type: mime + ';charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return name;
}
function parseCsv(text) {
    const rows = [];
    let field = '', row = [], inside = false;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '"') {
            if (inside && text[i + 1] === '"') {
                field += '"';
                i++;
            }
            else
                inside = !inside;
        }
        else if (ch === ',' && !inside) {
            row.push(field);
            field = '';
        }
        else if ((ch === '\r' || ch === '\n') && !inside) {
            if (ch === '\r' && text[i + 1] === '\n')
                i++;
            row.push(field);
            if (row.some(Boolean))
                rows.push(row);
            row = [];
            field = '';
        }
        else
            field += ch;
    }
    if (inside)
        throw Error('Unclosed CSV quote');
    row.push(field);
    if (row.some(Boolean))
        rows.push(row);
    return rows;
}
function parseImport(text, filename) {
    if (text.length > 20_000_000)
        throw Error('Import is too large (20 MB maximum)');
    if (filename.toLowerCase().endsWith('.json')) {
        const parsed = JSON.parse(text);
        if (parsed.format_version !== undefined && ![1, 2].includes(Number(parsed.format_version)))
            throw Error('Unsupported backup format version');
        const data = (parsed.snapshot || parsed);
        if (!Array.isArray(data.tasks) || !Array.isArray(data.routines) || !Array.isArray(data.notes))
            throw Error('Not a Rooz JSON backup');
        return { tasks: data.tasks, notes: data.notes, routines: data.routines, routine_items: data.routine_items || [], routine_completions: data.routine_completions || [], routine_item_completions: data.routine_item_completions || [], focus_sessions: data.focus_sessions || [], settings: {} };
    }
    if (filename.toLowerCase().endsWith('.csv')) {
        const rows = parseCsv(text.replace(/^\uFEFF/, ''));
        const header = rows.shift()?.map(h => h.trim().toLowerCase());
        if (!header?.includes('title') || !header?.includes('due_date'))
            throw Error('CSV import requires title and due_date columns (use Tasks CSV export)');
        const tasks = rows.map(row => {
            const get = (key) => row[header.indexOf(key)] || '';
            return { ...newTask(), title: get('title').trim(), details: get('details'), due_date: get('due_date'), due_time: get('due_time'), category: get('category') || 'Personal', done: ['1', 'true', 'yes'].includes(get('done').toLowerCase()), priority: Number(get('priority') || 0), recurrence: ['daily', 'weekly'].includes(get('recurrence')) ? get('recurrence') : 'none', remind_before: Number(get('remind_before') || 0) };
        }).filter(x => x.title);
        return { tasks, notes: [], routines: [], routine_items: [], routine_completions: [], routine_item_completions: [], focus_sessions: [], settings: {} };
    }
    if (filename.toLowerCase().endsWith('.ics')) {
        const parsed = parseIcs(text);
        if (parsed.issues.length)
            throw Error('Import stopped; unsupported ICS fields:\n' + parsed.issues.slice(0, 20).join('\n'));
        return { tasks: parsed.tasks, notes: [], routines: [], routine_items: [], routine_completions: [], routine_item_completions: [], focus_sessions: [], settings: {} };
    }
    throw Error('Import .json Rooz backups, .ics calendars or .csv task files');
}
async function mergeImport(text, name, skipDuplicateTasks = false) {
    const data = parseImport(text, name);
    if (!native)
        throw Error('Import requires the native Rooz desktop app');
    return backend.importBackup(data, skipDuplicateTasks);
}

__mods.transfer = {serializeExport,saveExport,parseImport,mergeImport};
})();
(() => {
const {taskDragAllowed} = __mods.task_filters;
const {quickCommand} = __mods.quick_command;
const {cityOptions, cityName} = __mods.cities;
const {dayLab, bounded} = __mods.day_lab;
const {briefingDigest, dailyTools, durationLabel, reminderDraft, focusBeforeEvent, verifiedPrayers, prayerReminderBatch} = __mods.day_tools;
const {briefingView, currentBriefing, iranClock, iranDate, occasionDayView, occasionRadar} = __mods.briefing;
const {backend, newTask, newNote, offset, iso, native} = __mods.backend;
const {routineDraft, occursOn, shiftDay, scheduledRoots} = __mods.routines;
const {shiftCalendarMonth, solarToISO, isoToSolar} = __mods.solar;
const {aiIsOpen, openAssistant, askAssistant, showLocalAssistant, setBriefingProvider, setTaskCommandHandler, closeAssistant, initAssistant, mountAssistant} = __mods.assistant;
const {render, dailyTaskResults, renderRoutineResults, renderNoteCards, labView, routineChecklistEditorItem, icon, esc, today, dayLabel} = __mods.views;
const {editorView, setupEditor, leaveEditor, flushEditor, toggleMarkdown, applyLink, cancelLink, downloadNote} = __mods.editor;
const {saveExport, mergeImport, parseImport} = __mods.transfer;
const {proposeDay, estimatedMinutes, minutes: toMinutes} = __mods.autoplan;














let snapshot = { tasks: [], notes: [], routines: [], routine_completions: [], routine_items: [], routine_item_completions: [], focus_sessions: [], settings: {} };
const state = { view: 'today', language: 'en', expanded: false, calendarSystem: 'gregorian', modal: null, editingTask: null, editingNote: null, editingRoutine: null, historyRoutineId: null, routineFilter: 'all', routineSearch: '', routinePlanDate: today(), selectedDate: today(), calendarMonth: new Date(new Date().getFullYear(), new Date().getMonth(), 1), categoryFilter: 'All', noteSearch: '', focusDuration: 25, focusEnds: 0, focusRemaining: 25 * 60, focusRunning: false, focusTaskId: 0, focusSessionStartedAt: 0, dayPlan: null, planStart: '09:00', planEnd: '20:00', motion: true, toast: null };
const root = document.querySelector('#app');
const foldKey = 'rooz.routine-folds.v1';
const foldState = (() => { try {
    return JSON.parse(localStorage.getItem(foldKey) || '{}') || {};
}
catch {
    return {};
} })();
root.addEventListener('toggle', event => { const el = event.target; if (!el.matches('details[data-fold-key]'))
    return; const key = el.dataset.foldKey; foldState[key] = el.open; try {
    localStorage.setItem(foldKey, JSON.stringify(foldState));
}
catch { } }, true);
function restoreFolds() { root.querySelectorAll('details[data-fold-key]').forEach(el => { const key = el.dataset.foldKey; if (Object.hasOwn(foldState, key))
    el.open = foldState[key]; }); }
let toastTimer = 0;
let activeDrag = 0;
let busy = false;
let commandOpen = false;
let optimisticCompletionId = -1;
const togglingTasks = new Set();
let reorderPending = false;
let pendingCaptureDraft = "";
let lastCreatedTask = null;
let taskSaving = false;
let importRunning = false;
let quickDraftTitle = null;
setTaskCommandHandler(text => { if (!/(?:ساعت|@\d|add task|create task|اضافه کن|افزودن کار)/i.test(text) || /[?؟]|^(?:what|show|when|which|چند|چه|نشان)|چیست|چه ساعتی|نشون بده|نشان بده/i.test(text))
    return false; try {
    const draft = quickCommand(text, appDate(), state.language);
    if (!draft)
        return false;
    closeAssistant();
    showCommandDraft(draft);
    return true;
}
catch (e) {
    toast(String(e));
    return true;
} });
function showCommandDraft(draft) { state.commandWarning = draft.warning; state.commandAlternatives = draft.alternatives; showTask(draft.task); }
setBriefingProvider(() => currentBriefing(state.briefing || null, snapshot.settings.iran_city_id || "234"));
async function loadStats() { try {
    state.dailyRecords = await backend.dailyStats();
    if (state.view === 'insights')
        renderAll();
}
catch (e) {
    toast(String(e));
} }
let labProposal = false;
let citySaveQueue = Promise.resolve();
let briefingLastAttempt = 0, briefingInFlight = false, briefingDate = '', briefingPresented = '';
function paintBriefing() { const el = root.querySelector('#iran-briefing-content'); if (el)
    el.innerHTML = briefingView(state.briefing || null, state.language, state.briefingLoading, state.briefingFailed, state.briefingError, snapshot.settings.iran_city_id || "234"); const markers = new Map(); for (const e of occasionRadar(state.briefing || null)) {
    markers.set(e.date, Boolean(markers.get(e.date) || e.holiday));
} for (const cell of root.querySelectorAll('.calendar-day[data-date]')) {
    const key = cell.dataset.date || '';
    cell.classList.toggle('has-occasion', markers.has(key));
    cell.classList.toggle('official-holiday', markers.get(key) === true);
    const dot = cell.querySelector('.occasion-dot');
    if (dot)
        dot.hidden = !markers.has(key);
} const occasionPanel = root.querySelector('#calendar-occasions'); if (occasionPanel)
    occasionPanel.innerHTML = occasionDayView(state.briefing || null, state.selectedDate, state.language); const date = root.querySelector('[data-brief-date]'); if (date)
    date.textContent = state.briefing?.date === iranDate() ? state.briefing.jalali : ''; const lab = root.querySelector('[data-lab]'); if (lab && !state.briefingLoading) {
    const wasOpen = lab.open;
    lab.outerHTML = labView(snapshot, state, appDate());
    const next = root.querySelector('[data-lab]');
    if (next)
        next.open = wasOpen;
} }
function discardStaleBriefing() { if (state.briefing && !currentBriefing(state.briefing, snapshot.settings.iran_city_id || "234")) {
    state.briefing = null;
    briefingPresented = "";
    paintBriefing();
} }
async function refreshBriefing(force = false) {
    discardStaleBriefing();
    if (!native || snapshot.settings.iran_briefing === 'false' || briefingInFlight)
        return;
    const cityId = snapshot.settings.iran_city_id || '234';
    const date = iranDate();
    if (!force && briefingDate === date && Date.now() - briefingLastAttempt < (state.briefing?.prayers ? 15 * 60_000 : bounded(snapshot.settings.iran_retry_seconds, 180, 60, 1800) * 1000))
        return;
    briefingInFlight = true;
    briefingDate = date;
    briefingLastAttempt = Date.now();
    state.briefingLoading = true;
    state.briefingFailed = false;
    state.briefingError = undefined;
    paintBriefing();
    try {
        const result = await backend.iranBriefing(force);
        if ((snapshot.settings.iran_city_id || "234") === cityId) {
            const verified = currentBriefing(result, cityId);
            if (verified)
                state.briefing = verified;
            else
                throw Error("Time.ir response does not match current city, date or source");
        }
    }
    catch (e) {
        if ((snapshot.settings.iran_city_id || '234') === cityId) {
            state.briefingFailed = true;
            state.briefingError = String(e);
            if (state.briefing)
                state.briefing = { ...state.briefing, offline: true, cached: true };
        }
        console.warn('Time.ir:', String(e));
    }
    finally {
        briefingInFlight = false;
        state.briefingLoading = false;
        if ((snapshot.settings.iran_city_id || "234") !== cityId || iranDate() !== date) {
            discardStaleBriefing();
            void refreshBriefing(true);
            return;
        }
        paintBriefing();
        if (state.briefing?.date === date && String(state.briefing.city_id ?? 234) === cityId && state.briefing.prayers && snapshot.settings.iran_notifications !== 'false' && briefingPresented !== date && state.view === 'today' && !state.modal && !aiIsOpen()) {
            const d = root.querySelector('.briefing-wrap');
            if (d) {
                d.open = true;
                briefingPresented = date;
                const card = document.createElement('aside');
                card.className = 'brief-arrival';
                const p = state.briefing.prayers;
                card.innerHTML = `<div><small>${esc(cityName(cityId)) + ' · ' + (state.language === 'fa' ? 'گزارش روز' : 'Today')}</small><strong>${esc(state.briefing.jalali || date)}</strong>${p ? `<span>${state.language === 'fa' ? 'صبح / ظهر / مغرب' : 'Fajr / Dhuhr / Maghrib'} · ${esc(p.azan_morning)} / ${esc(p.azan_noon)} / ${esc(p.azan_night)}</span>` : ''}</div><button data-action="show-briefing">${state.language === 'fa' ? 'مشاهده' : 'View'}</button><button data-action="dismiss-brief-arrival">×</button>`;
                root.querySelector('.shell')?.append(card);
                window.setTimeout(() => card.remove(), 10000);
            }
        }
    }
}
function showBriefing() { navigate('today'); const details = root.querySelector('.briefing-wrap'); if (details) {
    details.open = true;
    details.scrollIntoView({ block: 'nearest' });
} void refreshBriefing(); }
function createTemplate(kind) { const fa = state.language === 'fa'; const templates = { journal: [fa ? 'روزنگار' : 'Daily journal', 'Personal', fa ? ['امروز چه شد؟', 'سه نکته مثبت', 'فردا چه کنم؟'] : ['What happened today?', 'Three wins', 'Tomorrow’s intention']], meeting: [fa ? 'یادداشت جلسه' : 'Meeting notes', 'Work', fa ? ['موضوع و هدف', 'نکات اصلی', 'تصمیم‌ها', 'اقدام‌های بعدی'] : ['Topic and goal', 'Discussion', 'Decisions', 'Next actions']], study: [fa ? 'یادداشت مطالعه' : 'Study notes', 'Study', fa ? ['موضوع', 'نکته‌های کلیدی', 'سؤال‌ها', 'مرور بعدی'] : ['Topic', 'Key concepts', 'Questions', 'Next review']] }; const template = templates[kind]; if (!template)
    return; const note = newNote(); note.title = template[0] + ' · ' + today(); note.category = template[1]; note.body = template[2].map(x => `<h2>${esc(x)}</h2><p><br></p>`).join(''); state.editingNote = note; renderAll(); }
function dismissContext() { root.querySelector('.rooz-context')?.remove(); }
function showContext(event) {
    const target = event.target;
    if (target.closest('input,textarea,[contenteditable],select,.modal-scrim,.ai-overlay'))
        return;
    const task = target.closest('.task-row');
    const routine = target.closest('.routine-card');
    const note = target.closest('.note-card[data-id]');
    const item = target.closest('[data-action="toggle-routine-item"]');
    let id = 0, date = '', options = [];
    if (item) {
        id = Number(item.dataset.id);
        date = item.dataset.date || today();
        options = [['toggle-routine-item', 'Toggle completion', 'تغییر وضعیت انجام', 'checkCircle']];
    }
    else if (task) {
        id = Number(task.dataset.taskId || task.querySelector('[data-id]')?.dataset.id);
        options = [['edit-task', 'Edit task', 'ویرایش کار', 'notes'], ['toggle-task', 'Toggle completion', 'تغییر وضعیت انجام', 'checkCircle'], ['move-task-today', 'Move to today', 'انتقال به امروز', 'sun'], ['move-task-tomorrow', 'Move to tomorrow', 'انتقال به فردا', 'moon'], ['duplicate-task', 'Duplicate task', 'تکثیر کار', 'plus'], ['focus-task', 'Focus on task', 'تمرکز روی کار', 'focus'], ['delete-task', 'Delete task', 'حذف کار', 'trash']];
    }
    else if (routine) {
        id = Number(routine.dataset.routineId);
        const r = snapshot.routines.find(x => x.id === id);
        options = [['edit-routine', 'Edit routine', 'ویرایش روتین', 'notes'], ['open-routine-history', 'Completion history', 'تاریخچه انجام', 'clock'], [r?.enabled ? 'pause-routine' : 'resume-routine', r?.enabled ? 'Pause' : 'Resume', r?.enabled ? 'توقف موقت' : 'ادامه', 'pause'], ['delete-routine', 'Delete routine', 'حذف روتین', 'trash']];
    }
    else if (note) {
        id = Number(note.dataset.id);
        options = [['open-note', 'Open note', 'بازکردن یادداشت', 'notes'], ['duplicate-note', 'Duplicate note', 'تکثیر یادداشت', 'plus'], ['copy-note', 'Copy note text', 'کپی متن یادداشت', 'list'], ['note-to-task', 'Create task from note', 'ساخت کار از یادداشت', 'checkCircle'], ['summarize-note', 'Summarize with AI', 'خلاصه‌سازی با هوش مصنوعی', 'sparkles'], ['delete-note-card', 'Delete note', 'حذف یادداشت', 'trash']];
    }
    else if (target.closest('.calendar-day')) {
        date = target.closest('.calendar-day')?.dataset.date || today();
        options = [['calendar-new-task', 'Add task on this date', 'افزودن کار در این تاریخ', 'plus'], ['calendar-new-routine', 'Add routine on this date', 'افزودن روتین در این تاریخ', 'routine'], ['open-autoplan', 'Plan this date', 'برنامه‌ریزی این تاریخ', 'sparkles']];
    }
    else if (target.closest('.app-header'))
        options = [['show-briefing', 'Iran briefing', 'گزارش ایران', 'sun'], ['anchor-window', 'Move to bottom-right', 'انتقال به پایین راست', 'pin'], ['toggle-fullscreen', 'Toggle fullscreen', 'تمام‌صفحه', 'expand'], ['open-settings', 'Preferences', 'تنظیمات', 'settings'], ['hide', 'Hide Rooz', 'پنهان‌کردن روز', 'x']];
    if (!options.length)
        return;
    event.preventDefault();
    dismissContext();
    const menu = document.createElement('div');
    menu.className = 'rooz-context';
    menu.setAttribute('role', 'menu');
    menu.dir = state.language === 'fa' ? 'rtl' : 'ltr';
    menu.innerHTML = options.map(([action, en, fa, ic]) => `<button role="menuitem" type="button" data-action="${action}" data-id="${id}" data-date="${esc(date)}">${icon(ic, 16)}<span>${state.language === 'fa' ? fa : en}</span></button>`).join('');
    root.appendChild(menu);
    menu.style.left = `${Math.max(6, Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 6))}px`;
    menu.style.top = `${Math.max(6, Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 6))}px`;
    menu.querySelector('button')?.focus();
}
root.addEventListener('contextmenu', showContext);
document.addEventListener('pointerdown', e => { if (!e.target.closest('.rooz-context'))
    dismissContext(); });
// Delegate resizing to the compositor; it preserves the opposite edge and handles DPI.
function refreshCityOptions(el) { const p = el.closest('.city-picker'); if (!p)
    return; const province = p.querySelector('[data-city-province]'); const select = p.querySelector('[data-city-select]'); const search = p.querySelector('[data-city-search]'); if (province && select && search)
    select.innerHTML = cityOptions(Number(province.value), select.value, search.value); }
root.addEventListener('change', e => { const el = e.target; if (el.matches('[data-city-province]'))
    refreshCityOptions(el); });
root.addEventListener('input', e => { const el = e.target; if (el.matches('[data-city-search]'))
    refreshCityOptions(el); });
let resizeQuietTimer = 0;
function resizing() { document.body.classList.add('rooz-resizing'); window.clearTimeout(resizeQuietTimer); resizeQuietTimer = window.setTimeout(() => document.body.classList.remove('rooz-resizing'), 180); }
window.addEventListener('resize', resizing, { passive: true });
root.addEventListener('pointerdown', e => { const edge = e.target.closest('[data-resize]'); if (edge && e.button === 0 && native && !state.expanded && snapshot.settings.window_frame !== 'native') {
    e.preventDefault();
    resizing();
    void backend.startResize(edge.dataset.resize || 'se').catch(err => toast(String(err)));
} });
function toast(message) { if (state.language === 'fa') {
    const translations = { 'Task saved': 'کار ذخیره شد', 'Could not save task': 'ذخیره کار ناموفق بود', 'Task deleted': 'کار حذف شد', 'Routine deleted': 'روتین حذف شد', 'Routine resumed': 'روتین فعال شد', 'Routine paused': 'روتین متوقف شد', 'Note saved': 'یادداشت ذخیره شد', 'Note deleted': 'یادداشت حذف شد', 'Could not update task': 'به‌روزرسانی کار ناموفق بود', 'Lovely, one less thing ✨': 'یک کار کمتر ✨', 'Markdown exported': 'خروجی مارک‌داون ذخیره شد', 'Preferences saved': 'تنظیمات ذخیره شد' };
    message = translations[message] || message;
} state.toast = message; document.querySelector('.toast')?.remove(); const shell = document.querySelector('.shell'); if (shell)
    shell.insertAdjacentHTML('beforeend', `<div class="toast">${icon('checkCircle', 17)} ${esc(message)}${lastCreatedTask && /^(Task saved|کار ذخیره شد)$/.test(message) ? ` <button type="button" data-action="undo-created-task">${state.language === 'fa' ? 'بازگشت' : 'Undo'}</button>` : ''}</div>`); window.clearTimeout(toastTimer); toastTimer = window.setTimeout(() => { state.toast = null; document.querySelector('.toast')?.remove(); }, lastCreatedTask ? 10000 : 2600); }
let hideTimer = 0;
function hideWindowAnimated() {
    if (!native)
        return;
    if (aiIsOpen())
        closeAssistant();
    window.clearTimeout(hideTimer);
    document.body.classList.add('corner-departure');
    hideTimer = window.setTimeout(() => { void backend.windowAction('hide'); document.body.classList.remove('corner-departure'); }, state.motion ? 190 : 0);
}
function setExpandedMode(full) {
    if (state.expanded === full && document.body.classList.contains('expanded-preview') === full)
        return;
    state.expanded = full;
    renderAll();
}
function renderAll() {
    document.body.classList.toggle('native-window-frame', native && snapshot.settings.window_frame === 'native');
    const openGroups = new Set([...root.querySelectorAll('[data-routine-group][open]')].map(x => x.dataset.routineGroup));
    const hadGroups = !!root.querySelector('[data-routine-group]');
    const previousScroll = root.querySelector('.scroll-area')?.scrollTop || 0;
    const capture = root.querySelector('#quick-title');
    if (capture)
        pendingCaptureDraft = capture.value;
    const pendingTitle = pendingCaptureDraft;
    const captureFocused = Boolean(capture && document.activeElement === capture);
    const caret = captureFocused ? capture?.selectionStart : null;
    const labOpen = Boolean(root.querySelector('[data-lab]')?.open);
    const briefOpen = Boolean(root.querySelector('.briefing-wrap')?.open);
    const weekOpen = Boolean(root.querySelector('.week-overview')?.open);
    const overdueOpen = Boolean(root.querySelector('.overdue-rescue details')?.open);
    // Keep an active microphone/chat panel in the DOM: removing it on each task
    // save interrupts focus and makes the interface appear to refresh repeatedly.
    const assistant = root.querySelector('.ai-overlay');
    assistant?.remove();
    root.innerHTML = render(snapshot, state);
    restoreFolds();
    if (hadGroups)
        root.querySelectorAll('[data-routine-group]').forEach(x => x.open = openGroups.has(x.dataset.routineGroup));
    const nextScroll = root.querySelector('.scroll-area');
    if (nextScroll)
        nextScroll.scrollTop = previousScroll;
    const quickInput = root.querySelector('#quick-title');
    if (quickInput) {
        quickInput.value = pendingTitle;
        if (captureFocused) {
            quickInput.focus();
            if (caret !== null && caret !== undefined)
                quickInput.setSelectionRange(caret, caret);
        }
    }
    const lab = root.querySelector('[data-lab]');
    if (lab)
        lab.open = labOpen;
    const brief = root.querySelector('.briefing-wrap');
    if (brief)
        brief.open = briefOpen;
    const week = root.querySelector('.week-overview');
    if (week)
        week.open = weekOpen;
    const overdue = root.querySelector('.overdue-rescue details');
    if (overdue)
        overdue.open = overdueOpen;
    // Browser auto-scrolling a control in a wide modal can shift absolutely
    // positioned widgets. Never retain a horizontal scroll on the app shell.
    const shell = root.querySelector('.shell');
    if (shell)
        shell.scrollLeft = 0;
    if (assistant && shell && aiIsOpen())
        shell.appendChild(assistant);
    if (state.editingNote) {
        root.querySelector('.shell')?.insertAdjacentHTML('beforeend', editorView(state.editingNote, state, snapshot));
        setupEditor(snapshot, state, () => { });
    }
    const body = document.body;
    body.classList.toggle('expanded-preview', state.expanded);
    body.classList.toggle('reduced-motion', !state.motion);
    body.classList.toggle('performance-eco', snapshot.settings.performance_mode === 'eco');
    body.setAttribute('lang', state.language);
    if (commandOpen)
        showCommandPalette();
    mountAssistant(root, snapshot, state.language, async () => { snapshot = await backend.bootstrap(); renderAll(); }, (view) => { if (['today', 'tomorrow', 'routines', 'calendar', 'notes', 'focus', 'insights'].includes(view))
        navigate(view); });
    root.querySelector('[autofocus]')?.focus();
}
function paintTaskResults() { const list = root.querySelector('#tasks-list'); if (!list)
    return; const result = dailyTaskResults(snapshot, state, appDate()); list.innerHTML = result.html; const count = root.querySelector('#task-result-count'); if (count)
    count.textContent = `${result.count} / ${result.total}`; }
function navigate(view) {
    if (view === state.view && !state.modal && !state.editingNote)
        return;
    if (aiIsOpen())
        closeAssistant();
    const hadOverlay = Boolean(state.modal || state.editingNote);
    const captureBeforeNav = root.querySelector('#quick-title');
    if (captureBeforeNav)
        pendingCaptureDraft = captureBeforeNav.value;
    const pendingCapture = pendingCaptureDraft;
    state.view = view;
    state.modal = null;
    if (view === 'insights')
        void loadStats();
    state.categoryFilter = 'All';
    const shell = root.querySelector('.shell');
    if (!shell || hadOverlay) {
        renderAll();
        return;
    }
    // Preserve the native window, assistant overlay, focus timer, and shell layers.
    // Only replace the section-specific workspace and dock: full root.innerHTML
    // teardown on each navigation caused visible delays in WebKitGTK.
    const fragment = document.createElement('div');
    fragment.innerHTML = render(snapshot, state);
    const next = fragment.querySelector('.shell');
    const workspace = next?.querySelector('.workspace');
    const dock = next?.querySelector('.app-dock');
    const oldWorkspace = shell.querySelector('.workspace');
    const oldDock = shell.querySelector('.app-dock');
    if (!workspace || !dock || !oldWorkspace || !oldDock) {
        renderAll();
        return;
    }
    oldWorkspace.replaceWith(workspace);
    oldDock.replaceWith(dock);
    shell.querySelector('.quick-add')?.remove();
    const nextQuick = next?.querySelector('.quick-add');
    if (nextQuick) {
        dock.before(nextQuick);
        const input = nextQuick.querySelector('#quick-title');
        if (input)
            input.value = pendingCapture;
    }
    shell.dataset.view = view;
    restoreFolds();
}
function appDate() { return state.view === 'tomorrow' ? offset(1) : state.view === 'calendar' ? state.selectedDate : today(); }
function parseCapture(raw, defaultDate) {
    const task = newTask(defaultDate);
    let title = raw;
    const time = title.match(/(?:^|\s)@([01]?\d|2[0-3]):([0-5]\d)(?=\s|$)/);
    if (time) {
        task.due_time = `${time[1].padStart(2, '0')}:${time[2]}`;
        title = title.replace(time[0], ' ');
    }
    const tomorrow = /(?:^|\s)(tomorrow|فردا)(?=\s|$)/i;
    if (tomorrow.test(title)) {
        task.due_date = offset(1);
        title = title.replace(tomorrow, ' ');
    }
    const category = title.match(/(?:^|\s)#([\p{L}\p{N}_-]+)/u);
    if (category) {
        const name = category[1].toLowerCase();
        task.category = name === 'work' ? 'Work' : name === 'study' ? 'Study' : name === 'ideas' ? 'Ideas' : name === 'personal' ? 'Personal' : category[1];
        title = title.replace(category[0], ' ');
    }
    const high = /(?:^|\s)!!(?=\s|$)/;
    if (high.test(title)) {
        task.priority = 2;
        title = title.replace(high, ' ');
    }
    const medium = /(?:^|\s)!(?=\s|$)/;
    if (medium.test(title)) {
        task.priority = 1;
        title = title.replace(medium, ' ');
    }
    task.title = title.replace(/\s+/g, ' ').trim();
    return task;
}
function setTask(task) {
    const idx = snapshot.tasks.findIndex(t => t.id === task.id);
    if (idx >= 0)
        snapshot.tasks[idx] = task;
    else
        snapshot.tasks.push(task);
}
async function updateTask(task) {
    if (taskSaving)
        return;
    taskSaving = true;
    try {
        const result = await backend.saveTask(task);
        setTask(result);
        lastCreatedTask = task.id ? null : result;
        if (quickDraftTitle !== null) {
            const quick = root.querySelector('#quick-title');
            if (quick?.value === quickDraftTitle)
                quick.value = '';
            if (pendingCaptureDraft === quickDraftTitle)
                pendingCaptureDraft = '';
            quickDraftTitle = null;
        }
        state.modal = null;
        state.editingTask = null;
        state.commandWarning = '';
        state.commandAlternatives = [];
        renderAll();
        toast('Task saved');
    }
    catch (error) {
        toast('Could not save task');
        console.error(error);
    }
    finally {
        taskSaving = false;
    }
}
function showTask(task) { state.editingTask = { ...task }; state.modal = 'task'; renderAll(); }
function showRoutine(routine) { state.editingRoutine = { ...routine }; state.modal = 'routine'; renderAll(); updateRoutinePreview(); }
let previewDebounce = 0;
function scheduleRoutinePreview() { window.clearTimeout(previewDebounce); previewDebounce = window.setTimeout(updateRoutinePreview, 125); }
function updateRoutinePreview() {
    const form = document.querySelector('#routine-form');
    const container = document.querySelector('#routine-next-preview');
    if (!form || !container)
        return;
    const data = new FormData(form);
    const r = { ...(state.editingRoutine || routineDraft(today())) };
    r.schedule_kind = String(data.get('schedule_kind') || r.schedule_kind);
    r.start_date = String(data.get('start_date') || r.start_date);
    const solar = String(data.get('start_date_solar') || '').trim();
    if (state.calendarSystem === 'jalali' && solar)
        r.start_date = solarToISO(solar) || r.start_date;
    r.interval_days = Number(data.get('interval_days') || 3);
    r.month_day = Number(data.get('month_day') || 1);
    r.weekdays_mask = Array.from({ length: 7 }, (_, i) => data.has(`weekday_${i}`) ? 1 << i : 0).reduce((a, b) => a | b, 0);
    const list = (key) => String(data.get(key) || '').split(/[,،\s]+/).map(Number).filter(n => Number.isInteger(n) && n > 0);
    const dates = (key) => String(data.get(key) || '').split(/[,،\s]+/).map(x => x.trim()).filter(Boolean).map(x => solarToISO(x) || x);
    r.rule_json = JSON.stringify({ calendar: String(data.get('rule_calendar') || 'gregorian'), parity: String(data.get('rule_parity') || 'all'), day_class: String(data.get('rule_day_class') || 'all'), weekend_days: String(data.get('rule_weekend') || '4').split(/[,،\s]+/).map(Number).filter(n => n >= 0 && n <= 6), months: list('rule_months'), month_days: list('rule_month_days'), include_dates: dates('rule_includes'), exclude_dates: dates('rule_excludes'), only_dates: data.get('rule_only_dates') === 'on' });
    if (r.schedule_kind === 'anytime') {
        container.textContent = state.language === 'fa' ? 'بدون تاریخ مشخص' : 'No fixed schedule';
        return;
    }
    let day = today();
    const found = [];
    for (let i = 0; i < 400 && found.length < 8; i++, day = shiftDay(day, 1)) {
        if (occursOn(r, day))
            found.push(dayLabel(day, state.language, { month: 'short', day: 'numeric' }));
    }
    container.innerHTML = found.length ? found.map(x => `<span>${esc(x)}</span>`).join('') : `<small>${state.language === 'fa' ? 'در بازه ۴۰۰ روزه نوبتی نیست' : 'No matching occurrence in 400 days'}</small>`;
}
function replaceRoutine(routine) { const index = snapshot.routines.findIndex(x => x.id === routine.id); if (index >= 0)
    snapshot.routines[index] = routine;
else
    snapshot.routines.unshift(routine); }
async function saveRoutine(routine, items) {
    try {
        const result = await backend.saveRoutinePlan(routine, items);
        replaceRoutine(result.routine);
        snapshot.routine_items = snapshot.routine_items.filter(x => x.routine_id !== result.routine.id).concat(result.items);
        state.modal = null;
        state.editingRoutine = null;
        renderAll();
        toast(state.language === 'fa' ? 'روتین ذخیره شد' : 'Routine saved');
    }
    catch (error) {
        console.error(error);
        toast(String(error));
    }
}
async function checkIn(id, date, undo = false) {
    try {
        if (undo)
            await backend.undoRoutine(id, date);
        else
            await backend.completeRoutine(id, date);
        // A linked sub-routine can complete several ancestors. Reload the native
        // snapshot for this less-frequent action, retaining exact history IDs.
        snapshot = await backend.bootstrap();
        renderAll();
        toast(undo ? (state.language === 'fa' ? 'ثبت انجام بازگردانده شد' : 'Check-in undone') : (state.language === 'fa' ? 'انجام روتین ثبت شد ✨' : 'Routine completed ✨'));
    }
    catch (error) {
        console.error(error);
        toast(String(error));
    }
}
async function loadNote(id) {
    const note = snapshot.notes.find(n => n.id === id);
    if (!note)
        return;
    state.editingNote = { ...note };
    renderAll();
}
async function closeNote() { if (busy)
    return; busy = true; try {
    await leaveEditor();
    state.editingNote = null;
    renderAll();
}
finally {
    busy = false;
} }
function buildDayProposal(date) {
    const now = new Date();
    const current = date === today() ? Math.ceil((now.getHours() * 60 + now.getMinutes()) / 15) * 15 : undefined;
    const lab = labProposal ? dayLab(snapshot, date, state.dayLabMode || 'normal', state.briefing || null) : null;
    state.dayPlan = proposeDay(snapshot, date, { start: state.planStart, end: state.planEnd, nowMinutes: current, limit: 12, ...(lab ? { capacity: Math.max(0, lab.budget - lab.routineMinutes - snapshot.tasks.filter(t => t.due_date === date && !t.done && t.due_time).reduce((n, t) => n + estimatedMinutes(t), 0)), extraBusy: lab.slots.map(s => ({ start: Math.max(0, s.start - bounded(snapshot.settings.day_lab_buffer, 10, 0, 60)), end: Math.min(1440, s.end + bounded(snapshot.settings.day_lab_buffer, 10, 0, 60)) })), useRoutineEstimates: true, bufferMinutes: bounded(snapshot.settings.day_lab_buffer, 10, 0, 60) } : {}) });
}
function openDayProposal(date, lab = false) {
    labProposal = lab;
    state.planStart = snapshot.settings.autoplan_start || '09:00';
    state.planEnd = snapshot.settings.autoplan_end || '20:00';
    try {
        buildDayProposal(date);
        state.modal = 'autoplan';
        renderAll();
    }
    catch (error) {
        toast(String(error));
    }
}
async function applyDayProposal(form) {
    const plan = state.dayPlan;
    if (!plan)
        return;
    const enteredStart = form.querySelector('[name="start"]')?.value || state.planStart;
    const enteredEnd = form.querySelector('[name="end"]')?.value || state.planEnd;
    if (enteredStart !== state.planStart || enteredEnd !== state.planEnd) {
        toast(state.language === 'fa' ? 'بازهٔ زمانی تغییر کرده؛ ابتدا محاسبهٔ دوباره را بزن' : 'Time window changed; use Replan before applying');
        return;
    }
    const selected = new FormData(form);
    const moves = plan.blocks.filter(b => selected.has('plan_' + b.taskId)).map(b => ({ id: b.taskId, due_time: b.at }));
    if (!moves.length) {
        toast(state.language === 'fa' ? 'حداقل یک مورد را انتخاب کن' : 'Select at least one block');
        return;
    }
    if (plan.date === today() && moves.some(m => {
        const now = new Date();
        return (toMinutes(m.due_time) ?? 0) < now.getHours() * 60 + now.getMinutes();
    })) {
        toast(state.language === 'fa' ? 'زمان برخی کارها گذشته است؛ دوباره محاسبه کن' : 'Some time slots are already past. Replan to refresh');
        return;
    }
    if (!confirm(state.language === 'fa' ? `${moves.length} کار در ${plan.date} زمان‌بندی شوند؟` : `Schedule ${moves.length} tasks on ${plan.date}?`))
        return;
    try {
        const changed = await backend.applyDayPlan(plan.date, moves);
        for (const task of changed)
            setTask(task);
        state.dayPlan = null;
        state.modal = null;
        renderAll();
        toast(state.language === 'fa' ? `${changed.length} کار زمان‌بندی شد` : `${changed.length} tasks scheduled`);
        void Promise.all([
            backend.saveSetting('autoplan_start', state.planStart),
            backend.saveSetting('autoplan_end', state.planEnd)
        ]).catch(error => console.warn('Planner preferences not persisted', error));
        snapshot.settings.autoplan_start = state.planStart;
        snapshot.settings.autoplan_end = state.planEnd;
    }
    catch (error) {
        toast(state.language === 'fa' ? 'برنامه به‌روز نیست؛ دوباره محاسبه کن' : 'Plan could not be applied; refresh suggestions');
        console.error(error);
    }
}
async function saveSettings(form) {
    const data = new FormData(form);
    const changes = { language: String(data.get('language') || 'en'), voice: String(data.get('voice') === 'on'), reminder_chime: String(data.get('reminder_chime') === 'on'), motion: String(data.get('motion') === 'on'), categories: String(data.get('categories') || 'Personal,Work,Study,Ideas'), performance_mode: String(data.get('performance_mode') || 'balanced'), iran_briefing: String(data.get('iran_briefing') === 'on'), iran_notifications: String(data.get('iran_notifications') === 'on') };
    for (const [key, def] of Object.entries({ iran_network_mode: 'auto', network_proxy_url: 'socks5h://127.0.0.1:10808', iran_timeout: '7', iran_retry_seconds: '180', window_frame: 'glass', window_dock: 'corner', day_lab_budget: '240', day_lab_step_minutes: '20', day_lab_buffer: '10', day_lab_prayer_minutes: '15' }))
        changes[key] = String(data.get(key) || def).trim();
    for (const key of ['iran_discovery', 'iran_browser_fallback', 'iran_browser_first', 'ai_auto_proxy', 'day_lab_enabled', 'day_lab_prayer'])
        changes[key] = String(data.get(key) === 'on');
    try {
        for (const [key, value] of Object.entries(changes)) {
            await backend.saveSetting(key, value);
            snapshot.settings[key] = value;
        }
        state.language = changes.language === 'fa' ? 'fa' : 'en';
        state.calendarSystem = state.language === 'fa' ? 'jalali' : 'gregorian';
        await backend.saveSetting('calendar_system', state.calendarSystem);
        snapshot.settings.calendar_system = state.calendarSystem;
        state.motion = changes.motion === 'true';
        state.modal = null;
        renderAll();
        if (native && !state.expanded)
            await backend.windowAction(changes.window_frame === 'glass' ? 'glass-frame' : 'native-frame');
        if (changes.iran_briefing === 'true')
            void refreshBriefing(true);
        toast(state.language === 'fa' ? 'تنظیمات ذخیره شد' : 'Preferences saved');
    }
    catch (error) {
        toast('Could not save settings');
        console.error(error);
    }
}
const calendarKey = 'rooz.calendar-view.v1';
function persistCalendar() { try {
    localStorage.setItem(calendarKey, JSON.stringify({ date: state.selectedDate, mode: state.calendarMode || 'month' }));
}
catch { } }
function restoreCalendar() { try {
    const c = JSON.parse(localStorage.getItem(calendarKey) || 'null');
    if (c && /^\d{4}-\d{2}-\d{2}$/.test(c.date) && ['day', 'week', 'month'].includes(c.mode)) {
        const d = new Date(c.date + 'T12:00:00');
        if (iso(d) === c.date) {
            state.selectedDate = c.date;
            state.calendarMonth = new Date(d.getFullYear(), d.getMonth(), 1);
            state.calendarMode = c.mode;
        }
    }
}
catch { } }
restoreCalendar();
function chooseDate(day) {
    state.selectedDate = day;
    persistCalendar();
    const dt = new Date(`${day}T12:00:00`);
    state.calendarMonth = dt;
    if (state.view !== 'calendar')
        state.view = 'calendar';
    renderAll();
}
function shiftMonth(delta) { state.calendarMonth = shiftCalendarMonth(state.calendarMonth, delta, state.calendarSystem === 'jalali' ? 'fa' : 'en'); renderAll(); }
function formatTime(seconds) { return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`; }
let focusSaving = false;
async function commitFocusSession() {
    if (focusSaving)
        return;
    focusSaving = true;
    const duration = state.focusDuration * 60;
    const began = state.focusSessionStartedAt || Math.floor((Date.now() - duration * 1000) / 1000);
    const taskId = state.focusTaskId || null;
    state.focusSessionStartedAt = 0;
    try {
        const result = await backend.logFocusSession(taskId, began, duration);
        snapshot.focus_sessions.unshift(result);
        if (snapshot.focus_sessions.length > 1500)
            snapshot.focus_sessions.length = 1500;
        toast(state.language === 'fa' ? 'جلسهٔ تمرکز ذخیره شد ✨' : 'Focus session saved ✨');
    }
    catch (error) {
        toast(state.language === 'fa' ? 'ثبت جلسهٔ تمرکز موفق نشد' : 'Could not save focus session');
        console.error(error);
    }
    finally {
        focusSaving = false;
        renderAll();
    }
}
function focusTick() {
    if (!state.focusRunning)
        return;
    const seconds = Math.max(0, Math.ceil((state.focusEnds - Date.now()) / 1000));
    state.focusRemaining = seconds;
    const label = document.querySelector('#focus-time');
    if (label)
        label.textContent = formatTime(seconds);
    const ring = document.querySelector('.focus-ring');
    if (ring)
        ring.style.setProperty('--progress', String(100 * (1 - seconds / (state.focusDuration * 60))));
    if (seconds === 0) {
        state.focusRunning = false;
        state.focusEnds = 0;
        renderAll();
        void commitFocusSession();
        try {
            const ctx = new AudioContext();
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            osc.frequency.value = 660;
            gain.gain.value = .045;
            osc.connect(gain).connect(ctx.destination);
            osc.start();
            osc.stop(ctx.currentTime + .18);
            osc.onended = () => void ctx.close();
        }
        catch { }
    }
}
function commandResults(query) {
    const q = query.toLocaleLowerCase();
    const entries = [
        { label: 'Go to Today', meta: 'Navigation', action: 'navigate-today' },
        { label: 'Tomorrow', meta: 'Navigation', action: 'navigate-tomorrow' },
        { label: 'Open Calendar', meta: 'Navigation', action: 'navigate-calendar' },
        { label: 'My Notes', meta: 'Navigation', action: 'navigate-notes' },
        { label: 'Start Focus', meta: 'Navigation', action: 'navigate-focus' },
        { label: 'Open Routines', meta: 'Navigation', action: 'navigate-routines' },
        { label: 'Autopilot my day', meta: 'Planner', action: 'open-autoplan' },
        { label: 'New Routine', meta: 'Create', action: 'add-routine' },
        { label: 'Add a task', meta: 'Create', action: 'add-task' },
        { label: 'Create a note', meta: 'Create', action: 'new-note' },
        ...snapshot.tasks.map(t => ({ label: t.title, meta: `Task · ${t.category}`, action: 'edit-task', id: t.id })),
        ...snapshot.notes.map(n => ({ label: n.title || 'Untitled', meta: `Note · ${n.category}`, action: 'open-note', id: n.id })),
        ...snapshot.routines.map(r => ({ label: r.title, meta: `Routine · ${r.category}`, action: 'edit-routine', id: r.id }))
    ];
    return entries.filter(x => `${x.label} ${x.meta}`.toLocaleLowerCase().includes(q)).slice(0, 9);
}
function renderPaletteResults(q) { return commandResults(q).map((r, i) => `<button class="palette-result ${i === 0 ? 'picked' : ''}" data-action="${r.action}" ${r.id ? `data-id="${r.id}"` : ''}><span class="palette-result-icon">${icon(r.action.startsWith('navigate') ? 'arrow' : r.meta.startsWith('Note') ? 'notes' : r.meta.startsWith('Task') ? 'checkCircle' : r.meta.startsWith('Routine') ? 'routine' : 'plus', 17)}</span><span><strong>${esc(r.label)}</strong><small>${esc(r.meta)}</small></span><span class="palette-enter">↵</span></button>`).join('') || '<div class="palette-empty">No matches yet.</div>'; }
function showCommandPalette() { commandOpen = true; document.querySelector('#command-overlay')?.remove(); document.querySelector('.shell')?.insertAdjacentHTML('beforeend', `<div id="command-overlay" class="command-scrim" data-action="close-palette"><div class="command-card"><label class="command-search">${icon('search', 20)}<input id="command-input" autocomplete="off" placeholder="Search tasks, notes, actions…" autofocus/><kbd>ESC</kbd></label><div id="command-results">${renderPaletteResults('')}</div><footer>ROOZ COMMAND CENTER <span>↑ ↓ TO NAVIGATE · ENTER TO OPEN</span></footer></div></div>`); document.querySelector('#command-input')?.focus(); }
function hidePalette() { commandOpen = false; document.querySelector('#command-overlay')?.remove(); }
function addChecklistLine(after, depth = 0, title = '', linkedId = null) {
    const list = document.querySelector('#routine-checklist-editor');
    if (!list)
        return;
    const html = routineChecklistEditorItem({ id: 0, routine_id: state.editingRoutine?.id || 0, title, details: '', required: true, position: list.children.length, weekdays_mask: 127, depth, linked_routine_id: linkedId }, state, snapshot);
    if (after)
        after.insertAdjacentHTML('afterend', html);
    else
        list.insertAdjacentHTML('beforeend', html);
    const inserted = (after ? after.nextElementSibling : list.lastElementChild);
    const input = inserted?.querySelector('.checklist-item-title');
    input?.focus({ preventScroll: true });
    // The routine editor is scrollable: keep the new entry and keyboard caret in
    // view even with 100+ items (the previous implementation left it offscreen).
    requestAnimationFrame(() => inserted?.scrollIntoView({ block: 'nearest', behavior: state.motion ? 'smooth' : 'instant' }));
}
function pasteChecklistLines(text, after) {
    const lines = text.split(/\r?\n/).map(s => s.replace(/^\s*(?:[-*•]|\d+[.)]|☐|☑)\s*/, '').trim()).filter(Boolean).slice(0, 150);
    const list = document.querySelector('#routine-checklist-editor');
    if (!list || !lines.length)
        return;
    const depth = Math.max(0, Math.min(3, Number(after?.dataset.depth || 0)));
    // Insert large clipboard lists as one DOM operation. Focusing and animating
    // every single line used to trigger hundreds of layouts while pasting.
    const content = lines.map((title, index) => routineChecklistEditorItem({ id: 0, routine_id: state.editingRoutine?.id || 0, title, details: '', required: true, position: list.children.length + index, weekdays_mask: 127, depth, linked_routine_id: null }, state, snapshot)).join('');
    if (after)
        after.insertAdjacentHTML('afterend', content);
    else
        list.insertAdjacentHTML('beforeend', content);
    const inserted = after ? Array.from(list.children).slice(Array.from(list.children).indexOf(after) + 1, Array.from(list.children).indexOf(after) + 1 + lines.length).at(-1) : list.lastElementChild;
    inserted?.querySelector('.checklist-item-title')?.focus({ preventScroll: true });
    requestAnimationFrame(() => inserted?.scrollIntoView({ block: 'nearest', behavior: state.motion ? 'smooth' : 'instant' }));
}
async function handleAction(target) {
    const action = target.dataset.action;
    const id = Number(target.dataset.id || 0);
    if (target.closest('.rooz-context'))
        dismissContext();
    if (!action)
        return;
    switch (action) {
        case 'apply-iran-city': {
            const picker = target.closest('.city-picker');
            const id = picker?.querySelector('[data-city-select]')?.value;
            if (!id)
                break;
            citySaveQueue = citySaveQueue.catch(() => { }).then(async () => { await backend.saveSetting('iran_city_id', id); snapshot.settings.iran_city_id = id; state.briefing = null; briefingPresented = ''; briefingDate = ''; paintBriefing(); if (!briefingInFlight)
                void refreshBriefing(true); });
            try {
                await citySaveQueue;
            }
            catch (e) {
                toast(String(e));
            }
            break;
        }
        case 'refresh-briefing':
            void refreshBriefing(true);
            break;
        case 'import-iran-page':
            root.querySelector('#iran-page-file')?.click();
            break;
        case 'copy-iran-diagnostics':
            try {
                await navigator.clipboard.writeText(JSON.stringify({ date: iranDate(), attempts: state.briefing?.attempts || [], error: state.briefingError || state.briefing?.prayer_error_detail || '', route: state.briefing?.route || '' }, null, 2));
                toast(state.language === 'fa' ? 'جزئیات کپی شد' : 'Diagnostics copied');
            }
            catch (e) {
                toast(String(e));
            }
            break;
        case 'occasion-task': {
            const date = target.dataset.date || '', title = target.dataset.title || '';
            if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !title)
                break;
            const task = newTask(date);
            task.title = title;
            task.details = 'Time.ir · ' + date;
            task.category = 'Personal';
            showTask(task);
            break;
        }
        case 'occasion-calendar': {
            const date = target.dataset.date || '';
            if (/^\d{4}-\d{2}-\d{2}$/.test(date))
                chooseDate(date);
            break;
        }
        case 'occasion-briefing':
            showBriefing();
            break;
        case 'batch-prayer-reminders': {
            if (busy)
                return;
            const drafts = prayerReminderBatch(state.briefing || null, snapshot.tasks, state.language);
            if (!drafts.length) {
                toast(state.language === 'fa' ? 'یادآوری جدیدی باقی نمانده' : 'No new prayer reminders remain');
                break;
            }
            if (!confirm((state.language === 'fa' ? 'این یادآوری‌ها افزوده شوند؟' : 'Add these prayer reminders?') + '\n' + drafts.map(t => `${t.due_date} ${t.due_time} · ${t.title}`).join('\n')))
                break;
            busy = true;
            let saved = 0;
            try {
                for (const draft of drafts) {
                    if (new Date(`${draft.due_date}T${draft.due_time}:00`) <= new Date())
                        continue;
                    if (snapshot.tasks.some(t => t.details === draft.details && t.due_date === draft.due_date && t.due_time === draft.due_time))
                        continue;
                    setTask(await backend.saveTask({ ...newTask(draft.due_date), ...draft }));
                    saved++;
                }
            }
            catch (e) {
                toast(String(e));
            }
            finally {
                busy = false;
                renderAll();
                toast(state.language === 'fa' ? `${saved} از ${drafts.length} یادآوری ذخیره شد` : `Saved ${saved} of ${drafts.length} reminders`);
            }
            break;
        }
        case 'focus-before-prayer': {
            const minutes = focusBeforeEvent(state.briefing || null);
            if (!minutes) {
                toast(state.language === 'fa' ? 'زمان کافی نیست' : 'Not enough time before the next verified event');
                break;
            }
            if (state.focusSessionStartedAt) {
                navigate('focus');
                toast(state.language === 'fa' ? 'ابتدا جلسه قبلی را تمام کنید' : 'Finish your existing focus session first');
                break;
            }
            state.focusDuration = minutes;
            state.focusRemaining = minutes * 60;
            state.focusTaskId = 0;
            navigate('focus');
            break;
        }
        case 'prayer-reminder': {
            const p = reminderDraft(state.briefing || null, target.dataset.prayer || '');
            if (!p) {
                toast(state.language === 'fa' ? 'این زمان گذشته یا تأیید نشده است.' : 'This time has passed or is unverified.');
                break;
            }
            const task = newTask(p.day);
            task.title = (state.language === 'fa' ? p.fa : p.en) + ' · ' + (state.briefing?.city || '');
            task.due_time = p.localTime;
            task.category = 'Personal';
            task.details = `Time.ir · ${state.briefing?.city_id ?? 234} · ${p.time} Asia/Tehran · ${state.briefing?.date}`;
            task.remind_before = 5;
            showTask(task);
            break;
        }
        case 'briefing-journal':
        case 'daily-review': {
            const note = newNote();
            note.title = (state.language === 'fa' ? 'روزنگار' : 'Daily journal') + ' · ' + (action === 'daily-review' ? today() : iranDate());
            note.category = 'Personal';
            const d = today(), tasks = snapshot.tasks.filter(t => t.due_date === d), done = tasks.filter(t => t.done), routines = snapshot.routine_completions.filter(c => c.occurrence_date === d), focus = Math.round(snapshot.focus_sessions.filter(f => iso(new Date(f.completed_at * 1000)) === d).reduce((sum, f) => sum + f.duration_seconds, 0) / 60);
            const fa = state.language === 'fa';
            const summary = fa ? `انجام‌شده: ${done.length}/${tasks.length} کار · ${routines.length} روتین · ${focus} دقیقه تمرکز` : `Completed: ${done.length}/${tasks.length} tasks · ${routines.length} routines · ${focus} focus minutes`;
            note.body = (action === 'briefing-journal' ? briefingDigest(state.briefing || null, state.language).split('\n').map(line => `<p>${esc(line)}</p>`).join('') : '') + `<p>${esc(summary)}</p><h2>${fa ? 'کارهای باقی‌مانده' : 'Remaining tasks'}</h2><ul>${tasks.filter(t => !t.done).map(t => `<li>${esc(t.title)}</li>`).join('')}</ul>` + `<h2>${state.language === 'fa' ? 'هدف امروز' : 'Today’s intention'}</h2><p><br></p><h2>${state.language === 'fa' ? 'مرور روز' : 'Daily reflection'}</h2><p><br></p>`;
            navigate('notes');
            state.editingNote = note;
            renderAll();
            break;
        }
        case 'copy-briefing':
            try {
                await navigator.clipboard.writeText(briefingDigest(state.briefing || null, state.language));
                toast(state.language === 'fa' ? 'گزارش کپی شد' : 'Briefing copied');
            }
            catch (e) {
                toast(String(e));
            }
            break;
        case 'show-briefing':
            showBriefing();
            break;
        case 'anchor-window':
            void backend.windowAction('anchor');
            break;
        case 'note-template':
            createTemplate(target.dataset.template || 'journal');
            break;
        case 'move-task-today':
        case 'move-task-tomorrow':
        case 'duplicate-task': {
            const task = snapshot.tasks.find(x => x.id === id);
            if (task) {
                const copy = { ...task };
                if (action === 'duplicate-task') {
                    copy.id = 0;
                    copy.done = false;
                    copy.alerted_for = '';
                    copy.snooze_until = 0;
                }
                else {
                    copy.due_date = action === 'move-task-today' ? today() : offset(1);
                    copy.alerted_for = '';
                    copy.snooze_until = 0;
                }
                await updateTask(copy);
            }
            break;
        }
        case 'duplicate-note': {
            const n = snapshot.notes.find(n => n.id === id);
            if (n) {
                state.editingNote = { ...n, id: 0, title: n.title + (state.language === 'fa' ? ' (کپی)' : ' (copy)') };
                renderAll();
            }
            break;
        }
        case 'copy-note': {
            const n = snapshot.notes.find(n => n.id === id);
            if (n) {
                try {
                    const doc = new DOMParser().parseFromString(n.body, 'text/html');
                    await navigator.clipboard.writeText(n.body_format === 'html' ? doc.body.textContent || '' : n.body);
                    toast(state.language === 'fa' ? 'کپی شد' : 'Copied');
                }
                catch (e) {
                    toast(String(e));
                }
            }
            break;
        }
        case 'note-to-task': {
            const n = snapshot.notes.find(n => n.id === id);
            if (n) {
                const task = newTask(today());
                task.title = n.title.slice(0, 250);
                task.details = (n.body_format === 'html' ? new DOMParser().parseFromString(n.body, 'text/html').body.textContent || '' : n.body).slice(0, 4000);
                showTask(task);
            }
            break;
        }
        case 'summarize-note': {
            const n = snapshot.notes.find(n => n.id === id);
            if (n && confirm(state.language === 'fa' ? 'متن این یادداشت برای خلاصه‌سازی به سرویس AI ارسال شود؟' : 'Send this note’s text to your configured AI provider for summarization?')) {
                const text = n.body_format === 'html' ? new DOMParser().parseFromString(n.body, 'text/html').body.textContent || '' : n.body;
                await openAssistant(false);
                await askAssistant((state.language === 'fa' ? 'این یادداشت را خلاصه کن و اقدام‌های بعدی را پیشنهاد بده:\n' : 'Summarize this note and suggest next actions:\n') + text.slice(0, 2300), true);
            }
            break;
        }
        case 'delete-note-card': {
            if (confirm(state.language === 'fa' ? 'یادداشت حذف شود؟' : 'Delete this note?')) {
                await backend.deleteNote(id);
                snapshot.notes = snapshot.notes.filter(n => n.id !== id);
                renderAll();
            }
            break;
        }
        case 'navigate':
            navigate(target.dataset.view);
            break;
        case 'navigate-today':
            hidePalette();
            navigate('today');
            break;
        case 'navigate-tomorrow':
            hidePalette();
            navigate('tomorrow');
            break;
        case 'navigate-calendar':
            hidePalette();
            navigate('calendar');
            break;
        case 'navigate-notes':
            hidePalette();
            navigate('notes');
            break;
        case 'navigate-focus':
            hidePalette();
            navigate('focus');
            break;
        case 'navigate-routines':
            hidePalette();
            navigate('routines');
            break;
        case 'view-tomorrow':
            navigate('tomorrow');
            break;
        case 'add-routine-item': {
            addChecklistLine();
            break;
        }
        case 'add-routine-subitem': {
            const row = target.closest('.checklist-edit-row');
            if (row)
                addChecklistLine(row, Math.min(3, Number(row.dataset.depth || 0) + 1));
            break;
        }
        case 'indent-routine-item':
        case 'outdent-routine-item': {
            const row = target.closest('.checklist-edit-row');
            if (!row)
                return;
            const next = Math.max(0, Math.min(3, Number(row.dataset.depth || 0) + (action === 'indent-routine-item' ? 1 : -1)));
            row.dataset.depth = String(next);
            row.style.setProperty('--nest', String(next));
            const label = row.querySelector('.checklist-nesting span');
            if (label)
                label.textContent = `${state.language === 'fa' ? 'سطح' : 'Level'} ${next + 1}`;
            break;
        }
        case 'paste-routine-items': {
            try {
                const text = await navigator.clipboard.readText();
                if (text.trim())
                    pasteChecklistLines(text);
                else
                    toast('Clipboard has no text');
            }
            catch {
                toast(state.language === 'fa' ? 'با Ctrl+V فهرست را در عنوان مورد وارد کنید' : 'Paste your lines into an item title using Ctrl+V');
            }
            break;
        }
        case 'remove-routine-item': {
            target.closest('.checklist-edit-row')?.remove();
            break;
        }
        case 'toggle-routine-item': {
            if (busy)
                return;
            busy = true;
            try {
                const date = target.dataset.date || today();
                const result = await backend.toggleRoutineItem(id, date);
                const item = snapshot.routine_items.find(x => x.id === id);
                if (!item)
                    return;
                for (const [itemId, checked] of result.affected_items || [[id, result.checked]]) {
                    const idx = snapshot.routine_item_completions.findIndex(x => x.item_id === itemId && x.occurrence_date === date);
                    if (checked && idx < 0)
                        snapshot.routine_item_completions.push({ id: optimisticCompletionId--, item_id: itemId, occurrence_date: date, completed_at: Date.now() / 1000 | 0 });
                    if (!checked && idx >= 0)
                        snapshot.routine_item_completions.splice(idx, 1);
                }
                for (const [routineId, whole] of result.affected_routines || [[item.routine_id, result.whole_complete]]) {
                    const idx = snapshot.routine_completions.findIndex(x => x.routine_id === routineId && x.occurrence_date === date);
                    const routine = snapshot.routines.find(x => x.id === routineId);
                    if (whole && idx < 0) {
                        snapshot.routine_completions.push({ id: optimisticCompletionId--, routine_id: routineId, occurrence_date: date, completed_at: Date.now() / 1000 | 0 });
                        if (routine)
                            routine.completion_count++;
                    }
                    if (!whole && idx >= 0) {
                        snapshot.routine_completions.splice(idx, 1);
                        if (routine)
                            routine.completion_count = Math.max(0, routine.completion_count - 1);
                    }
                }
                // Replace only affected routine sections; a full WebView teardown on each
                // checkbox used to reset scroll, redraw the assistant and cause lag.
                const fragment = document.createElement('div');
                fragment.innerHTML = render(snapshot, state);
                for (const selector of ['.daily-checklists', '.routine-portal', '.routine-grid', '.routine-week-plan']) {
                    const current = root.querySelector(selector), updated = fragment.querySelector(selector);
                    if (current && updated) {
                        if (selector === '.daily-checklists') {
                            const opened = new Set([...current.querySelectorAll('.daily-checklist-group[open]')].map(el => el.querySelector('strong')?.textContent));
                            updated.querySelectorAll('.daily-checklist-group').forEach(el => { el.open = opened.has(el.querySelector('strong')?.textContent); });
                        }
                        current.replaceWith(updated);
                    }
                }
            }
            catch (err) {
                toast(String(err));
            }
            finally {
                busy = false;
            }
            break;
        }
        case 'add-routine':
            hidePalette();
            {
                const r = routineDraft(appDate());
                if (state.view === 'calendar') {
                    r.schedule_kind = 'daily';
                    r.rule_json = JSON.stringify({ only_dates: true, include_dates: [appDate()] });
                }
                showRoutine(r);
            }
            break;
        case 'edit-routine':
            hidePalette();
            {
                const r = snapshot.routines.find(x => x.id === id);
                if (r)
                    showRoutine(r);
                break;
            }
        case 'routine-plan-day':
            state.routinePlanDate = target.dataset.date || today();
            renderAll();
            break;
        case 'routine-filter':
            state.routineFilter = (target.dataset.filter || 'all');
            renderAll();
            break;
        case 'complete-routine':
            await checkIn(id, target.dataset.date || today());
            break;
        case 'undo-routine':
            await checkIn(id, target.dataset.date || today(), true);
            break;
        case 'open-routine-history':
            state.historyRoutineId = id;
            state.modal = 'history';
            renderAll();
            break;
        case 'pause-routine':
        case 'resume-routine': {
            try {
                const r = await backend.setRoutineEnabled(id, action === 'resume-routine');
                replaceRoutine(r);
                renderAll();
                toast(r.enabled ? 'Routine resumed' : 'Routine paused');
            }
            catch (error) {
                toast(String(error));
            }
            break;
        }
        case 'delete-routine':
            if (confirm(state.language === 'fa' ? 'این روتین و تمام سوابق آن حذف شوند؟' : 'Delete this routine and all its check-in history permanently?')) {
                try {
                    await backend.deleteRoutine(id);
                    snapshot.routines = snapshot.routines.filter(r => r.id !== id);
                    snapshot.routine_completions = snapshot.routine_completions.filter(c => c.routine_id !== id);
                    state.editingRoutine = null;
                    state.modal = null;
                    renderAll();
                    toast('Routine deleted');
                }
                catch (error) {
                    toast(String(error));
                }
            }
            break;
        case 'fold-routines': {
            root.querySelectorAll('details[data-fold-key]').forEach(el => el.open = target.dataset.open === 'true');
            break;
        }
        case 'undo-created-task': {
            if (!lastCreatedTask)
                break;
            const previous = lastCreatedTask;
            const current = snapshot.tasks.find(t => t.id === previous.id);
            if (!current || JSON.stringify(current) !== JSON.stringify(previous)) {
                toast(state.language === 'fa' ? 'کار تغییر کرده؛ از ویرایشگر استفاده کنید' : 'Task changed; use its editor');
                break;
            }
            try {
                await backend.deleteTask(previous.id);
                lastCreatedTask = null;
                snapshot.tasks = snapshot.tasks.filter(t => t.id !== previous.id);
                renderAll();
                toast(state.language === 'fa' ? 'ثبت بازگردانده شد' : 'Creation undone');
            }
            catch (e) {
                toast(String(e));
            }
            break;
        }
        case 'add-task':
            hidePalette();
            showTask(newTask(appDate()));
            break;
        case 'edit-task':
            hidePalette();
            {
                const t = snapshot.tasks.find(x => x.id === id);
                if (t)
                    showTask(t);
                break;
            }
        case 'toggle-task': {
            if (togglingTasks.has(id))
                break;
            togglingTasks.add(id);
            try {
                const saved = await backend.toggleTask(id);
                setTask(saved);
                // Keep today's scroll and microphone panel alive while the task list and
                // progress indicator update. Most frequent interaction deserves no reload.
                if (state.view === 'calendar') {
                    renderAll();
                    break;
                }
                const fragment = document.createElement('div');
                fragment.innerHTML = render(snapshot, state);
                for (const selector of ['.progress-hero', '.tasks-list', '.section-title-row', '.category-chips', '#task-result-count']) {
                    const old = root.querySelector(selector), newNode = fragment.querySelector(selector);
                    if (old && newNode)
                        old.replaceWith(newNode);
                }
                if (saved.done)
                    toast('Lovely, one less thing ✨');
            }
            catch (err) {
                toast('Could not update task');
                console.error(err);
            }
            finally {
                togglingTasks.delete(id);
            }
            break;
        }
        case 'snooze-task':
            try {
                await backend.snooze(id, 5);
                state.modal = null;
                renderAll();
                toast('Reminder snoozed 5 minutes');
            }
            catch (e) {
                toast('Could not snooze reminder');
                console.error(e);
            }
            break;
        case 'carry-overdue': {
            const count = snapshot.tasks.filter(task => !task.done && task.recurrence === 'none' && task.due_date < today()).length;
            if (!count)
                return;
            if (!confirm(state.language === 'fa' ? `${Math.min(count, 2000)} کار عقب‌افتاده به امروز منتقل شوند؟` : `Move ${Math.min(count, 2000)} overdue tasks into today?`))
                return;
            try {
                const moved = await backend.carryOverdue();
                for (const task of moved)
                    setTask(task);
                renderAll();
                toast(state.language === 'fa' ? `${moved.length} کار به امروز منتقل شد` : `${moved.length} tasks carried into today`);
            }
            catch (e) {
                toast(String(e));
            }
            break;
        }
        case 'delete-task':
            if (confirm('Delete this task permanently?')) {
                await backend.deleteTask(id);
                snapshot.tasks = snapshot.tasks.filter(x => x.id !== id);
                state.modal = null;
                renderAll();
                toast('Task deleted');
            }
            break;
        case 'filter-category':
            state.categoryFilter = target.dataset.category || 'All';
            renderAll();
            break;
        case 'reset-task-filters':
            state.taskSearch = '';
            state.taskStatus = 'all';
            state.taskSort = 'manual';
            state.categoryFilter = 'All';
            renderAll();
            break;
        case 'dismiss-brief-arrival':
            target.closest('.brief-arrival')?.remove();
            break;
        case 'calendar-mode': {
            const m = target.dataset.mode;
            if (m === 'day' || m === 'week' || m === 'month') {
                state.calendarMode = m;
                persistCalendar();
                renderAll();
            }
            break;
        }
        case 'calendar-period':
            chooseDate(shiftDay(state.selectedDate, Number(target.dataset.delta || 0) * (state.calendarMode === 'week' ? 7 : 1)));
            break;
        case 'timeline-add': {
            const task = newTask(target.dataset.date || state.selectedDate);
            task.due_time = target.dataset.time || '';
            showTask(task);
            break;
        }
        case 'recover-tomorrow': {
            const date = offset(1);
            const lab = dayLab(snapshot, date, 'normal', state.briefing || null);
            const pending = snapshot.tasks.filter(t => !t.done && !t.due_time && t.recurrence === 'none' && t.due_date < today()).sort((a, b) => b.priority - a.priority || a.due_date.localeCompare(b.due_date));
            let found = false;
            for (const task of pending) {
                const gap = lab.gaps.find(g => g.end - g.start >= estimatedMinutes(task));
                if (!gap)
                    continue;
                const proposed = { ...task, due_date: date, due_time: lab.clock(gap.start), alerted_for: '', snooze_until: 0 };
                state.commandWarning = state.language === 'fa' ? `پیشنهاد جبران: ${estimatedMinutes(task)} دقیقه از بازه آزاد فردا؛ تاریخ و زمان را بررسی کنید.` : `Recovery proposal: ${estimatedMinutes(task)} minutes in tomorrow’s free window. Review before saving.`;
                state.commandAlternatives = [];
                showTask(proposed);
                found = true;
                break;
            }
            if (!found)
                toast(state.language === 'fa' ? 'کار عقب‌افتاده بدون ساعت که در بازه آزاد جا شود یافت نشد' : 'No eligible untimed overdue task fits a free window');
            break;
        }
        case 'calendar-today':
            chooseDate(today());
            break;
        case 'calendar-new-task':
            chooseDate(target.dataset.date || today());
            showTask(newTask(appDate()));
            break;
        case 'calendar-new-routine':
            chooseDate(target.dataset.date || today());
            {
                const r = routineDraft(appDate());
                r.schedule_kind = 'daily';
                r.rule_json = JSON.stringify({ only_dates: true, include_dates: [appDate()] });
                showRoutine(r);
            }
            break;
        case 'refresh-stats':
            await loadStats();
            break;
        case 'stats-range':
            state.statsRange = Number(target.dataset.range) || 30;
            renderAll();
            break;
        case 'export-stats': {
            const records = await backend.dailyStats();
            const csv = ['date,tasks_done,tasks_total,routines_done,routines_total,items_done,items_total,focus_seconds,actions', ...records.map(r => [r.date, r.tasks_done, r.tasks_total, r.routines_done, r.routines_total, r.items_done, r.items_total, r.focus_seconds, r.actions].join(','))].join('\n');
            await backend.saveExport('Rooz-daily-stats.csv', csv);
            toast('Statistics exported');
            break;
        }
        case 'review-stats': {
            const rows = await backend.dailyStats();
            const note = newNote();
            note.title = state.language === 'fa' ? 'مرور هفتگی' : 'Weekly review';
            note.body = rows.slice(0, 7).map(r => `<p>${esc(r.date)} · ${r.tasks_done}/${r.tasks_total} tasks · ${r.items_done}/${r.items_total} checklist · ${Math.round(r.focus_seconds / 60)}m</p>`).join('');
            state.editingNote = note;
            renderAll();
            break;
        }
        case 'toggle-companion':
            try {
                await backend.companion();
            }
            catch (e) {
                toast(String(e));
            }
            break;
        case 'tab-ai': {
            const fa = state.language === 'fa', day = appDate();
            const tasks = snapshot.tasks.filter(x => x.due_date === day && !x.done), plans = scheduledRoots(snapshot, day), notes = snapshot.notes;
            const label = dayLabel(day, state.language);
            let message = '';
            switch (state.view) {
                case 'today':
                case 'tomorrow':
                case 'calendar':
                    message = (fa ? `${label}: ${tasks.length} کار باز و ${plans.length} روتین. اول کارهای زمان‌دار و مهم را انتخاب کن.` : `${label}: ${tasks.length} open tasks and ${plans.length} scheduled routines. Start with timed and high-priority work.`) + '\n' + [...tasks.slice().sort((a, b) => b.priority - a.priority).slice(0, 4).map(t => t.title), ...plans.slice(0, 4).map(r => r.title)].join(' · ');
                    break;
                case 'routines':
                    message = fa ? `${plans.length} روتین مستقل امروز، ${snapshot.routine_items.length} مورد فعال در کتابخانه. روتین‌های پیوندی دوباره شمارش نمی‌شوند.` : `${plans.length} standalone routines today and ${snapshot.routine_items.length} active library steps. Included routines are not counted again.`;
                    break;
                case 'notes':
                    message = (fa ? `${notes.length} یادداشت در کتابخانه. از منوی کلیک راست برای خلاصه یا تبدیل به کار استفاده کن.` : `${notes.length} notes in your library. Use the note context menu to summarize or create a task.`);
                    break;
                case 'focus':
                    message = fa ? `پیشنهاد: یک جلسه ${tasks.length > 4 ? 15 : 25} دقیقه‌ای برای ${tasks[0]?.title || 'یک هدف مشخص'}.` : `Try a ${tasks.length > 4 ? 15 : 25}-minute session for ${tasks[0]?.title || 'one clear objective'}.`;
                    break;
                case 'insights': {
                    const rows = state.dailyRecords || [];
                    const done = rows.reduce((a, r) => a + r.items_done, 0), total = rows.reduce((a, r) => a + r.items_total, 0);
                    message = fa ? `${rows.length} روز ثبت شده، ${done} از ${total} مورد انجام شده. روزهای بدون ثبت نامشخص هستند.` : `${rows.length} observed days; ${done} of ${total} checklist steps completed. Unobserved days are unknown.`;
                    break;
                }
            }
            await showLocalAssistant(message);
            break;
        }
        case 'select-date':
            chooseDate(target.dataset.date || today());
            break;
        case 'toggle-calendar-system': {
            state.calendarSystem = state.calendarSystem === 'jalali' ? 'gregorian' : 'jalali';
            void backend.saveSetting('calendar_system', state.calendarSystem);
            renderAll();
            break;
        }
        case 'previous-month':
            shiftMonth(-1);
            break;
        case 'next-month':
            shiftMonth(1);
            break;
        case 'routine-preset': {
            const kind = target.dataset.preset || 'none';
            const form = document.querySelector('#routine-form');
            if (!form)
                return;
            const repeat = form.querySelector('[name="schedule_kind"]');
            const parity = form.querySelector('[name="rule_parity"]');
            const cl = form.querySelector('[name="rule_day_class"]');
            if (repeat)
                repeat.value = 'daily';
            if (parity)
                parity.value = kind === 'odd' || kind === 'even' ? kind : 'all';
            if (cl)
                cl.value = kind === 'weekend' || kind === 'workday' ? kind : 'all';
            repeat?.dispatchEvent(new Event('change', { bubbles: true }));
            updateRoutinePreview();
            break;
        }
        case 'open-ai':
            void openAssistant();
            break;
        case 'toggle-fullscreen': {
            try {
                const fullscreen = await backend.windowAction(state.expanded ? 'compact' : 'expand');
                setExpandedMode(fullscreen);
            }
            catch (e) {
                toast(String(e));
            }
            break;
        }
        case 'open-settings':
            state.modal = 'settings';
            renderAll();
            break;
        case 'lab-mode': {
            const mode = target.dataset.mode;
            if (mode === 'light' || mode === 'normal' || mode === 'deep') {
                state.dayLabMode = mode;
                renderAll();
            }
            break;
        }
        case 'lab-week':
            state.labForecast = !state.labForecast;
            renderAll();
            break;
        case 'lab-plan':
            openDayProposal(target.dataset.date || today(), true);
            break;
        case 'lab-focus':
            if (state.focusSessionStartedAt) {
                toast(state.language === 'fa' ? 'ابتدا جلسه قبلی را تمام کن' : 'Finish or reset the current focus session first');
                break;
            }
            state.focusTaskId = id;
            state.focusDuration = Number(target.dataset.minutes || 25);
            state.focusRemaining = state.focusDuration * 60;
            navigate('focus');
            break;
        case 'open-autoplan':
            openDayProposal(target.dataset.date || today());
            break;
        case 'refresh-autoplan': {
            const form = document.querySelector('#autoplan-form');
            if (!form)
                return;
            state.planStart = form.querySelector('[name="start"]')?.value || state.planStart;
            state.planEnd = form.querySelector('[name="end"]')?.value || state.planEnd;
            const start = toMinutes(state.planStart), end = toMinutes(state.planEnd);
            if (start === null || end === null || end - start < 60) {
                toast('Choose a planning window of at least one hour');
                break;
            }
            try {
                buildDayProposal(state.dayPlan?.date || today());
                renderAll();
            }
            catch (error) {
                toast(String(error));
            }
            break;
        }
        case 'dismiss-modal':
            quickDraftTitle = null;
            state.commandWarning = '';
            state.commandAlternatives = [];
            if (target.classList.contains('modal-scrim') || target.closest('button')) {
                state.modal = null;
                state.editingTask = null;
                state.editingRoutine = null;
                renderAll();
            }
            break;
        case 'toggle-expand': {
            const expanded = !state.expanded;
            try {
                const result = await backend.windowAction(expanded ? 'expand' : 'compact');
                setExpandedMode(result);
            }
            catch (e) {
                console.warn(e);
                toast('Window resizing unavailable');
            }
            break;
        }
        case 'hide':
            if (native)
                hideWindowAnimated();
            else
                toast('In the desktop app this hides Rooz to its tray');
            break;
        case 'export-data': {
            const kind = (document.querySelector('#export-format')?.value || 'sqlite');
            try {
                const path = kind === 'sqlite' ? await backend.backupDatabase() : await saveExport(snapshot, kind);
                toast(`${state.language === 'fa' ? 'ذخیره شد' : 'Saved'}: ${path.split('/').at(-1)}`);
            }
            catch (e) {
                toast(String(e));
            }
            break;
        }
        case 'import-data':
            document.querySelector('#import-file')?.click();
            break;
        case 'quit-native':
            if (native) {
                await backend.windowAction('quit');
            }
            else
                toast('Quit is available in the desktop app');
            break;
        case 'new-note':
            hidePalette();
            state.editingNote = newNote();
            renderAll();
            document.querySelector('#note-title')?.focus();
            break;
        case 'open-note':
            hidePalette();
            await loadNote(id);
            break;
        case 'close-note':
            await closeNote();
            break;
        case 'delete-note': {
            const noteId = state.editingNote?.id || 0;
            if (confirm(state.language === 'fa' ? 'یادداشت برای همیشه حذف شود؟' : 'Delete this note permanently?')) {
                if (noteId)
                    await backend.deleteNote(noteId);
                snapshot.notes = snapshot.notes.filter(n => n.id !== noteId);
                state.editingNote = null;
                renderAll();
                toast('Note deleted');
            }
            break;
        }
        case 'toggle-markdown':
            toggleMarkdown();
            break;
        case 'export-note':
            downloadNote();
            toast('Markdown exported');
            break;
        case 'apply-link':
            applyLink();
            break;
        case 'cancel-link':
            cancelLink();
            break;
        case 'open-url':
            try {
                await backend.openExternal(target.dataset.url || '');
            }
            catch {
                toast('Could not open URL');
            }
            break;
        case 'focus-task': {
            if (state.focusSessionStartedAt && state.focusTaskId !== id) {
                navigate('focus');
                toast(state.language === 'fa' ? 'ابتدا جلسهٔ قبلی را تمام یا بازنشانی کن' : 'Finish or reset the current session before switching tasks');
                break;
            }
            state.focusTaskId = id;
            navigate('focus');
            break;
        }
        case 'focus-duration':
            state.focusDuration = Number(target.dataset.minutes || 25);
            state.focusRemaining = state.focusDuration * 60;
            state.focusRunning = false;
            state.focusSessionStartedAt = 0;
            renderAll();
            break;
        case 'focus-toggle':
            if (state.focusRunning) {
                state.focusRemaining = Math.max(0, Math.ceil((state.focusEnds - Date.now()) / 1000));
                state.focusRunning = false;
            }
            else {
                if (!state.focusSessionStartedAt)
                    state.focusSessionStartedAt = Math.floor(Date.now() / 1000);
                state.focusEnds = Date.now() + state.focusRemaining * 1000;
                state.focusRunning = true;
            }
            renderAll();
            break;
        case 'focus-reset':
            state.focusRunning = false;
            state.focusRemaining = state.focusDuration * 60;
            state.focusSessionStartedAt = 0;
            renderAll();
            break;
        case 'close-palette':
            if (target.id === 'command-overlay')
                hidePalette();
            break;
    }
}
root.addEventListener('click', event => {
    const target = event.target.closest('[data-action]');
    if (target?.classList.contains('modal-scrim') && event.target !== target)
        return;
    if (target?.classList.contains('command-scrim') && event.target !== target)
        return;
    if (target)
        void handleAction(target);
});
root.addEventListener('submit', event => {
    const form = event.target;
    event.preventDefault();
    if (form.id === 'quick-form') {
        const input = form.querySelector('#quick-title');
        const item = parseCapture(input.value, form.dataset.date || today());
        if (!item.title) {
            input.focus();
            return;
        }
        try {
            const draft = quickCommand(input.value, form.dataset.date || today(), state.language);
            if (!draft) {
                toast(state.language === 'fa' ? 'برای حذف یا تغییر از کارت موردنظر استفاده کنید.' : 'Use the selected item’s actions for changes or deletion.');
                return;
            }
            draft.task.category = item.category;
            draft.task.priority = item.priority;
            draft.task.title = parseCapture(draft.task.title, draft.task.due_date).title;
            if (!draft.task.title) {
                toast(state.language === 'fa' ? 'عنوان کار را وارد کنید' : 'Enter a task title');
                return;
            }
            quickDraftTitle = input.value;
            showCommandDraft(draft);
        }
        catch (e) {
            toast(String(e));
        }
    }
    else if (form.id === 'autoplan-form') {
        void applyDayProposal(form);
    }
    else if (form.id === 'task-form') {
        const data = new FormData(form);
        const task = { ...(state.editingTask || newTask(appDate())) };
        task.title = String(data.get('title') || '').trim();
        task.details = String(data.get('details') || '');
        task.due_date = String(data.get('due_date') || today());
        if (state.calendarSystem === 'jalali') {
            const input = String(data.get('due_date_solar') || '').trim();
            if (input) {
                const iso = solarToISO(input);
                if (!iso) {
                    toast('Invalid Shamsi date');
                    return;
                }
                task.due_date = iso;
            }
        }
        task.due_time = String(data.get('command_time_choice') || data.get('due_time') || '');
        task.category = String(data.get('category') || 'Personal');
        task.priority = Number(data.get('priority') || 0);
        task.recurrence = String(data.get('recurrence') || 'none');
        task.remind_before = Number(data.get('remind_before') || 0);
        if (state.commandWarning && !data.get('command_time_confirm')) {
            toast(state.language === 'fa' ? 'ابتدا زمان را تأیید کنید' : 'Confirm the intended time');
            return;
        }
        if (state.commandAlternatives?.length && !task.due_time) {
            toast(state.language === 'fa' ? 'زمان را انتخاب کنید' : 'Select a time');
            return;
        }
        if (task.title)
            void updateTask(task);
    }
    else if (form.id === 'routine-form') {
        const data = new FormData(form);
        const r = { ...(state.editingRoutine || routineDraft(today())) };
        r.title = String(data.get('title') || '').trim();
        r.details = String(data.get('details') || '');
        r.category = String(data.get('category') || 'Personal').trim();
        r.schedule_kind = String(data.get('schedule_kind') || 'anytime');
        r.weekdays_mask = Array.from({ length: 7 }, (_, i) => data.has(`weekday_${i}`) ? (1 << i) : 0).reduce((a, b) => a | b, 0);
        r.interval_days = Number(data.get('interval_days') || 1);
        r.month_day = Number(data.get('month_day') || 1);
        r.start_date = String(data.get('start_date') || today());
        if (state.calendarSystem === 'jalali') {
            const input = String(data.get('start_date_solar') || '').trim();
            if (input) {
                const iso = solarToISO(input);
                if (!iso) {
                    toast('Invalid Shamsi start date');
                    return;
                }
                r.start_date = iso;
            }
        }
        r.due_time = String(data.get('due_time') || '');
        r.remind_before = Number(data.get('remind_before') || 0);
        r.enabled = data.get('enabled') === 'on';
        const nums = (name) => String(data.get(name) || '').replace(/[۰-۹]/g, c => String(c.charCodeAt(0) - 1776)).replace(/[٠-٩]/g, c => String(c.charCodeAt(0) - 1632)).split(/[,،\s]+/).map(x => Number(x)).filter(x => Number.isInteger(x) && x > 0);
        const dates = (name) => String(data.get(name) || '').split(/[,،\s]+/).map(x => x.trim()).filter(Boolean).map(x => solarToISO(x) || x);
        const rule = { calendar: String(data.get('rule_calendar') || 'gregorian'), parity: String(data.get('rule_parity') || 'all'), day_class: String(data.get('rule_day_class') || 'all'), weekend_days: String(data.get('rule_weekend') || '4').split(/[,،\s]+/).map(Number).filter(x => Number.isInteger(x) && x >= 0 && x <= 6), months: nums('rule_months'), month_days: nums('rule_month_days'), include_dates: dates('rule_includes'), exclude_dates: dates('rule_excludes'), only_dates: data.get('rule_only_dates') === 'on' };
        if (rule.months.some(x => x > 12) || rule.month_days.some(x => x > 31) || [...rule.include_dates, ...rule.exclude_dates].some(x => !/^\d{4}-\d\d-\d\d$/.test(x))) {
            toast('Check calendar rule values');
            return;
        }
        r.rule_json = JSON.stringify(rule);
        if (r.schedule_kind === 'weekly' && !r.weekdays_mask) {
            toast('Choose at least one weekday');
            return;
        }
        const items = [...form.querySelectorAll('.checklist-edit-row')].map((row, index) => {
            const title = row.querySelector('[name="checklist_title"]')?.value.trim() || '';
            const details = row.querySelector('[name="checklist_details"]')?.value.trim() || '';
            const mask = Array.from({ length: 7 }, (_, i) => row.querySelector(`[name="item_weekday_${i}"]`)?.checked ? 1 << i : 0).reduce((a, b) => a | b, 0);
            return { id: Number(row.dataset.itemId || 0), routine_id: r.id, title, details, position: index,
                required: Boolean(row.querySelector('[name="checklist_required"]')?.checked), weekdays_mask: mask,
                depth: Number(row.dataset.depth || 0), linked_routine_id: Number(row.querySelector('[name="linked_routine_id"]')?.value || 0) || null };
        });
        if (items.some(x => !x.title || !x.weekdays_mask)) {
            toast(state.language === 'fa' ? 'عنوان و حداقل یک روز برای هر مورد لازم است' : 'Every checklist item needs text and at least one weekday');
            return;
        }
        if (r.title)
            void saveRoutine(r, items);
    }
    else if (form.id === 'settings-form')
        void saveSettings(form);
});
root.addEventListener('input', event => {
    const input = event.target;
    if (input.closest('.routine-checklist-editor'))
        return;
    if (input.closest('#routine-form')) {
        if (input.name === 'start_date_solar') {
            const key = solarToISO(input.value);
            const target = document.querySelector('[name="start_date"]');
            if (key && target)
                target.value = key;
        }
        scheduleRoutinePreview();
        return;
    }
    if (input.closest('#task-form') && input.name === 'due_date_solar') {
        const key = solarToISO(input.value);
        const target = document.querySelector('[name="due_date"]');
        if (key && target)
            target.value = key;
    }
    if (input.id === 'quick-title') {
        pendingCaptureDraft = input.value;
        return;
    }
    if (input.id === 'task-search') {
        state.taskSearch = input.value;
        paintTaskResults();
        return;
    }
    if (input.id === 'note-search') {
        state.noteSearch = input.value;
        const grid = document.querySelector('.notes-grid');
        if (grid)
            grid.innerHTML = renderNoteCards(snapshot, state);
    }
    else if (input.id === 'routine-search') {
        state.routineSearch = input.value;
        const grid = document.querySelector('.routine-grid');
        if (grid)
            grid.innerHTML = renderRoutineResults(snapshot, state);
    }
    else if (input.id === 'command-input') {
        const results = document.querySelector('#command-results');
        if (results)
            results.innerHTML = renderPaletteResults(input.value);
    }
});
root.addEventListener('paste', event => {
    const field = event.target.closest('.checklist-item-title');
    if (!field)
        return;
    const pasted = event.clipboardData?.getData('text/plain') || '';
    if (!pasted.includes('\n'))
        return;
    event.preventDefault();
    const lines = pasted.split(/\r?\n/).map(v => v.trim()).filter(Boolean);
    field.value = lines.shift() || field.value;
    pasteChecklistLines(lines.join('\n'), field.closest('.checklist-edit-row') || undefined);
});
root.addEventListener('change', event => {
    const input = event.target;
    if (input.id === 'task-status') {
        state.taskStatus = input.value === 'open' ? 'open' : input.value === 'done' ? 'done' : 'all';
        paintTaskResults();
        return;
    }
    if (input.id === 'task-sort') {
        state.taskSort = input.value === 'time' ? 'time' : input.value === 'priority' ? 'priority' : 'manual';
        paintTaskResults();
        return;
    }
    if (input.id === 'note-list-category' || input.id === 'note-sort') {
        if (input.id === 'note-list-category')
            state.noteCategory = input.value;
        else
            state.noteSort = input.value;
        const grid = root.querySelector('.notes-grid');
        if (grid)
            grid.innerHTML = renderNoteCards(snapshot, state);
        return;
    }
    if (input.id === 'focus-target') {
        state.focusTaskId = Number(input.value) || 0;
        return;
    }
    if (input.id === 'iran-page-file') {
        const file = input.files?.[0];
        if (!file)
            return;
        if (file.size > 5_000_000) {
            toast('Saved page is too large');
            return;
        }
        if (briefingInFlight) {
            toast(state.language === 'fa' ? 'ابتدا دریافت جاری تمام شود' : 'Finish the current fetch before importing');
            return;
        }
        briefingInFlight = true;
        void file.text().then(text => backend.importIranPage(text)).then(v => { if (!currentBriefing(v, snapshot.settings.iran_city_id || "234"))
            throw Error('Saved page does not match current city and Iran date'); state.briefing = v; state.briefingError = undefined; state.briefingFailed = false; briefingDate = v.date; briefingLastAttempt = Date.now(); paintBriefing(); toast(state.language === 'fa' ? 'صفحه شهر انتخابی وارد شد' : 'Selected city page imported'); }).catch(e => toast(String(e))).finally(() => { briefingInFlight = false; });
        return;
    }
    if (input.id === 'import-file') {
        const file = input.files?.[0];
        if (!file || importRunning)
            return;
        input.value = '';
        if (file.size > 20_000_000) {
            toast('Backup is too large');
            return;
        }
        importRunning = true;
        void file.text().then(async (text) => {
            const data = parseImport(text, file.name);
            const summary = `${data.tasks.length} ${state.language === 'fa' ? 'کار' : 'tasks'} · ${data.routines.length} ${state.language === 'fa' ? 'روتین' : 'routines'} · ${data.notes.length} ${state.language === 'fa' ? 'یادداشت' : 'notes'}`;
            const isCalendar = /\.ics$/i.test(file.name);
            const policy = isCalendar ? (state.language === 'fa' ? 'کارهای کاملاً مشابه رد می‌شوند.' : 'Exact matching calendar tasks will be skipped.') : (state.language === 'fa' ? 'ورود مجدد ممکن است موارد تکراری ایجاد کند.' : 'Reimporting can create duplicates.');
            if (!confirm(summary + '\n' + (state.language === 'fa' ? 'ادغام بدون حذف داده‌های فعلی؟ ابتدا بکاپ کامل ساخته می‌شود.' : 'Merge without deleting current data? A full backup will be created first.') + ' ' + policy))
                return;
            await backend.backupDatabase();
            const result = await mergeImport(text, file.name, isCalendar);
            snapshot = await backend.bootstrap();
            state.modal = null;
            renderAll();
            toast(result);
        }).catch(e => toast(String(e))).finally(() => { importRunning = false; });
        return;
    }
    if (input.id === 'routine-schedule-select') {
        document.querySelectorAll('[data-repeat-field]').forEach(el => el.hidden = el.dataset.repeatField !== input.value);
        document.querySelectorAll('[data-anytime-help]').forEach(el => el.hidden = input.value !== 'anytime');
        const time = document.querySelector('#routine-form input[name="due_time"]');
        if (time)
            time.disabled = input.value === 'anytime';
        const reminder = document.querySelector('#routine-form select[name="remind_before"]');
        if (reminder)
            reminder.disabled = input.value === 'anytime';
    }
    if (input.closest('#routine-form')) {
        if (input.name === 'start_date' && input.value) {
            const solar = document.querySelector('[name="start_date_solar"]');
            if (solar)
                solar.value = isoToSolar(input.value);
        }
        if (input.name === 'start_date_solar' && input.value) {
            const key = solarToISO(input.value);
            const gregorian = document.querySelector('[name="start_date"]');
            if (key && gregorian)
                gregorian.value = key;
        }
        scheduleRoutinePreview();
    }
    if (input.closest('#task-form')) {
        if (input.name === 'due_date' && input.value) {
            const solar = document.querySelector('[name="due_date_solar"]');
            if (solar)
                solar.value = isoToSolar(input.value);
        }
        if (input.name === 'due_date_solar' && input.value) {
            const key = solarToISO(input.value);
            const gregorian = document.querySelector('[name="due_date"]');
            if (key && gregorian)
                gregorian.value = key;
        }
    }
});
// Interaction-driven 3D tilt, not a permanent animation loop.
let activeRoutineItem = null;
let glassFrame = 0;
root.addEventListener('pointermove', event => {
    if (!state.motion)
        return;
    const hero = event.target.closest('.progress-hero');
    if (!hero)
        return;
    const rect = hero.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width, y = (event.clientY - rect.top) / rect.height;
    if (glassFrame)
        cancelAnimationFrame(glassFrame);
    glassFrame = requestAnimationFrame(() => {
        hero.style.setProperty('--spot-x', `${Math.round(x * 100)}%`);
        hero.style.setProperty('--spot-y', `${Math.round(y * 100)}%`);
        hero.style.setProperty('--tilt-y', `${((x - .5) * 2.6).toFixed(2)}deg`);
        hero.style.setProperty('--tilt-x', `${((.5 - y) * 2).toFixed(2)}deg`);
    });
});
root.addEventListener('pointerout', event => {
    const hero = event.target.closest('.progress-hero');
    if (hero && !(event.relatedTarget instanceof Node && hero.contains(event.relatedTarget))) {
        hero.style.removeProperty('--tilt-x');
        hero.style.removeProperty('--tilt-y');
    }
});
root.addEventListener('dragstart', event => {
    const grip = event.target.closest('.checklist-item-grip');
    if (grip) {
        activeRoutineItem = grip.closest('.checklist-edit-row');
        if (event.dataTransfer) {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('text/plain', 'routine-checklist');
        }
        return;
    }
    const item = event.target.closest('.task-row');
    if (!item)
        return;
    if (item.getAttribute('draggable') !== 'true' || reorderPending) {
        event.preventDefault();
        return;
    }
    activeDrag = Number(item.dataset.taskId || 0);
    item.classList.add('dragging');
    if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(activeDrag));
    }
});
root.addEventListener('dragover', event => { if (activeRoutineItem && event.target.closest('.checklist-edit-row')) {
    event.preventDefault();
    return;
} const day = event.target.closest('.calendar-day,.timeline-slot'); if (day && activeDrag) {
    event.preventDefault();
    document.querySelectorAll('.drop-target').forEach(x => x.classList.remove('drop-target'));
    day.classList.add('drop-target');
    return;
} const item = event.target.closest('.task-row'); if (item && activeDrag) {
    event.preventDefault();
    document.querySelectorAll('.drop-target').forEach(x => x.classList.remove('drop-target'));
    item.classList.add('drop-target');
} });
root.addEventListener('dragend', () => { activeRoutineItem = null; activeDrag = 0; document.querySelectorAll('.dragging,.drop-target').forEach(x => x.classList.remove('dragging', 'drop-target')); });
root.addEventListener('drop', event => {
    const day = event.target.closest('.calendar-day,.timeline-slot');
    if (day && activeDrag) {
        event.preventDefault();
        const task = snapshot.tasks.find(t => t.id === activeDrag);
        const date = day.dataset.date;
        const time = day.dataset.time;
        activeDrag = 0;
        if (task && date && (date !== task.due_date || (time && time !== task.due_time))) {
            if (task.recurrence !== 'none') {
                toast(state.language === 'fa' ? 'برای تغییر سری تکرارشونده از ویرایشگر استفاده کنید' : 'Edit the recurring series explicitly');
                return;
            }
            const proposed = { ...task, due_date: date, due_time: time || task.due_time, alerted_for: '', snooze_until: 0 };
            state.commandWarning = state.language === 'fa' ? 'پیش‌نمایش جابه‌جایی؛ قبل از ذخیره تاریخ و ساعت را بررسی کنید.' : 'Move preview; review the date and time before saving.';
            state.commandAlternatives = [];
            showTask(proposed);
        }
        return;
    }
    const checklistTarget = event.target.closest('.checklist-edit-row');
    if (checklistTarget && activeRoutineItem) {
        event.preventDefault();
        if (checklistTarget !== activeRoutineItem) {
            const parent = checklistTarget.parentNode;
            parent?.insertBefore(activeRoutineItem, checklistTarget);
        }
        activeRoutineItem = null;
        return;
    }
    const item = event.target.closest('.task-row');
    if (!item || !activeDrag)
        return;
    event.preventDefault();
    if (reorderPending || ((state.view === 'today' || state.view === 'tomorrow') && !taskDragAllowed(state.taskSearch, state.taskStatus, state.taskSort, state.categoryFilter)))
        return;
    const before = Number(item.dataset.taskId || 0);
    const date = appDate();
    const subset = snapshot.tasks.filter(t => t.due_date === date).sort((a, b) => a.position - b.position).map(t => t.id);
    const from = subset.indexOf(activeDrag), to = subset.indexOf(before);
    if (from < 0 || to < 0 || from === to)
        return;
    const previous = new Map(snapshot.tasks.filter(t => t.due_date === date).map(t => [t.id, t.position]));
    subset.splice(from, 1);
    subset.splice(to, 0, activeDrag);
    subset.forEach((id, pos) => { const t = snapshot.tasks.find(t => t.id === id); if (t)
        t.position = pos; });
    reorderPending = true;
    void backend.reorder(subset).catch(error => { for (const t of snapshot.tasks)
        if (t.due_date === date && previous.has(t.id))
            t.position = previous.get(t.id); renderAll(); console.error(error); toast('Could not reorder'); }).finally(() => { reorderPending = false; });
    activeDrag = 0;
    renderAll();
});
root.addEventListener('mousedown', event => {
    if (event.button !== 0 || !native || state.expanded)
        return;
    const target = event.target;
    // Title bar is draggable even in the voice overlay. Never steal clicks from
    // close, tabs, buttons, form fields or navigation.
    if (target.closest('button,input,select,textarea,a,[data-action],[data-ai-action]'))
        return;
    if (target.closest('.app-header,.ai-top'))
        void backend.windowAction('drag').catch(() => { });
});
document.addEventListener('keydown', event => {
    const target = event.target;
    const editing = target.matches('input,textarea,[contenteditable="true"]');
    if (event.key === 'Enter' && target.matches('.checklist-item-title,.checklist-item-detail')) {
        event.preventDefault();
        const row = target.closest('.checklist-edit-row');
        addChecklistLine(row || undefined, Number(row?.dataset.depth || 0));
        return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && state.editingNote) {
        event.preventDefault();
        void flushEditor();
        toast('Note saved');
        return;
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'p' && !editing) {
        event.preventDefault();
        openDayProposal(today());
        return;
    }
    if (event.key === 'Escape' && root.querySelector('.rooz-context')) {
        dismissContext();
        event.preventDefault();
        return;
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'b' && !editing) {
        event.preventDefault();
        showBriefing();
        return;
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'n' && !editing) {
        event.preventDefault();
        navigate('notes');
        createTemplate('journal');
        return;
    }
    if (event.key === 'F11') {
        event.preventDefault();
        void backend.windowAction(state.expanded ? 'compact' : 'expand').then(setExpandedMode).catch(e => toast(String(e)));
        return;
    }
    if ((event.ctrlKey || event.metaKey) && event.altKey && event.code === 'Space') {
        event.preventDefault();
        void openAssistant(true);
        return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (state.editingNote) {
            (document.querySelector('[data-format="link"]') || null)?.click();
        }
        else
            showCommandPalette();
        return;
    }
    if (event.key === 'Escape') {
        if (aiIsOpen()) {
            closeAssistant();
            return;
        }
        if (commandOpen) {
            hidePalette();
            return;
        }
        if (state.editingNote) {
            void closeNote();
            return;
        }
        if (state.modal) {
            state.modal = null;
            renderAll();
            return;
        }
        if (native)
            hideWindowAnimated();
        return;
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === 'o') {
        event.preventDefault();
        navigate('today');
        const details = document.querySelector('.overdue-rescue details');
        if (details) {
            details.open = true;
            details.scrollIntoView({ block: 'nearest', behavior: state.motion ? 'smooth' : 'instant' });
        }
        return;
    }
    if (commandOpen) {
        if (event.key === 'Enter') {
            const item = document.querySelector('.palette-result.picked') || document.querySelector('.palette-result');
            if (item) {
                event.preventDefault();
                void handleAction(item);
            }
            return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            const items = [...document.querySelectorAll('.palette-result')];
            const i = Math.max(0, items.findIndex(x => x.classList.contains('picked')));
            items[i]?.classList.remove('picked');
            items[(i + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.classList.add('picked');
            event.preventDefault();
            return;
        }
        return;
    }
    if (editing || state.editingNote)
        return;
    if ((event.ctrlKey || event.metaKey) && /^[1-6]$/.test(event.key)) {
        event.preventDefault();
        navigate(['today', 'tomorrow', 'routines', 'calendar', 'notes', 'focus', 'insights'][Number(event.key) - 1]);
        return;
    }
    if (event.key === '/' && !event.ctrlKey) {
        event.preventDefault();
        if (state.view === 'notes')
            document.querySelector('#note-search')?.focus();
        else if (state.view === 'routines')
            document.querySelector('#routine-search')?.focus();
        else
            (document.querySelector('#task-search') || document.querySelector('#quick-title'))?.focus();
    }
    if (event.key.toLowerCase() === 'n' && !event.ctrlKey) {
        event.preventDefault();
        if (state.view === 'notes') {
            state.editingNote = newNote();
            renderAll();
        }
        else if (state.view === 'routines')
            showRoutine(routineDraft(today()));
        else
            showTask(newTask(appDate()));
    }
});
window.setInterval(() => { if (state.focusRunning)
    focusTick(); }, 260);
window.setInterval(() => { discardStaleBriefing(); const c = root.querySelector('[data-iran-clock]'); if (c)
    c.textContent = iranClock(); const countdown = root.querySelector('[data-prayer-countdown]'); if (countdown) {
    const d = dailyTools(state.briefing || null);
    countdown.textContent = d.next ? `${state.language === 'fa' ? d.next.fa : d.next.en} · ${durationLabel(d.minutes, state.language)}` : (state.language === 'fa' ? 'زمان دیگری باقی نمانده' : 'No later verified event');
    const future = new Set(verifiedPrayers(state.briefing || null).filter(p => p.at.getTime() > Date.now()).map(p => String(p.key)));
    root.querySelectorAll('[data-prayer-key]').forEach(el => { el.classList.toggle('next', el.dataset.prayerKey === d.next?.key); const button = el.querySelector('button'); if (button)
        button.hidden = !future.has(el.dataset.prayerKey || ''); });
    const focus = root.querySelector('[data-focus-before]');
    if (focus) {
        const mins = focusBeforeEvent(state.briefing || null);
        focus.hidden = !mins;
        if (mins)
            focus.textContent = state.language === 'fa' ? `تمرکز ${mins} دقیقه تا زمان بعدی` : `Focus ${mins}m before next event`;
    }
} if (!document.hidden && (!state.briefing?.prayers || state.briefing?.offline || briefingDate !== iranDate()))
    void refreshBriefing(); }, 30_000);
// Refresh when local calendar date changes after midnight (not every animation frame).
let lastDay = today();
window.setInterval(() => { if (today() !== lastDay) {
    lastDay = today();
    void backend.bootstrap().then(data => { snapshot = data; renderAll(); });
} }, 60_000);
async function init() {
    try {
        snapshot = await backend.bootstrap();
        state.language = snapshot.settings.language === 'fa' ? 'fa' : 'en';
        state.calendarSystem = state.language === 'fa' || snapshot.settings.calendar_system === 'jalali' ? 'jalali' : 'gregorian';
        state.motion = snapshot.settings.motion !== 'false';
    }
    catch (error) {
        console.error(error);
        root.innerHTML = `<section class="fatal-error"><h1>Rooz could not open its database</h1><p>${esc(String(error))}</p></section>`;
        return;
    }
    document.body.classList.add('corner-arrival');
    renderAll();
    void refreshBriefing();
    window.setTimeout(() => document.body.classList.remove('corner-arrival'), 520);
    if (native) {
        try {
            await window.__TAURI__?.event?.listen('rooz-window-mode', e => {
                setExpandedMode(Boolean(e.payload));
            });
            await window.__TAURI__?.event?.listen('rooz-window-hidden', () => { if (aiIsOpen())
                closeAssistant(); });
            await window.__TAURI__?.event?.listen('rooz-window-shown', () => {
                void refreshBriefing();
                window.clearTimeout(hideTimer);
                document.body.classList.remove('corner-departure');
                document.body.classList.remove('corner-arrival');
                void document.body.offsetWidth;
                document.body.classList.add('corner-arrival');
                window.setTimeout(() => document.body.classList.remove('corner-arrival'), 520);
            });
            await window.__TAURI__?.event?.listen('rooz-navigate', e => {
                const target = String(e.payload || '');
                if (target === 'briefing')
                    showBriefing();
                else if (target === 'new-task')
                    showTask(newTask(today()));
                else if (target === 'new-note') {
                    navigate('notes');
                    state.editingNote = newNote();
                    renderAll();
                }
                else if (target === 'voice')
                    void openAssistant(true);
                else if (target === 'ai')
                    void openAssistant(false);
                else if (target === 'companion')
                    void backend.companion();
                else if (target === 'settings') {
                    state.modal = 'settings';
                    renderAll();
                }
                else if (['today', 'tomorrow', 'routines', 'calendar', 'notes', 'focus', 'insights'].includes(target))
                    navigate(target);
            });
            if (await backend.takeVoicePending())
                await openAssistant(true);
            // Warm Vosk once in the background; the first microphone command should
            // not wait for model initialization after recording finishes.
            // Warm the model only when the user opens voice; avoid startup CPU/RAM load.
        }
        catch (e) {
            console.warn('AI shortcut listener:', e);
        }
    }
}
initAssistant(root);
void init();

__mods.app = {};
})();
Object.assign(window,__mods.routines,__mods.solar,{parseVoiceRoutine:__mods.assistant.parseRoutine});