// The Pi coding agent CLI as a model: `pi -p --mode json` with no tools, the schema in the prompt, and the answer read
// from the last assistant message in its JSONL event stream. Pi uses the logins the user already has in Pi, so no key
// passes through the editor. Arguments go in an argv array (no shell); the prompt goes on stdin, which Pi prepends to
// its first message, so a long transcript cannot hit the argument-length limit.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { workerEnv } from './proc.ts';
import { extractJson } from './schema.ts';
import type { LLMRequest } from './types.ts';

export interface PiTarget { model?: string; timeoutMs: number }

// A minimal environment, as for every other child, plus the one variable that moves Pi's config directory.
export function piEnv(base: NodeJS.ProcessEnv): Record<string, string> {
  const env = workerEnv(base);
  if (base.PI_CODING_AGENT_DIR) env.PI_CODING_AGENT_DIR = base.PI_CODING_AGENT_DIR;
  env.PI_OFFLINE = '1';   // no pi.dev version or catalog calls at start-up
  return env;
}

const FORMAT_RULES = 'You have no tools. Answer with exactly one JSON object that matches the JSON Schema you are given, and nothing else: no prose, no markdown fence, no explanation.';

export function piArgs(t: PiTarget, req: LLMRequest): string[] {
  return [
    '-p', '--no-session', '--no-tools', '--no-skills', '--no-context-files', '--no-prompt-templates', '--no-themes', '--no-mcp',
    '--mode', 'json', '--system-prompt', `${req.system}\n\n${FORMAT_RULES}`,
    ...(t.model ? ['--model', t.model] : []),
    '--', ...(req.images ?? []).map((i) => `@${resolve(i.path)}`), 'Reply with only the JSON object.',
  ];
}

interface PiEvent { type?: string; message?: { role?: string; stopReason?: string; errorMessage?: string; content?: { type?: string; text?: string }[] } }

// The text of the last completed assistant message in Pi's JSONL stream. Lines that are not JSON are ignored.
export function finalAssistantText(stdout: string): string {
  let last: PiEvent['message'];
  for (const line of stdout.split('\n')) {
    let ev: PiEvent;
    try { ev = JSON.parse(line.trim()) as PiEvent; } catch { continue; }
    if (ev.type === 'message_end' && ev.message?.role === 'assistant') last = ev.message;
  }
  if (!last) throw new Error('Pi sent no assistant message');
  if (last.stopReason === 'error' || last.stopReason === 'aborted') throw new Error(`Pi's model failed: ${last.errorMessage ?? last.stopReason}`);
  return (last.content ?? []).flatMap((c) => (c.type === 'text' && c.text ? [c.text] : [])).join('');
}

export function piComplete(t: PiTarget, req: LLMRequest, base: NodeJS.ProcessEnv): Promise<unknown> {
  const stdin = `${req.prompt}\n\nJSON Schema for your answer:\n${JSON.stringify(req.schema)}`;
  const cwd = mkdtempSync(join(tmpdir(), 'maestro-pi-'));   // an empty directory, so Pi finds no project files to read
  return new Promise<string>((done, fail) => {
    const child = spawn('pi', piArgs(t, req), { cwd, env: piEnv(base), stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '', settled = false;
    const finish = (f: () => void) => { if (!settled) { settled = true; clearTimeout(timer); f(); } };
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish(() => fail(new Error(`pi did not answer within ${t.timeoutMs} ms`))); }, t.timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('error', (e) => finish(() => fail(new Error(/ENOENT|not found/i.test(`${(e as NodeJS.ErrnoException).code} ${e.message}`) ? 'the pi binary is not on PATH (install the Pi coding agent, or choose another provider)' : `could not start pi: ${e.message}`))));
    child.on('close', (code) => finish(() => (code === 0 ? done(out) : fail(new Error(`pi exited with code ${code}: ${err.trim() || out.slice(-500)}`)))));
    child.stdin.on('error', () => { /* pi may exit before reading; the close handler reports it */ });
    child.stdin.end(stdin);
  }).then((out) => extractJson(finalAssistantText(out))).finally(() => rmSync(cwd, { recursive: true, force: true }));
}
