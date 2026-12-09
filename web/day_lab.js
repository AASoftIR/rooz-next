import { scheduledRoots } from './routines.js';
import { minutes, estimatedMinutes, clock } from './autoplan.js';
import { verifiedPrayers } from './day_tools.js';
export const bounded = (raw, def, min, max) => { const n = Number(raw); return raw === undefined || raw === null || raw === '' || !Number.isFinite(n) ? def : Math.min(max, Math.max(min, Math.round(n))); };
export function routineWork(snapshot, date, stepMinutes) {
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
export function dayLab(snapshot, date, mode = 'normal', briefing = null, now = new Date()) {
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
