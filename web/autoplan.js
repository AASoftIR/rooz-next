import { occursOn, scheduledRoots } from './routines.js';
export function minutes(time) {
    const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}
export function clock(value) { return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`; }
export function estimatedMinutes(task) {
    const explicit = /(?:^|\s)(?:@|\[)(15|20|25|30|40|45|50|60|75|90|120)m(?:\]|\b)/i.exec(task.details);
    return explicit ? Number(explicit[1]) : task.priority >= 2 ? 50 : task.priority === 1 ? 40 : 25;
}
/**
 * A deliberately conservative deterministic scheduler. Existing times and
 * dated routines are treated as immutable commitments. It never modifies
 * recurring tasks, already completed work, or future dates. The backend
 * validates every edit again before applying the proposed moves atomically.
 */
export function proposeDay(snapshot, date, options = {}) {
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
export function taskDateCounts(tasks) {
    const counts = new Map();
    for (const task of tasks)
        counts.set(task.due_date, (counts.get(task.due_date) || 0) + 1);
    return counts;
}
