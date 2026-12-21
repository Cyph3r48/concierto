import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const dir = new URL('../src/', import.meta.url);
const sources = readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => [f, readFileSync(new URL(f, dir), 'utf8')] as const);

// The editor downloads nothing. Only the live model clients (the Anthropic SDK in llm.ts, the OpenAI-compatible
// adapter llm-openai.ts) and the read-only event stream server (serve.ts, bound to loopback) may touch the network
// at all. Exactly one file may call fetch(): llm-openai.ts. No file may open a socket.
test('no editor source fetches, opens a socket or shells out to a downloader', () => {
  for (const [f, text] of sources) {
    const code = text.replace(/^\s*\/\/.*$/gm, '');
    if (f !== 'llm-openai.ts') assert.doesNotMatch(code, /\bfetch\(/, `${f} calls fetch`);
    assert.doesNotMatch(code, /node:https['"]|node:net['"]|node:tls['"]|node:dgram['"]|WebSocket|XMLHttpRequest|yt-dlp|\bcurl\b|\bwget\b/, `${f} reaches for the network`);
    if (f !== 'serve.ts') assert.doesNotMatch(code, /node:http['"]/, `${f} opens an HTTP connection`);
  }
});

// The environment is read in two places: llm.ts (the provider choice and key, once, at the boundary) and proc.ts (the
// allowlist for children). Nothing else reads it, and nothing reads a key out of a bundle.
test('the environment is read only by proc.ts and llm.ts, and bundle code never names a key', () => {
  const readers = sources.filter(([, t]) => /process\.env/.test(t)).map(([f]) => f).sort();
  assert.deepEqual(readers, ['llm.ts', 'proc.ts']);
  for (const f of ['import.ts', 'export.ts', 'captions-in.ts']) assert.doesNotMatch(sources.find(([n]) => n === f)![1], /API_KEY|apiKey|secret|process\.env/i, f);
});

// The one sanctioned download lives outside src/, so the rules above still hold for everything an edit runs. Edits never import it.
test('only setup/ may download, and no editor source imports it', () => {
  assert.deepEqual(readdirSync(new URL('../setup/', import.meta.url)).sort(), ['speech-cli.ts', 'speech-fetch.ts', 'speech.py']);
  for (const [f, text] of sources) assert.doesNotMatch(text, /from '[^']*setup\/speech-(fetch|cli)/, `${f} imports the download`);
});
