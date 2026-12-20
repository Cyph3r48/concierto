// Shared by the provider tests: a fake OpenAI-compatible server on 127.0.0.1 and a fake `pi` on PATH. No network, no key.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import { join } from 'node:path';
import type { LLMRequest } from '../src/types.ts';
import { tmp } from './helpers.ts';

export const SCHEMA = { type: 'object', required: ['reason', 'clips'], properties: { reason: { type: 'string' }, clips: { type: 'array', items: { type: 'object', required: ['srcIn'], properties: { srcIn: { type: 'number' } } } } } };
export const GOOD = { reason: 'tight', clips: [{ srcIn: 1 }] };
export const req = (over: Partial<LLMRequest> = {}): LLMRequest => ({ role: 'cutter', system: 'You are the Cutter.', prompt: 'Cut it.', schema: SCHEMA, ...over });

export interface Seen { method?: string; url?: string; headers: IncomingMessage['headers']; body: any }
export interface Fake { url: string; seen: Seen[]; reply: (req: Seen) => { status?: number; headers?: Record<string, string>; json?: unknown; text?: string }; close(): Promise<void> }

export async function fake(): Promise<Fake> {
  const f: Fake = { url: '', seen: [], reply: () => ({ json: {} }), close: () => new Promise((r) => server.close(() => r())) };
  const server: Server = createServer((rq, rs) => {
    let raw = '';
    rq.on('data', (d) => { raw += d; });
    rq.on('end', () => {
      const seen: Seen = { method: rq.method, url: rq.url, headers: rq.headers, body: raw ? JSON.parse(raw) : undefined };
      f.seen.push(seen);
      const r = f.reply(seen);
      rs.writeHead(r.status ?? 200, { 'content-type': 'application/json', ...r.headers });
      rs.end(r.text ?? JSON.stringify(r.json ?? {}));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  f.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  return f;
}

export const toolCall = (args: unknown) => ({ choices: [{ message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'submit', arguments: JSON.stringify(args) } }] } }] });
export const textMsg = (content: string) => ({ choices: [{ message: { content } }] });

// A fake `pi` first on PATH. It records argv, stdin, cwd and env next to itself and prints reply.jsonl. Every `pi auth` call is
// appended to auth.txt; auth-reply.txt answers it, and auth-reply-refresh.txt the ones without --no-refresh. models.txt is `--list-models`.
export function fakePi() {
  const dir = tmp();
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'pi'), `#!/bin/sh
d=$(dirname "$0")
case "$1" in
  --version) echo 1.9.0; exit 0 ;;
  auth) echo "$@" >> "$d/auth.txt"; f="$d/auth-reply.txt"
        case "$*" in *--no-refresh*) ;; *) [ -f "$d/auth-reply-refresh.txt" ] && f="$d/auth-reply-refresh.txt" ;; esac
        cat "$f" 2>/dev/null || echo ready; exit 0 ;;
  --list-models) cat "$d/models.txt" 2>/dev/null; exit 0 ;;
esac
printf '%s\\0' "$@" > "$d/argv.txt"
pwd > "$d/cwd.txt"
env > "$d/env.txt"
cat > "$d/stdin.txt"
[ -f "$d/sleep" ] && exec sleep 5
[ -f "$d/exit" ] && { echo "boom on stderr" >&2; exit 3; }
cat "$d/reply.jsonl"
`);
  chmodSync(join(bin, 'pi'), 0o755);
  const read = (n: string) => readFileSync(join(bin, n), 'utf8');
  const reply = (...events: unknown[]) => writeFileSync(join(bin, 'reply.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return { bin, read, reply };
}
export const assistant = (text: string, extra: object = {}) => ({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hm' }, { type: 'text', text }], stopReason: 'stop', ...extra } });

export async function withPath<T>(dir: string, fn: () => Promise<T>): Promise<T> {
  const saved = { PATH: process.env.PATH, k: process.env.OPENAI_API_KEY };
  process.env.PATH = `${dir}:${saved.PATH}`;
  process.env.OPENAI_API_KEY = 'sk-planted-must-not-reach-pi';
  try { return await fn(); } finally { process.env.PATH = saved.PATH; if (saved.k === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = saved.k; }
}


// ollama.com and api.openai.com are fixed addresses, so a test cannot point the config at a fake. This sends every request for the
// given origins to the fake server named for each (path and headers kept) and records the URL the code really asked for. Call
// `restore` to put fetch back.
export const OLLAMA_COM = 'https://ollama.com';
export const OPENAI_COM = 'https://api.openai.com';
export function routeOriginsTo(routes: Record<string, { url: string }>): { asked: string[]; restore(): void } {
  const real = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    asked.push(url.href);
    const to = routes[url.origin];
    return to ? real(`${to.url}${url.pathname}${url.search}`, init) : real(input, init);
  }) as typeof fetch;
  return { asked, restore: () => { globalThis.fetch = real; } };
}
