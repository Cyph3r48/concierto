// The one place a speech tool is allowed onto the network, and only when asked: `bun run setup:speech` or Studio's Settings button.
// Edits never import this file (the editor's src/ downloads nothing; test/network.test.ts keeps it that way).
import { spawn } from 'node:child_process';
import { workerEnv } from '../src/proc.ts';
import { NO_UV, speechProblem, uvArgs } from '../src/speech.ts';
import type { SpeechTools } from '../src/speech.ts';

// Downloads faster-whisper and the Whisper model with the network allowed for this one child. `onLine` hears each line it prints.
export function fetchSpeech(env: NodeJS.ProcessEnv, onLine: (line: string) => void = () => undefined, signal?: AbortSignal): Promise<void> {
  const online = workerEnv(env);
  for (const k of ['UV_OFFLINE', 'HF_HUB_OFFLINE', 'TRANSFORMERS_OFFLINE']) delete online[k];
  return new Promise((done, fail) => {
    const child = spawn('uv', uvArgs('fetch'), { env: online, stdio: ['ignore', 'pipe', 'pipe'], signal });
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

export const liveSpeech: SpeechTools = { problem: speechProblem, download: fetchSpeech };
