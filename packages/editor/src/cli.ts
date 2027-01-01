#!/usr/bin/env bun
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { assetFromFile } from './archivist.ts';
import { defaultAgents, direct } from './director.ts';
import { runEditJob } from './edit.ts';
import { liveLLM, loadLLMConfig } from './llm.ts';
import { findMoments, listen, scriptedMoments } from './moments.ts';
import { liveRender } from './render.ts';
import { startServer } from './serve.ts';
import { scriptedFor, simulate } from './simulate.ts';
import { PROJECT_NAME, loadState, newState } from './state.ts';
import { fmt, tlDuration } from './timeline.ts';
import type { ProjectState, StylePack } from './types.ts';

const HELP = `atelier: Phase 0 taste-loop CLI

  bun src/cli.ts run <video> --brief "<text>" --pack stylepacks/<name>.json [--name <project>]
      Run the pipeline and the Critic rework loop, then the final render.
      Re-running with the same project name resumes from the last completed step.
      Needs a model after the Archivist step (see "Model provider" below). Projects live in ./project/<name>/.
  bun src/cli.ts edit <bundle-dir> --brief "<text>" --pack stylepacks/<name>.json [--name <job>] [--length <min>-<max>] [--simulate]
      Edit a ugc-bundle/1 folder and write the result bundle to project/<job>/result/bundle-r<N>. The importer must pass the
      input and the result. --simulate answers with the scripted model: no API key, no network. Without it the live model
      is used (see "Model provider" below). Reads nothing but the bundle; downloads nothing.
  bun src/cli.ts moments <video> --out <file.json> [--brief "<what to look for>"] [--length <min>-<max>] [--simulate]
      Listen to a long video once and write the moments worth a short clip each, best first. Prints "progress <0..1>" while it listens.
  bun src/cli.ts report <project>
      Per-round score, tickets with status, and EDL version history.
  bun src/cli.ts simulate [--name demo] [--speed 1] [--seed 1] [--minutes 8] [--fresh] [--escalate]
      Play a scripted 5-minute editing job through the real director, with no API key or footage.
      Writes project/<name>/ like a real run. Refuses to touch an existing project unless --fresh,
      and --fresh only replaces projects that simulate made. --escalate adds a round that ends in
      an escalated ticket. A job takes about --minutes at speed 1; --speed divides every wait.
  bun src/cli.ts serve [--port 4317]
      Serve project/*/events.ndjson as Server-Sent Events on 127.0.0.1: GET /events?project=<name>, GET /projects.
      Run it in a second terminal beside simulate or run.

Model provider (run and edit): MAESTRO_LLM (default anthropic), or --llm (the flag wins), puts every agent on one provider:
  anthropic | openai | chatgpt | ollama | ollama-local | pi
  MAESTRO_MODEL         one bare model id for every agent that uses that provider (Pi: "provider/id"); without it each agent has a default per provider
  MAESTRO_MODEL_STORY_EDITOR, MAESTRO_MODEL_CUTTER, MAESTRO_MODEL_CAPTIONER, MAESTRO_MODEL_CRITIC
                        one agent's model: a bare id, or "<provider>/<model>" to run that agent on another provider (mixing companies in one edit),
                        e.g. MAESTRO_LLM=chatgpt MAESTRO_MODEL_CUTTER=ollama/gpt-oss:120b MAESTRO_MODEL_CRITIC=anthropic/claude-opus-5-5.
                        The text before the first slash counts as a provider only when it is one: "pi/openai-codex/gpt-6.2-sol" is Pi running
                        "openai-codex/gpt-6.2-sol". --llm ignores a setting that names a different provider.
  ANTHROPIC_API_KEY, OPENAI_API_KEY   the key for that provider; each is sent only to its own provider
  OLLAMA_HOST           the Ollama app, default http://127.0.0.1:11434, with or without /v1 (local models, and Ollama Cloud through the signed-in app; no key)
  OLLAMA_API_KEY        Ollama Cloud direct: sent only to https://ollama.com (the default route for ollama)
  OLLAMA_CLOUD_VIA      direct or local: how an ollama agent reaches Ollama Cloud (unset: local when OLLAMA_HOST is set, else direct)
  pi                    the Pi coding agent CLI on PATH, using the logins already in Pi
  chatgpt               your ChatGPT plan through Pi's openai-codex login (run "pi auth login openai-codex" once); no key, no per-call cost
  MAESTRO_LLM_TIMEOUT_MS  per-answer timeout, default 300000

Env: ATELIER_WHISPER_MODEL (default "small")`;

function report(s: ProjectState): string {
  const out: string[] = [`Project ${basename(s.dir)}: ${s.brief}`, '', 'Scores'];
  if (!s.reviews.length) out.push('  (no critiques yet)');
  s.reviews.forEach((r, i) => {
    const fails = Object.entries(r.perRubric).filter(([, ok]) => !ok).map(([id]) => id);
    out.push(`  round ${i + 1}: ${r.score}/100  render ${r.renderId}${fails.length ? `  failing: ${fails.join(', ')}` : ''}`);
  });
  out.push('', 'Tickets');
  if (!s.tickets.length) out.push('  (none)');
  for (const t of s.tickets) out.push(`  ${t.id} [${t.status}] ${t.agent} / ${t.rubricRef} at ${fmt(t.tl[0])}-${fmt(t.tl[1])}, rounds ${t.round}: ${t.note}`);
  out.push('', 'EDL history');
  if (!s.edls.length) out.push('  (none)');
  for (const e of s.edls) out.push(`  v${e.version} by ${e.author}: ${e.clips.length} clips, ${tlDuration(e).toFixed(1)} s. ${e.reason}`);
  const fin = s.renders.find((r) => r.kind === 'final');
  out.push('', fin ? `Final render: ${fin.path}` : 'Final render: not yet');
  return out.join('\n');
}

// "--length 20-40": how long the finished video should be, in seconds, in place of the pack's own range.
function parseLength(raw: string | undefined): [number, number] | undefined {
  if (raw === undefined) return undefined;
  const m = /^(\d{1,3})-(\d{1,3})$/.exec(raw);
  if (!m || Number(m[1]) < 1 || Number(m[1]) >= Number(m[2])) throw new Error(`--length must be two rising numbers of seconds like 20-40, got "${raw}"`);
  return [Number(m[1]), Number(m[2])];
}

async function main(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv, allowPositionals: true,
    options: { brief: { type: 'string' }, out: { type: 'string' }, length: { type: 'string' }, llm: { type: 'string' }, pack: { type: 'string' }, name: { type: 'string' }, speed: { type: 'string' }, port: { type: 'string' }, seed: { type: 'string' }, minutes: { type: 'string' },
      fresh: { type: 'boolean' }, escalate: { type: 'boolean' }, simulate: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  const [cmd, arg] = positionals;
  if (values.help || !cmd) { console.log(HELP); return; }

  if (cmd === 'report') {
    if (!arg) throw new Error('usage: report <project>');
    const s = loadState(join('project', arg));
    if (!s) throw new Error(`no project "${arg}" (looked in project/${arg}/state.json)`);
    console.log(report(s));
    return;
  }
  if (cmd === 'run') {
    if (!arg || !values.brief || !values.pack) throw new Error('usage: run <video> --brief "<text>" --pack <pack.json> [--name <project>]');
    const llm = liveLLM(loadLLMConfig({ provider: values.llm }));   // a bad provider fails before any work
    const name = values.name ?? basename(arg, extname(arg));
    const dir = resolve('project', name);
    const s = loadState(dir) ?? newState(dir, [await assetFromFile('a1', resolve(arg))], values.brief, JSON.parse(readFileSync(values.pack, 'utf8')));
    await direct(s, { llm, agents: defaultAgents(), render: liveRender });
    console.log(`\nDone. See: bun src/cli.ts report ${name}`);
    return;
  }
  if (cmd === 'edit') {
    if (!arg || !values.brief || !values.pack) throw new Error('usage: edit <bundle-dir> --brief "<text>" --pack <pack.json> [--name <job>] [--simulate]');
    const name = values.name ?? basename(arg);
    if (!PROJECT_NAME.test(name)) throw new Error(`invalid job name "${name}": use letters, digits, - and _`);
    const config = values.simulate ? undefined : loadLLMConfig({ provider: values.llm });   // a bad provider fails before any work
    const stylePack: StylePack = JSON.parse(readFileSync(values.pack, 'utf8'));
    stylePack.pacing.targetLength = parseLength(values.length) ?? stylePack.pacing.targetLength;
    const r = await runEditJob({
      bundleDir: resolve(arg), dir: resolve('project', name), brief: values.brief, stylePack,
      llm: config ? () => liveLLM(config) : (s) => scriptedFor(s),
    });
    console.log(`\nResult bundle: ${r.resultDir}\nWarnings: ${r.warnings.length}. Unsupported: ${r.bundle.unsupported.length}. See: bun src/cli.ts report ${name}`);
    return;
  }
  if (cmd === 'moments') {
    if (!arg || !values.out) throw new Error('usage: moments <video> --out <file.json> [--brief "<what to look for>"] [--simulate]');
    const length = parseLength(values.length);
    const llm = values.simulate ? scriptedMoments : liveLLM(loadLLMConfig({ provider: values.llm }));   // a bad provider fails before any work
    if (!(await assetFromFile('a1', resolve(arg))).hasAudio) throw new Error('this video has no sound, so there is nothing to listen to');
    const words = await listen(resolve(arg), (share) => console.log(`progress ${share}`));
    console.log('progress 1');
    const moments = await findMoments(words, llm, values.brief ?? '', length);
    writeFileSync(values.out, JSON.stringify({ words: words.length, moments }));
    return;
  }
  if (cmd === 'simulate') {
    const num = (v: string | undefined, d: number, what: string) => {
      const n = v === undefined ? d : Number(v);
      if (!Number.isFinite(n) || n <= 0) throw new Error(`--${what} must be a positive number, got "${v}"`);
      return n;
    };
    await simulate({
      name: values.name ?? 'demo', speed: num(values.speed, 1, 'speed'), seed: num(values.seed, 1, 'seed'), minutes: num(values.minutes, 8, 'minutes'),
      fresh: !!values.fresh, escalate: !!values.escalate,
    });
    return;
  }
  if (cmd === 'serve') {
    const port = values.port === undefined ? 4317 : Number(values.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`--port must be 0-65535, got "${values.port}"`);
    const server = await startServer({ port, root: resolve('project') });
    console.log(`Streaming project/*/events.ndjson at http://127.0.0.1:${(server.address() as { port: number }).port}/events?project=<name>`);
    return;
  }
  throw new Error(`unknown command "${cmd}". Try --help.`);
}

main(process.argv.slice(2)).catch((e) => { console.error(`error: ${e instanceof Error ? e.message : e}`); process.exit(1); });
