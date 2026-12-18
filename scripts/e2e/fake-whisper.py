#!/usr/bin/env python3
"""Stand-in for `mlx_whisper` in the offline end-to-end run.

The real tool needs Apple silicon and downloads a model. This one takes the same arguments, reads
the words each fixture clip speaks from the JSON file named by FAKE_WHISPER_TRANSCRIPTS
({"<clip id>": "the words"}), and writes whisper-style word timings spread across the clip's
speech window. It never touches the network. Real transcription is therefore NOT exercised.
"""
import json
import os
import subprocess
import sys
from pathlib import Path

args = sys.argv[1:]
out_dir = Path(args[args.index("--output-dir") + 1])
wav = Path(args[-1])
words = json.loads(Path(os.environ["FAKE_WHISPER_TRANSCRIPTS"]).read_text(encoding="utf-8"))[wav.stem].split()
duration = float(subprocess.run(
    ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(wav)],
    capture_output=True, text=True, check=True).stdout)
start, end = 0.3, duration - 0.4  # the fixture audio is silent outside this window
step = (end - start) / len(words)
timed = [{"word": f" {w}", "start": round(start + i * step, 3), "end": round(start + (i + 1) * step - 0.03, 3)}
         for i, w in enumerate(words)]
out_dir.mkdir(parents=True, exist_ok=True)
(out_dir / f"{wav.stem}.json").write_text(json.dumps({"text": " ".join(words), "segments": [{"words": timed}]}), encoding="utf-8")
