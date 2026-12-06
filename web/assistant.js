/** Rooz AI studio: opt-in provider routing, local lexical RAG and hands-free microphone workflow. */
import { backend, newTask, native } from './backend.js';
import { esc, icon } from './views.js';
import { routineDraft, occursOn } from './routines.js';
import { briefingAnswer } from './briefing.js';
import { localPlanAnswer } from './plan_answers.js';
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
export function setBriefingProvider(provider) { getBriefing = provider; }
const t = (en, fa) => lang === 'fa' ? fa : en;
const setting = (key, def = '') => data?.settings?.[key] ?? def;
function row(role, text) { messages.push({ role, text }); if (messages.length > 60)
    messages.splice(0, messages.length - 60); }
export function aiIsOpen() { return open; }
export function mountAssistant(container, snapshot, language, refresh, navigate) {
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
    return starting ? t('Loading local voice model…', 'در حال بارگذاری مدل محلی…') : voiceTesting ? t('Testing microphone…', 'در حال آزمایش میکروفون…') : speaking ? t('Speaking…', 'در حال پاسخ صوتی…') : busy ? t('Understanding your words…', 'در حال تشخیص گفتار…') : recording ? t('Listening for speech…', 'منتظر شنیدن گفتار…') : flow === 'wake' ? t('Say “help” to activate', 'برای شروع «help» بگویید') : flow === 'collect' ? t('Describe the task, then say “finish”', 'کار را توضیح دهید و سپس بگویید «finish»') : flow === 'confirm_add' || flow === 'confirm_add_routine' || flow === 'confirm_delete' || flow === 'confirm_complete' || flow === 'confirm_routine_details' ? t('Say “OK”, “wrong”, or “stop”', 'بگویید «تأیید»، «اشتباه» یا «توقف»') : t('Ready to start', 'آماده برای شروع');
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
                const isRunning = recording || flow !== 'idle';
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
  <header class="ai-top"><div class="ai-symbol">${icon('sparkles', 22)}</div><span><strong>Rooz <em>Intelligence</em></strong><small>${t('Local context · Your choice of AI', 'اطلاعات محلی · انتخاب هوش مصنوعی با شما')} · v0.5.3</small></span><button type="button" class="icon-button" data-ai-action="close" title="Close">${icon('x', 19)}</button></header>
  <div class="ai-tabs">${button('chat', 'Chat', icon('notes', 15) + ' ' + t('Chat', 'گفتگو'), mode === 'chat')}${button('voice', 'Voice', icon('volume', 15) + ' ' + t('Voice', 'صدا'), mode === 'voice')}${button('settings', 'Settings', icon('settings', 15) + ' ' + t('Settings', 'تنظیمات'), mode === 'settings')}</div>
  ${content}
  <div class="ai-notices">${notices()}</div>
 </div></section>`);
    const transcript = root.querySelector('.ai-messages');
    if (transcript)
        transcript.scrollTop = transcript.scrollHeight;
}
function renderChat() {
    return `<div class="ai-intro"><span class="eyebrow">${t('ASK • PLAN • REFLECT', 'پرسش • برنامه‌ریزی • مرور')}</span><h2>${t('Think with your day.', 'همراه هوشمند روزت.')}</h2><p>${t('Ask about your schedule or brainstorm using your notes. Your private context is sent only if you enable RAG.', 'از برنامه‌ها و یادداشت‌ها بپرسید. اطلاعات خصوصی فقط در صورت فعال کردن RAG ارسال می‌شود.')}</p><div class="ai-quick-prompts"><button type="button" data-ai-action="quick-ask" data-prompt="${t('What tasks today?', 'کارهای امروز')} ">${icon('checkCircle', 13)} ${t('Today', 'امروز')}</button><button type="button" data-ai-action="quick-ask" data-prompt="${t('Show overdue tasks', 'کارهای عقب افتاده')}">${icon('clock', 13)} ${t('Overdue', 'عقب‌افتاده')}</button><button type="button" data-ai-action="quick-ask" data-prompt="${t('Show my routines', 'نمایش روتین ها')}">${icon('routine', 13)} ${t('Routines', 'روتین‌ها')}</button><button type="button" data-ai-action="quick-ask" data-prompt="${t('Qom prayer times', 'اوقات شرعی قم')}">${icon('sun', 13)} ${t('Qom briefing', 'اوقات قم')}</button><button type="button" data-ai-action="quick-ask" data-prompt="${t('This week', 'این هفته')}">${icon('calendar', 13)} ${t('Week', 'هفته')}</button></div></div>
 <div class="ai-messages" aria-live="polite">${messages.length ? messages.map(m => `<div class="ai-bubble ${m.role}">${m.role === 'assistant' ? icon('sparkles', 15) : ''}<div>${markdown(m.text)}</div></div>`).join('') : `<div class="ai-empty">${icon('flower', 28)}<strong>${t('What shall we tackle?', 'از کجا شروع کنیم؟')}</strong><small>${t('Try “What should I prioritize today?” or open Voice.', 'مثلاً «امروز روی چه چیزی تمرکز کنم؟»')}</small></div>`}</div>
 <form id="ai-chat-form" class="ai-chat-form"><textarea name="message" rows="2" maxlength="3000" placeholder="${t('Ask Rooz…', 'از روز بپرس…')}" required ${busy ? 'disabled' : ''}></textarea><button class="ai-send" type="submit" ${busy ? 'disabled' : ''}>${busy ? '<span class="ai-spinner"></span>' : icon('arrow', 20)}</button></form>
 <footer class="ai-footer">${icon('info', 13)} ${t('Check AI answers before acting. Nothing is edited by chat replies.', 'پاسخ هوش مصنوعی را بررسی کنید؛ گفتگو چیزی را بدون تأیید تغییر نمی‌دهد.')}</footer>`;
}
function renderVoice() {
    const status = voiceStatus();
    return `<div class="ai-voice-stage"><div class="ai-orbit orbit-a"></div><div class="ai-orbit orbit-b"></div><div class="ai-mic-disc ${recording ? 'active' : ''}" style="--mic-level:${Math.round(level * 100)}%">${icon('mic', 34)}</div>
 <span class="ai-voice-label">${t('VOICE COMPANION', 'همراه صوتی')}</span><h2>${status}</h2><p>${t('Continuous local mic · optional offline replies', 'میکروفون پیوسته و محلی · پاسخ صوتی اختیاری')}</p>
 <div class="ai-voice-languages" role="group" aria-label="Recognition language"><button type="button" data-ai-action="lang-en" class="${setting('ai_stt_language', 'en') === 'en' ? 'selected' : ''}">English</button><button type="button" data-ai-action="lang-fa" class="${setting('ai_stt_language', 'en') === 'fa' ? 'selected' : ''}">فارسی</button></div>
 <button class="primary-wide ai-voice-start" type="button" data-ai-action="${recording || flow !== 'idle' ? 'stop-voice' : 'start-voice'}">${recording || flow !== 'idle' ? icon('x', 16) + t('Stop session', 'پایان گفتگو') : icon('play', 17) + t('Start voice assistant', 'شروع دستیار صوتی')}</button>
 <button type="button" class="ai-direct-command" data-ai-action="direct-voice" ${recording || voiceTesting || flow !== 'idle' ? 'disabled' : ''}>${t('Skip “help” · listen to my next command', 'بدون «help» · فرمان بعدی من را بشنو')}</button>
 <div class="ai-voice-tools"><button type="button" class="ai-voice-test" data-ai-action="test-voice" ${recording || voiceTesting || flow !== 'idle' ? 'disabled' : ''}>${icon('mic', 15)} ${t('Test microphone', 'آزمایش میکروفون')}</button><button type="button" class="ai-speech-toggle" data-ai-action="toggle-speech" aria-pressed="${setting('ai_local_voice_reply', 'false') === 'true'}">${setting('ai_local_voice_reply', 'false') === 'true' ? t('Voice reply: ON', 'پاسخ صوتی: روشن') : t('Voice reply: OFF', 'پاسخ صوتی: خاموش')}</button></div>
 <div class="ai-voice-diagnostics" aria-live="polite">${voiceDiagnostic()}</div>
 <div class="ai-voice-commands"><strong>${t('Speak commands naturally', 'فرمان‌های گفتاری')}</strong><span>“help” · “add time” · “finish” · “OK” · “wrong” · “stop”</span><span>${t('“Add routine”, “delete task”, “complete task”, “show routines”', '«حذف کار»، «انجام کار»، «نمایش روتین‌ها»، «برنامه امروز»')}</span></div>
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
 <label class="ai-wide-field">${t('Recognition language (no automatic guessing)', 'زبان تشخیص گفتار؛ بدون تشخیص حدسی')}${select('ai_stt_language', [['en', 'English (fast, dedicated model)'], ['fa', 'فارسی (مدل مخصوص فارسی)']], setting('ai_stt_language', 'en'))}</label>
 <label class="ai-wide-field">${t('Microphone sensitivity', 'حساسیت میکروفون')}${select('ai_voice_sensitivity', [['low', t('Low · noisy rooms', 'کم · محیط پرسر‌وصدا')], ['normal', t('Normal · recommended', 'معمولی · پیشنهادی')], ['high', t('High · quiet voices', 'زیاد · صدای آرام')]], setting('ai_voice_sensitivity', 'normal'))}</label>
 <label class="ai-checkbox"><input type="checkbox" name="ai_local_voice_reply" ${setting('ai_local_voice_reply', 'false') === 'true' ? 'checked' : ''}/> ${t('Read answers aloud using natural offline Piper voice (slower)', 'خواندن پاسخ‌ها با صدای طبیعی آفلاین پایپر (کندتر)')}</label>
 <small class="ai-hint">${t('Available voices', 'صداهای نصب‌شده')}: EN ${aiStatus.local_tts_en_ready ? '✓' : '—'} · FA ${aiStatus.local_tts_fa_ready ? '✓' : '—'}. ${t('Install: bash scripts/setup-local-voice.sh speaker-english (or speaker-persian)', 'نصب: bash scripts/setup-local-voice.sh speaker-english یا speaker-persian')}</small>
 <label class="ai-checkbox"><input type="checkbox" name="ai_rag_enabled" ${setting('ai_rag_enabled') === 'true' ? 'checked' : ''}/> ${t('Include relevant local data in AI requests (opt in)', 'ارسال اطلاعات مرتبط محلی به سرویس‌دهنده (با اجازه)')}</label>
 <small class="ai-hint">${t('Local full-text retrieval covers tasks, notes, routines and deletes recorded after this update. No semantic embeddings. Data is sent to the selected remote provider only when RAG is enabled.', 'جست‌وجوی متن محلی شامل کارها، یادداشت‌ها، روتین‌ها و حذف‌های بعد از این نسخه است. جست‌وجوی برداری نیست و تنها در صورت فعال بودن RAG داده ارسال می‌شود.')}</small>
 </div><div class="ai-settings-actions"><button class="primary-button" type="submit">${icon('check', 16)} ${t('Save AI preferences', 'ذخیره تنظیمات')}</button></div></form>`;
}
export async function openAssistant(voice = false) {
    if (!root)
        return;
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
    try {
        const [status, history] = await Promise.all([
            backend.aiStatus(), messages.length ? Promise.resolve([]) : backend.aiHistory()
        ]);
        aiStatus = status;
        if (!messages.length)
            messages = history.map((m) => ({ role: m.role, text: m.body }));
    }
    catch (e) {
        error = String(e);
    }
    if (!open || mode !== expectedMode)
        return;
    render();
    if (voice)
        await startVoice(true);
}
export function closeAssistant() { runID++; releaseSession(); void backend.stopLocalSpeech(); endCapture(); speaking = false; voiceTesting = false; flow = 'idle'; open = false; root.querySelector('.ai-overlay')?.remove(); }
function setError(e) { error = String(e instanceof Error ? e.message : e); info = ''; render(); }
async function saveSettings(form) {
    const fd = new FormData(form);
    busy = true;
    error = '';
    render();
    try {
        for (const key of ['ai_provider', 'ai_policy', 'ai_model', 'ai_proxy_url', 'ai_stt_language', 'ai_voice_sensitivity']) {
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
export async function showLocalAssistant(message) { await openAssistant(false); row('assistant', message); info = t('Local section insights · Ask a follow-up below', 'خلاصه محلی این بخش · پرسش بعدی را بنویسید'); render(); }
export async function askAssistant(text, forceRemote = false) { await chat(text, forceRemote); }
async function chat(text, forceRemote = false) {
    if (busy)
        return;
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
            const answer = await backend.aiChat(text);
            row('assistant', answer.answer);
            info = `${answer.provider} / ${answer.model} · ${answer.context.length} ${t('retrieved items', 'نتیجه بازیابی')}`;
        }
    }
    catch (e) {
        error = String(e);
    }
    finally {
        busy = false;
        render();
    }
}
// The microphone pauses while Piper speaks to prevent self-transcription.
// Await playback so the microphone does not transcribe the assistant itself.
async function voiceResponse(text, extended = false) {
    if (!native || !open || mode !== 'voice' || setting('ai_local_voice_reply', 'false') === 'false')
        return;
    // Spoken replies stay short; the complete answer is already visible in text.
    // A slow or wedged player must never hold the microphone indefinitely.
    const spoken = text.replace(/\[[^\]]+\]\([^)]*\)/g, '').replace(/[*_`#]/g, '').replace(/\s+/g, ' ').trim().slice(0, extended ? 650 : 115);
    const speechLanguage = /[\u0600-\u06ff]/.test(spoken) ? 'fa' : 'en';
    if (!(speechLanguage === 'fa' ? aiStatus.local_tts_fa_ready : aiStatus.local_tts_en_ready)) {
        if (!speechWarned) {
            speechWarned = true;
            info = t('Natural voice not installed. Run the speaker setup command in AI Settings.', 'صدای طبیعی نصب نیست؛ دستور نصب را در تنظیمات هوش مصنوعی ببینید.');
            render();
        }
        return;
    }
    const speechRun = runID;
    speaking = true;
    busy = false;
    render();
    let timeout = 0;
    try {
        const outcome = await Promise.race([
            backend.speakLocal(spoken, speechLanguage).then(() => ({ completed: true })),
            new Promise(resolve => { timeout = window.setTimeout(() => resolve({ completed: false }), extended ? 28000 : 11000); })
        ]);
        if (speechRun !== runID)
            return;
        if (!outcome.completed) {
            await backend.stopLocalSpeech();
            info = t('Speaker was too slow; listening again.', 'پخش صدا بیش از حد طول کشید؛ دوباره گوش می‌دهم.');
            render();
        }
    }
    catch (e) {
        if (speechRun === runID && !speechWarned) {
            speechWarned = true;
            info = t('Offline speech output unavailable: ', 'گفتار طبیعی آماده نیست: ') + String(e);
            render();
        }
    }
    finally {
        window.clearTimeout(timeout);
        if (speechRun === runID) {
            speaking = false;
            render();
        }
    }
}
async function say(text, extended = false) { row('assistant', text); render(); await voiceResponse(text, extended); }
async function startVoice(skipWake = false) {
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
    flow = skipWake ? 'listening' : 'wake';
    draft = [];
    candidate = null;
    routineCandidate = null;
    routineDetailsPending = [];
    draftKind = 'task';
    error = '';
    info = skipWake ? t('Speak your command now. No wake word needed.', 'فرمان را بگویید؛ نیازی به کلمه بیدارباش نیست.') : t('Say “help” to wake Rooz.', 'برای شروع «help» بگویید.');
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
function endCapture() { starting = false; recording = false; busy = false; speaking = false; level = 0; }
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
        lastCapture = result;
        level = Math.min(1, result.peak_rms * 12);
        recording = false;
        busy = Boolean(spoken);
        render();
        if (spoken && result.confidence >= 0.57) {
            await handleSpoken(spoken, id);
        }
        else if (spoken) {
            correctionFlow = flow;
            flow = 'idle';
            info = t('Recognition is uncertain. Review the words below.', 'گفتار با اطمینان کم شناسایی شد؛ متن زیر را بررسی کنید.');
        }
        else {
            flow = 'idle';
            info = t('No clear speech. Session paused; start again or test the microphone.', 'گفتار واضح دریافت نشد؛ جلسه متوقف شد. میکروفون را آزمایش کنید.');
        }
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
            recording = false;
            busy = false;
            if (flow === 'idle')
                releaseSession();
            render();
        }
        if (id === runID && open && mode === 'voice' && flow !== 'idle' && nativeSession === session) {
            window.setTimeout(() => { void beginCapture(id); }, 120);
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
export function parseRoutine(description) {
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
export function initAssistant(container) {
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
            if (next === setting('ai_stt_language', 'en'))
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
                await startVoice();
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
            const query = (root.querySelector('.ai-transcript-correction')?.value || lastCapture.text).trim();
            if (!query)
                return;
            runID++;
            const id = runID;
            releaseSession();
            void backend.stopLocalSpeech();
            endCapture();
            voiceTesting = false;
            flow = correctionFlow === 'idle' ? 'listening' : correctionFlow;
            correctionFlow = 'listening';
            render();
            void handleSpoken(query, id).finally(async () => { if (id === runID) {
                busy = false;
                render();
                if (flow !== 'idle' && open) {
                    try {
                        const session = await backend.beginVoiceSession();
                        if (id !== runID) {
                            await backend.cancelNativeVoice(session);
                            return;
                        }
                        nativeSession = session;
                        void beginCapture(id);
                    }
                    catch (e) {
                        flow = 'idle';
                        setError(e);
                    }
                }
            } });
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
