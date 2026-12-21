"""Speech recognition cache, for `speech.ts`. Run with: uv run --with faster-whisper --with "av<16" python speech.py check|fetch
`check` succeeds only if the Whisper model named by ATELIER_WHISPER_MODEL (default "small") is already in the Hugging Face cache; it never
touches the network. `fetch` downloads it (the one place an edit's tools are allowed online). Prints the model's folder."""
import os, sys
from faster_whisper.utils import download_model

mode = sys.argv[1] if len(sys.argv) > 1 else ""
if mode not in ("check", "fetch"):
    sys.exit("usage: speech.py check|fetch")
print(download_model(os.environ.get("ATELIER_WHISPER_MODEL", "small"), local_files_only=(mode == "check")))
