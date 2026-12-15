import { backend, native } from './backend.js';
import { localPlanAnswer } from './plan_answers.js';
import { scheduledRoots } from './routines.js';
const $ = (id) => document.getElementById(id);
const pet = $('pet'), message = $('message'), input = $('question');
let lang = 'en', paused = false, visible = true, busy = false, speaking = false, station = 2, activity = 0, answer = '', autoSpeak = false, slow = false;
let data = null;
const tr = (en, fa) => lang === 'fa' ? fa : en;
function mood(m) { pet.dataset.mood = paused ? 'quiet' : m; }
function say(text, m = 'happy') { answer = text; message.textContent = text; message.dir = lang === 'fa' ? 'rtl' : 'ltr'; mood(m); }
function labels() { document.documentElement.lang = lang; input.dir = lang === 'fa' ? 'rtl' : 'ltr'; input.placeholder = tr('Ask me…', 'از من بپرس…'); $('auto').textContent = autoSpeak ? tr('Auto on', 'خودکار') : tr('Auto off', 'دستی'); $('auto').setAttribute('aria-pressed', String(autoSpeak)); $('pace').textContent = slow ? '0.83×' : '1×'; $('language').textContent = lang === 'fa' ? 'EN' : 'FA'; $('agenda').textContent = tr('Today', 'امروز'); $('voice').textContent = tr('Mic', 'صدا'); $('speak').textContent = speaking ? tr('Stop', 'توقف') : tr('Speak', 'بخوان'); $('walk').textContent = tr('Move', 'حرکت'); $('pause').textContent = paused ? tr('Resume', 'ادامه') : tr('Pause', 'مکث'); }
async function fresh() { data = await backend.bootstrap(); return data; }
function localDay() { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
async function agenda() { try {
    const s = await fresh(), day = localDay(), tasks = s.tasks.filter(t => !t.done && t.due_date === day), roots = scheduledRoots(s, day).filter(r => !s.routine_completions.some(c => c.routine_id === r.id && c.occurrence_date === day));
    say(tr(`${tasks.length} open tasks · ${roots.length} routines.`, `${tasks.length} کار باز · ${roots.length} روتین.`) + '\n' + [...tasks.map(t => t.title), ...roots.map(r => r.title)].slice(0, 5).join(' · '));
}
catch (e) {
    say(String(e), 'quiet');
} }
async function speak() { if (speaking) {
    await backend.stopLocalSpeech();
    return;
} if (!answer)
    return; speaking = true; labels(); mood('speaking'); try {
    if (native)
        await window.__TAURI__.core.invoke('companion_speak', { text: answer.slice(0, 800), language: lang, slow });
}
catch (e) {
    message.textContent = tr('Install a local Piper voice to speak. ', 'صدای محلی پایپر را نصب کنید. ') + String(e);
}
finally {
    speaking = false;
    labels();
    mood('idle');
} }
async function ask(q) { if (!q.trim() || busy)
    return; busy = true; mood('thinking'); message.textContent = tr('Thinking…', 'در حال فکر…'); try {
    const s = await fresh();
    const local = localPlanAnswer(q, s, localDay());
    if (local !== null) {
        say(local);
        if (autoSpeak && visible && !paused)
            void speak();
        return;
    }
    if (!confirm(tr('Send this text to your configured AI provider? Local retrieval follows your AI privacy setting.', 'این متن به سرویس هوش مصنوعی انتخابی ارسال شود؟ ارسال اطلاعات محلی تابع تنظیمات حریم خصوصی است.'))) {
        say(tr('Kept offline.', 'آفلاین ماند.'));
        return;
    }
    const reply = await backend.aiChat(tr('Reply in English. ', 'به فارسی پاسخ بده. ') + q, false);
    say(reply.answer);
    if (autoSpeak && visible && !paused)
        void speak();
}
catch (e) {
    say(String(e), 'quiet');
}
finally {
    busy = false;
} }
async function move() { if (!native || paused || busy || speaking)
    return; station = (station + 1) % 3; mood('walk'); try {
    await window.__TAURI__.core.invoke('companion_step', { station: ['left', 'middle', 'right'][station] });
}
catch (e) {
    say(String(e), 'quiet');
} window.setTimeout(() => { if (pet.dataset.mood === 'walk')
    mood('idle'); }, 1500); }
$('auto').onclick = () => { autoSpeak = !autoSpeak; labels(); };
$('pace').onclick = () => { slow = !slow; labels(); };
$('ask').addEventListener('submit', e => { e.preventDefault(); const q = input.value; input.value = ''; void ask(q); });
$('agenda').onclick = () => void agenda();
$('voice').onclick = () => { if (native)
    void window.__TAURI__.core.invoke('companion_open', { voice: true }); };
$('speak').onclick = () => void speak();
$('walk').onclick = () => void move();
$('hide').onclick = () => { void backend.stopLocalSpeech(); void backend.companion(); };
$('wave').onclick = () => { say(tr('Hello! Ready when you are.', 'سلام! هر وقت آماده‌ای من اینجا هستم.')); };
$('pause').onclick = () => { paused = !paused; labels(); mood('idle'); };
let expression = 0;
$('mood').onclick = () => { const choices = [['happy', tr('You’ve got this!', 'از پسش برمی‌آیی!')], ['sad', tr('Some days are hard. One small step is enough.', 'بعضی روزها سخت‌اند. یک قدم کوچک کافی است.')], ['surprised', tr('Wow! What shall we try next?', 'وای! قدم بعدی چیست؟')], ['quiet', tr('I’ll stay quiet for a while.', 'کمی آرام می‌مانم.')]]; const [m, text] = choices[expression++ % choices.length]; say(text, m); };
$('language').onclick = () => { lang = lang === 'en' ? 'fa' : 'en'; labels(); void agenda(); };
if (native) {
    void window.__TAURI__?.event?.listen('rooz-companion-visibility', e => { visible = Boolean(e.payload); if (!visible) {
        mood('quiet');
        if (speaking)
            void backend.stopLocalSpeech();
    }
    else
        void agenda(); });
    void fresh().then(s => { lang = s.settings.language === 'fa' ? 'fa' : 'en'; labels(); void agenda(); }).catch(() => { });
    void window.__TAURI__?.event?.listen('rooz-companion-reminder', e => { if (paused || !visible)
        return; say(tr('A reminder for you: ', 'یادآوری: ') + String(e.payload), 'reminder'); if (autoSpeak && !speaking && !busy)
        void speak(); });
}
// Low frequency and opt-out; do not activate microphone or send network traffic autonomously.
window.setInterval(() => { if (!visible || document.hidden || paused || busy || speaking || Date.now() - activity < 180000)
    return; activity = Date.now(); void agenda(); void move(); }, 180000);
labels();
