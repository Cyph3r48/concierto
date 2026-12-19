/**
 * `ollama.pull`: download a model into the user's own Ollama, with progress on the live stream. Free: the model is
 * the user's to choose, and it lands on their disk. The server is the one `OLLAMA_HOST` names (saved or environment).
 */
import { JOB_KIND_OLLAMA_PULL, type OllamaPullResult } from "../../../../apps/studio/src/lib/contract.ts";
import { JobFailure, type JobKind } from "../jobs.ts";
import { ollamaRoot, pullOllama } from "../ollama.ts";

const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;

export interface OllamaPullServices {
  /** The Ollama host in force right now (saved or environment), read when the job starts. */
  host: () => string;
  /** Test hook: how long Ollama may stay silent. */
  stallMs?: number;
}

export function createOllamaPullKind(services: OllamaPullServices): JobKind<{ model: string }> {
  return {
    kind: JOB_KIND_OLLAMA_PULL,
    step: null,
    lane: "local-media",
    parse(input) {
      const extra = Object.keys(input).filter((k) => k !== "model");
      if (extra.length) throw new Error(`Unknown field(s): ${extra.join(", ")}`);
      if (typeof input.model !== "string" || !MODEL_RE.test(input.model)) throw new Error("model must be an Ollama model name such as qwen3-vl:4b");
      return { model: input.model };
    },
    async run({ input, signal, progress }) {
      try {
        await pullOllama(ollamaRoot(services.host()), input.model, (p) => progress(p.fraction, p.label), signal, services.stallMs);
      } catch (err) {
        if (signal.aborted) throw err;
        throw new JobFailure(err instanceof Error ? err.message : String(err), true);
      }
      const result: OllamaPullResult = { model: input.model };
      return { result };
    },
  };
}
