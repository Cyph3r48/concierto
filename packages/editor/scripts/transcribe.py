"""Word-timed ASR (run with: uv run --with faster-whisper --with "av<16", since newer av breaks faster-whisper). Usage: transcribe.py <media> [--vad] [--progress] ; prints JSON [{text,start,end}] to stdout.
--vad skips what is not speech: without it, a silent track can take minutes or be heard as words. It also keeps the space before each new word, so "grass" + "-fed" can be joined.
--progress writes "progress <0..1>" lines to stderr."""
import json, os, sys
from faster_whisper import WhisperModel

model = WhisperModel(os.environ.get("ATELIER_WHISPER_MODEL", "small"), device="cpu", compute_type="int8")
vad = "--vad" in sys.argv[2:]
segments, info = model.transcribe(sys.argv[1], word_timestamps=True, vad_filter=vad)
words = []
for seg in segments:   # recognised one by one as they are read
    words += [{"text": w.word if vad else w.word.strip(), "start": w.start, "end": w.end} for w in seg.words]
    if "--progress" in sys.argv[2:]:
        print(f"progress {min(1, seg.end / info.duration):.3f}", file=sys.stderr)
json.dump(words, sys.stdout)
