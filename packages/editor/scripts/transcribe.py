"""Word-timed ASR (run with: uv run --with faster-whisper --with "av<16", since newer av breaks faster-whisper). Usage: transcribe.py <media> [--vad] ; prints JSON [{text,start,end}] to stdout.
--vad skips what is not speech: without it, a silent track can take minutes or be heard as words."""
import json, os, sys
from faster_whisper import WhisperModel

model = WhisperModel(os.environ.get("ATELIER_WHISPER_MODEL", "small"), device="cpu", compute_type="int8")
segments, _ = model.transcribe(sys.argv[1], word_timestamps=True, vad_filter="--vad" in sys.argv[2:])
words = [{"text": w.word.strip(), "start": w.start, "end": w.end} for seg in segments for w in seg.words]
json.dump(words, sys.stdout)
