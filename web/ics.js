/** Loss-aware iCalendar subset. Unsupported rules are rejected, never silently flattened. */
import { newTask } from './backend.js';
const unescapeText = (s) => s.replace(/\\([nN,;\\])/g, (_, c) => c.toLowerCase() === 'n' ? '\n' : c);
export function foldIcs(line) { let out = '', bytes = 0; const encoder = new TextEncoder(); for (const c of line) {
    const n = encoder.encode(c).length;
    if (bytes + n > 75) {
        out += '\r\n ';
        bytes = 1;
    }
    out += c;
    bytes += n;
} return out; }
export function parseIcs(text) {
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
