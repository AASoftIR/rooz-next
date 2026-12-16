import { taskDragAllowed } from './task_filters.js';
import { quickCommand } from "./quick_command.js";
import { cityOptions, cityName } from "./cities.js";
import { dayLab, bounded } from "./day_lab.js";
import { briefingDigest, dailyTools, durationLabel, reminderDraft, focusBeforeEvent, verifiedPrayers, prayerReminderBatch } from './day_tools.js';
import { briefingView, currentBriefing, iranClock, iranDate, occasionDayView, occasionRadar } from './briefing.js';
import { backend, newTask, newNote, offset, iso, native } from './backend.js';
import { routineDraft, occursOn, shiftDay, scheduledRoots } from './routines.js';
import { shiftCalendarMonth, solarToISO, isoToSolar } from './solar.js';
import { aiIsOpen, openAssistant, askAssistant, showLocalAssistant, setBriefingProvider, setTaskCommandHandler, closeAssistant, initAssistant, mountAssistant } from './assistant.js';
import { render, dailyTaskResults, renderRoutineResults, renderNoteCards, labView, routineChecklistEditorItem, icon, esc, today, dayLabel } from './views.js';
import { editorView, setupEditor, leaveEditor, flushEditor, toggleMarkdown, applyLink, cancelLink, downloadNote } from './editor.js';
import { saveExport, mergeImport, parseImport } from './transfer.js';
import { proposeDay, estimatedMinutes, minutes as toMinutes } from './autoplan.js';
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
