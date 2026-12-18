import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const dir = new URL('../src/', import.meta.url);
const sources = readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => [f, readFileSync(new URL(f, dir), 'utf8')] as const);

// The editor downloads nothing. Only the live model client (llm.ts, through the SDK) and the read-only event
// stream server (serve.ts, bound to loopback) may touch the network at all; no file may fetch() or open a socket.
test('no editor source fetches, opens a socket or shells out to a downloader', () => {
  for (const [f, text] of sources) {
    const code = text.replace(/^\s*\/\/.*$/gm, '');
    assert.doesNotMatch(code, /\bfetch\(|node:https['"]|node:net['"]|node:tls['"]|node:dgram['"]|WebSocket|XMLHttpRequest|yt-dlp|\bcurl\b|\bwget\b/, `${f} reaches for the network`);
    if (f !== 'serve.ts') assert.doesNotMatch(code, /node:http['"]/, `${f} opens an HTTP connection`);
  }
});

// A provider key is read in one place, by the SDK on the first live call. Nothing else in the editor reads the
// environment (workers get an allowlist from proc.ts), and nothing reads a key out of a bundle.
test('the environment is read only by proc.ts and llm.ts, and bundle code never names a key', () => {
  const readers = sources.filter(([, t]) => /process\.env/.test(t)).map(([f]) => f).sort();
  assert.deepEqual(readers, ['llm.ts', 'proc.ts']);
  for (const f of ['import.ts', 'export.ts', 'captions-in.ts']) assert.doesNotMatch(sources.find(([n]) => n === f)![1], /API_KEY|apiKey|secret|process\.env/i, f);
});
