/**
 * The two Ollama calls Settings makes beyond the chat itself: what is installed (and what each model can do), and a
 * model download. Both go to the Ollama server the user configured (`OLLAMA_HOST`), nowhere else, and refuse redirects.
 */
import { isCloudModel, OLLAMA_CLOUD_ORIGIN, ollamaBase } from "../../../packages/editor/src/llm-config.ts";

export interface OllamaModel {
  id: string;
  cloud: boolean;
  size: number | null;
  vision: boolean | null;
  tools: boolean | null;
}

/** The server's root, from `OLLAMA_HOST` as the editor reads it (`host:port` or a URL). */
export const ollamaRoot = (host: string): string => ollamaBase(host).replace(/\/v1$/, "");

async function getJson(url: string, init: RequestInit, timeoutMs: number): Promise<unknown> {
  const res = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Installed models from `/api/tags`, each with the abilities `/api/show` reports. A model whose abilities cannot be read has nulls. */
export async function listOllama(root: string, timeoutMs = 3000): Promise<OllamaModel[]> {
  const tags = (await getJson(`${root}/api/tags`, {}, timeoutMs)) as { models?: { name?: string; size?: number }[] };
  const listed = (tags.models ?? []).flatMap((m) => (m.name ? [{ id: m.name, size: typeof m.size === "number" ? m.size : null }] : []));
  const out: OllamaModel[] = [];
  for (let i = 0; i < listed.length; i += 6) {
    out.push(
      ...(await Promise.all(
        listed.slice(i, i + 6).map(async (m): Promise<OllamaModel> => {
          const base = { id: m.id, cloud: isCloudModel(m.id), size: m.size };
          try {
            const show = (await getJson(`${root}/api/show`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: m.id }) }, timeoutMs)) as { capabilities?: unknown };
            const caps = Array.isArray(show.capabilities) ? show.capabilities : null;
            return { ...base, vision: caps ? caps.includes("vision") : null, tools: caps ? caps.includes("tools") : null };
          } catch {
            return { ...base, vision: null, tools: null };
          }
        }),
      )),
    );
  }
  return out;
}

/**
 * What ollama.com serves, from its public `/api/tags` (no key, none sent). The agents all call tools, so only models with the
 * `tools` ability are listed; `hidden` counts the others. Sizes are of the hosted weights, so they are not shown.
 */
export async function listOllamaCloud(timeoutMs = 5000): Promise<{ models: OllamaModel[]; hidden: number }> {
  const tags = (await getJson(`${OLLAMA_CLOUD_ORIGIN}/api/tags`, {}, timeoutMs)) as { models?: { name?: string; capabilities?: unknown }[] };
  const all = (tags.models ?? []).flatMap((m) => (m.name ? [{ id: m.name, caps: Array.isArray(m.capabilities) ? (m.capabilities as unknown[]) : [] }] : []));
  const models = all.filter((m) => m.caps.includes("tools")).map((m): OllamaModel => ({ id: m.id, cloud: true, size: null, vision: m.caps.includes("vision"), tools: true }));
  return { models, hidden: all.length - models.length };
}

export interface PullProgress {
  fraction: number;
  label: string;
}

const STALL_MS = 120_000;
const gb = (n: number) => `${(n / 1e9).toFixed(1)} GB`;

/**
 * `POST /api/pull`: Ollama streams one JSON line per step. A model is several layers, each with its own total, so
 * progress is the sum over the layers seen so far. Throws with Ollama's own message when it reports an error.
 */
export async function pullOllama(root: string, model: string, onProgress: (p: PullProgress) => void, signal: AbortSignal, stallMs = STALL_MS): Promise<void> {
  const stall = new AbortController();
  let timer = setTimeout(() => stall.abort(), stallMs);
  const res = await fetch(`${root}/api/pull`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, stream: true }),
    signal: AbortSignal.any([signal, stall.signal]),
  }).catch((err: unknown) => {
    throw new Error(stall.signal.aborted ? `Ollama at ${root} did not answer` : `Ollama is not reachable at ${root} (${err instanceof Error ? err.message : err}). Start it with "ollama serve".`);
  });
  if (!res.ok || !res.body) throw new Error(`Ollama at ${root} answered HTTP ${res.status} to the download`);

  const layers = new Map<string, { total: number; done: number }>();
  let status = "starting";
  let success = false;
  const apply = (line: string) => {
    if (!line.trim()) return;
    let ev: { status?: string; digest?: string; total?: number; completed?: number; error?: string };
    try {
      ev = JSON.parse(line);
    } catch {
      return;
    }
    if (ev.error) throw new Error(ev.error);
    if (ev.status) status = ev.status;
    if (ev.status === "success") success = true;
    if (ev.digest && typeof ev.total === "number" && ev.total > 0) layers.set(ev.digest, { total: ev.total, done: ev.completed ?? 0 });
    let total = 0;
    let done = 0;
    for (const l of layers.values()) {
      total += l.total;
      done += Math.min(l.done, l.total);
    }
    onProgress({ fraction: total ? done / total : 0, label: total ? `${status}: ${gb(done)} of ${gb(total)}` : status });
  };

  const decoder = new TextDecoder();
  let pending = "";
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      clearTimeout(timer);
      timer = setTimeout(() => stall.abort(), stallMs);
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const line of lines) apply(line);
    }
    apply(pending);
  } catch (err) {
    if (stall.signal.aborted && !signal.aborted) throw new Error(`Ollama stopped sending data for ${stallMs / 1000} seconds during the download`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
  if (!success) throw new Error("Ollama ended the download before it finished");
}
