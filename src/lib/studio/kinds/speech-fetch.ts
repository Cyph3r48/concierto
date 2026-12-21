/**
 * `speech.fetch`: download faster-whisper and the Whisper model (`ATELIER_WHISPER_MODEL`, default "small") once, with progress on the
 * live stream. It is the one job that lets a speech tool onto the network: edits stay offline (the editor's `workerEnv`), so a footage
 * edit that needs a transcript is refused until this has run. Free; it writes only to the uv and Hugging Face caches.
 */
import { JOB_KIND_SPEECH_FETCH, type SpeechFetchResult } from "../../../../apps/studio/src/lib/contract.ts";
import { type SpeechTools, whisperModel } from "../../../../packages/editor/src/speech.ts";
import { JobFailure, type JobKind } from "../jobs.ts";

export interface SpeechServices {
  speech: SpeechTools;
  /** The environment the editor will run in: the cache folders and the model name come from it. */
  env: () => NodeJS.ProcessEnv;
}

export function createSpeechFetchKind({ speech, env }: SpeechServices): JobKind<Record<string, never>> {
  return {
    kind: JOB_KIND_SPEECH_FETCH,
    step: null,
    lane: "local-media",
    parse(input) {
      if (Object.keys(input).length) throw new Error(`Unknown field(s): ${Object.keys(input).join(", ")}`);
      return {};
    },
    async run({ signal, progress }) {
      const model = whisperModel(env());
      let fraction = 0.05;
      progress(fraction, "Setting up speech recognition");
      try {
        await speech.download(env(), (line) => {
          // A download prints "model.bin:  45%|####". Each file counts from 0, so the bar only moves forward.
          const percent = /(\d{1,3})%/.exec(line)?.[1];
          if (percent) fraction = Math.max(fraction, 0.1 + 0.85 * Math.min(100, Number(percent)) / 100);
          progress(fraction, `Downloading speech recognition: ${line.replace(/\s+/g, " ").slice(0, 80)}`);
        }, signal);
        // Proves what an edit will see: the same offline check, now answered from the cache.
        const problem = await speech.problem(env());
        if (problem) throw new Error(problem);
      } catch (err) {
        if (signal.aborted) throw err;
        throw new JobFailure(err instanceof Error ? err.message : String(err), true);
      }
      const result: SpeechFetchResult = { model };
      return { result };
    },
  };
}
