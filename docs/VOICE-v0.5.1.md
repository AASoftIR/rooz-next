# Rooz 0.5.1: verify continuous local voice

## Install
Build the AppImage using the existing GitHub Actions workflow and serv00 HTTP upload. Quit the previous Rooz from the tray and run `bash scripts/install-appimage.sh ~/Downloads/Rooz_0.5.1_amd64.AppImage`. Verify `~/.local/bin/rooz --version`. Your database and already installed Vosk/Piper models are unchanged. No new models need downloading if the chosen language already works in 0.5.0.

## Test on EndeavourOS

1. Open Intelligence > Voice, choose English for English commands or فارسی for Persian. Do not mix languages within a single utterance. Turn spoken output off temporarily to isolate recognition.
2. Run Test microphone. Wait for the model to load, say one clear sentence and compare the transcript. The displayed capture includes endpointing time; Finalize is the post-capture decoding time, not total STT time. If the peak is very low, inspect `wpctl status`, `pactl get-default-source` and KDE Sound input volume. Test sensitivity settings as needed.
3. Start with Skip help. Say “show routines”, then “yes”, then “no” if asked about additional routines, then “what are my tasks today?”. The microphone indicator should remain on throughout a session, including between replies (audio is discarded during replies). Stop the session or close/hide Rooz; the indicator should turn off. There should be no recurring mic startup after silence: initial idle timeout is 25 seconds, utterances are bounded to 14 seconds after speech onset, and the frontend watchdog is 48 seconds per turn. Silence/uncertainty/error pauses the session instead of auto-restarting.
4. Try “add task read a book tomorrow”. Verify that an exact affirmative confirmation is required before it saves. Deliberately say an unclear phrase and check that Rooz pauses for correction; for general AI questions use “ask ...” or a clear question. The model is local; only the text of intentional AI questions is sent to the configured provider. No audio is uploaded. The AI prompt pins the selected language, but script filtering is not a universal language detector.
5. Turn optional Piper voice replies back on and repeat the sequence. Piper and provider/model speed still vary. Audio is not decoded while Rooz speaks; this is half-duplex, not simultaneous barge-in.
6. If still inaccurate, note selected language, the displayed transcript, confidence, capture/finalize times, and output of `~/.local/bin/rooz --audio-check` (do not share API keys or sensitive speech). Small Vosk models have inherent accuracy limitations; no hardware or real-model accuracy benchmark was performed here.

## Daily tools
On Today, expand the Iran briefing. Dates can be computed locally without a network response; prayer times/occasions require verified current-day Time.ir data. Reminders open the task editor with the corresponding machine-local date/time (not a silent write). The focus suggestion uses the largest existing 15/25/45/60-minute preset that fits before the next listed event, including five minutes of buffer; it does not check other calendar conflicts. Daily reflection and briefing journal create editable note drafts. They do not automatically save a new note or overwrite another note.

## Verification boundary
All 28 source regression commands and TypeScript compilation pass. Stream tests use mocked Vosk, and scheduling tests use supplied timetable-like fixtures and multiple time zones. The Rust toolchain, live microphone, live Time.ir connection and KDE desktop are unavailable in this build environment. GitHub Actions must compile and test native Rust before uploading. No claims of measured hardware recognition accuracy or latency are made.
