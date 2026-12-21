// Speech recognition (faster-whisper and a Whisper model) is the one thing an edit needs that is downloaded. Edits run offline on purpose
// (proc.ts), so the download is its own step: `bun run setup:speech`, or the button in Studio's Settings. This is the check and the fetch.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run, workerEnv } from './proc.ts';

// What `uv run` needs to have in its cache for the Archivist's ASR to start. The Archivist runs exactly this.
export const WHISPER_DEPS = ['--with', 'faster-whisper', '--with', 'av<16'];
const script = fileURLToPath(new URL('../scripts/speech.py', import.meta.url));
const uvRun = (mode: 'check' | 'fetch') => ['run', ...WHISPER_DEPS, 'python', script, mode];

// Node says ENOENT, Bun says "Executable not found in $PATH".
const NO_UV = /ENOENT|not found in \$PATH/;

export const whisperModel = (env: NodeJS.ProcessEnv = process.env) => env.ATELIER_WHISPER_MODEL?.trim() || 'small';

export const speechFix = 'Open Settings and press "Download speech recognition", or run "bun run setup:speech" once while you are online.';

// Why speech recognition cannot run, or null when it can. Offline: it reads only the uv and Hugging Face caches, and takes under a second.
export async function speechProblem(env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  try { await run('uv', uvRun('check'), { env: workerEnv(env) }); return null; } catch (e) {
    if (NO_UV.test(String((e as Error).message))) return 'Speech recognition needs uv, which is not installed (https://docs.astral.sh/uv/). Install it, then download speech recognition in Settings or with "bun run setup:speech".';
    return `Speech recognition is not downloaded yet (it needs faster-whisper and the Whisper "${whisperModel(env)}" model). ${speechFix}`;
  }
}

// Downloads both, with the network allowed for this one child. `onLine` hears each line it prints (download progress included).
export function fetchSpeech(env: NodeJS.ProcessEnv = process.env, onLine: (line: string) => void = () => undefined, signal?: AbortSignal): Promise<void> {
  const online = workerEnv(env);
  for (const k of ['UV_OFFLINE', 'HF_HUB_OFFLINE', 'TRANSFORMERS_OFFLINE']) delete online[k];
  return new Promise((done, fail) => {
    const child = spawn('uv', uvRun('fetch'), { env: online, stdio: ['ignore', 'pipe', 'pipe'], signal });
    let tail = '';
    const hear = (chunk: Buffer) => {
      const text = String(chunk);
      tail = (tail + text).slice(-2000);
      for (const line of text.split(/[\r\n]+/)) if (line.trim()) onLine(line.trim());
    };
    child.stdout.on('data', hear);
    child.stderr.on('data', hear);
    child.on('error', (e) => fail(NO_UV.test(e.message) ? new Error('uv is not installed (https://docs.astral.sh/uv/)') : e));
    child.on('close', (code) => (code === 0 ? done() : fail(new Error(tail.trim().split('\n').at(-1) || `the download exited with code ${code}`))));
  });
}

// The seam the Studio server and the job use, so tests can stand in for uv.
export interface SpeechTools {
  problem(env: NodeJS.ProcessEnv): Promise<string | null>;
  fetch(env: NodeJS.ProcessEnv, onLine: (line: string) => void, signal?: AbortSignal): Promise<void>;
}
export const liveSpeech: SpeechTools = { problem: speechProblem, fetch: fetchSpeech };
