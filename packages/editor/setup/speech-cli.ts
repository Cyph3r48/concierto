#!/usr/bin/env bun
// `bun run setup:speech [--check]`: download faster-whisper and the Whisper model (ATELIER_WHISPER_MODEL, default "small") once, with the
// network allowed. Edits run offline and refuse to start on footage that needs speech recognition until this has run. --check only reports.
import { speechProblem, whisperModel } from '../src/speech.ts';
import { fetchSpeech } from './speech-fetch.ts';

try {
  if (!process.argv.includes('--check')) {
    console.log(`Downloading faster-whisper and the Whisper "${whisperModel(process.env)}" model (needs the internet, once).`);
    await fetchSpeech(process.env, (line) => console.log(line));
  }
  const problem = await speechProblem(process.env);
  if (problem) throw new Error(problem);
  console.log(`Speech recognition is ready (Whisper "${whisperModel(process.env)}").`);
} catch (e) {
  console.error(`error: ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
