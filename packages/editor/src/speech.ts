// Speech recognition (faster-whisper and a Whisper model) is the one thing an edit needs that is downloaded. Edits run offline on purpose
// (proc.ts), so the download is its own step, kept outside src/ in setup/ (`bun run setup:speech`, or the button in Studio's Settings).
// This file is only the offline half: what the Archivist runs, and the check that it can.
import { fileURLToPath } from 'node:url';
import { run, workerEnv } from './proc.ts';

// What `uv run` needs to have in its cache for the Archivist's ASR to start. The Archivist runs exactly this.
export const WHISPER_DEPS = ['--with', 'faster-whisper', '--with', 'av<16'];
export const speechScript = fileURLToPath(new URL('../setup/speech.py', import.meta.url));
export const uvArgs = (mode: 'check' | 'fetch') => ['run', ...WHISPER_DEPS, 'python', speechScript, mode];

// Node says ENOENT, Bun says "Executable not found in $PATH".
export const NO_UV = /ENOENT|not found in \$PATH/;

export const whisperModel = (env: NodeJS.ProcessEnv) => env.ATELIER_WHISPER_MODEL?.trim() || 'small';

export const speechFix = 'Open Settings and press "Download speech recognition", or run "bun run setup:speech" once while you are online.';

// Why speech recognition cannot run, or null when it can. Offline: it reads only the uv and Hugging Face caches, and takes under a second.
export async function speechProblem(env: NodeJS.ProcessEnv): Promise<string | null> {
  try { await run('uv', uvArgs('check'), { env: workerEnv(env) }); return null; } catch (e) {
    if (NO_UV.test(String((e as Error).message))) return 'Speech recognition needs uv, which is not installed (https://docs.astral.sh/uv/). Install it, then download speech recognition in Settings or with "bun run setup:speech".';
    return `Speech recognition is not downloaded yet (it needs faster-whisper and the Whisper "${whisperModel(env)}" model). ${speechFix}`;
  }
}

// The seam the Studio server and its job use, so tests can stand in for uv. `download` is setup/speech-fetch.ts.
export interface SpeechTools {
  problem(env: NodeJS.ProcessEnv): Promise<string | null>;
  download(env: NodeJS.ProcessEnv, onLine: (line: string) => void, signal?: AbortSignal): Promise<void>;
}

export type Spoken = { text: string; start: number; end: number };

// Whisper puts the space before each new word, so a piece without one ("t", "-shirt") belongs to the word before it.
export function joinPieces(pieces: Spoken[]): Spoken[] {
  const out: Spoken[] = [];
  for (const p of pieces) {
    const last = out.at(-1);
    if (last && !/^\s/.test(p.text)) { last.text += p.text; last.end = p.end; } else out.push({ ...p, text: p.text.trim() });
  }
  return out;
}
