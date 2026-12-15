"""Rooz local Vosk STT worker. Persistent process, one model load per language.

Protocol: worker emits JSON {ready: true}; caller sends `LEN\n` + PCM16/16kHz
little-endian mono bytes, worker responds with JSON {text, confidence} per turn.
No network, audio files, or speech API calls. stdout MUST contain JSON only.
"""
import json
import re
import sys
from pathlib import Path

BAD = re.compile(r"\[(?:blank[_ ]audio|music|noise|silence|applause)\]|<\|[^>]+\|>", re.I)


def clean(text):
    text = BAD.sub("", str(text or ""))
    text = " ".join(text.split()).strip()
    if text.casefold() in {"", "blank audio", "music", "noise", "silence"}:
        return ""
    return text


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def read_exact(reader, size):
    out = bytearray()
    while len(out) < size:
        part = reader.read(size - len(out))
        if not part:
            raise EOFError("Incomplete audio frame")
        out.extend(part)
    return bytes(out)


def result_text(results, language):
    texts, confidences = [], []
    for result in results:
        words = result.get('result') or []
        confidences.extend(w.get('conf', 0.0) for w in words)
        txt = clean(result.get('text', ''))
        if txt:
            texts.append(txt)
    avg = sum(confidences) / len(confidences) if confidences else 0.0
    text = clean(' '.join(texts))
    if not confidences or avg < 0.46 or '[unk]' in text.lower():
        text = ''
    if language == 'en' and re.search(r'[\u0600-\u06ffçğıöşüÇĞİÖŞÜ]', text):
        text = ''
    if language == 'fa' and text and not re.search(r'[\u0600-\u06ff]', text):
        text = ''
    return {'text': text, 'confidence': round(avg, 3), 'language': language}


class Turn:
    def __init__(self, model, recognizer_class, language, phase='', dynamic=False):
        self.language = language
        # Constrain confirmation only, never open dictation or wake+command.
        if phase == 'confirm' and dynamic:
            words = ['yes','okay','ok','no','wrong','stop','cancel','confirm','[unk]'] if language == 'en' else ['بله','آره','تایید','تأیید','اوکی','نه','اشتباه','توقف','لغو','[unk]']
            self.recognizer = recognizer_class(model, 16000, json.dumps(words, ensure_ascii=False))
        else:
            self.recognizer = recognizer_class(model, 16000)
        self.recognizer.SetWords(True)
        self.results = []
        self.size = 0

    def feed(self, pcm):
        self.size += len(pcm)
        if self.size > 16_000 * 2 * 30:
            raise ValueError('Audio turn too long')
        if pcm and self.recognizer.AcceptWaveform(pcm):
            self.results.append(json.loads(self.recognizer.Result()))

    def finish(self):
        self.results.append(json.loads(self.recognizer.FinalResult()))
        return result_text(self.results, self.language)


def transcribe(model, pcm, recognizer_class, language='en'):
    turn = Turn(model, recognizer_class, language)
    for offset in range(0, len(pcm), 3200):
        turn.feed(pcm[offset:offset + 3200])
    return turn.finish()


def run():
    try:
        from vosk import Model, KaldiRecognizer, SetLogLevel
        SetLogLevel(-1)
        model = Model(sys.argv[1])
    except Exception as exc:
        emit({'error': 'Cannot load Vosk model: ' + str(exc)})
        return 2
    language = 'fa' if 'small-fa-' in Path(sys.argv[1]).name else 'en'
    dynamic = (Path(sys.argv[1]) / 'graph/Gr.fst').is_file() and (Path(sys.argv[1]) / 'graph/HCLr.fst').is_file()
    emit({'ready': True, 'language': language})
    turn = None
    reader = sys.stdin.buffer
    while True:
        line = reader.readline()
        if not line:
            break
        try:
            command = line.decode('ascii').strip()
            if command.startswith('BEGIN '):
                turn = Turn(model, KaldiRecognizer, language, command[6:], dynamic)
                continue
            if command == 'END':
                if turn is None:
                    raise ValueError('No active recognition turn')
                emit(turn.finish())
                turn = None
                continue
            if command.startswith('CHUNK '):
                size = int(command[6:])
                if not 0 <= size <= 32000:
                    raise ValueError('Invalid chunk size')
                pcm = read_exact(reader, size)
                if turn is None:
                    raise ValueError('No active recognition turn')
                turn.feed(pcm)
                continue
            size = int(command)
            if size < 0 or size > 16_000 * 2 * 30:
                raise ValueError('Invalid PCM frame size')
            pcm = read_exact(reader, size)
            emit(transcribe(model, pcm, KaldiRecognizer, language))
        except Exception as exc:
            emit({'error': str(exc)[:350]})
            return 2  # discard invalid protocol state; never leak a stale response into a later turn
    return 0


if __name__ == '__main__':
    sys.exit(run())
