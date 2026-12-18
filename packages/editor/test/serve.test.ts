import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { startServer } from '../src/serve.ts';
import { tmp } from './helpers.ts';

const line = (n: number) => JSON.stringify({ t: '2026-12-14T00:00:00Z', kind: 'note', agent: 'director', msg: `m${n}` });

async function boot(project: string, initial: string) {
  const root = tmp();
  mkdirSync(join(root, project));
  const file = join(root, project, 'events.ndjson');
  writeFileSync(file, initial);
  const server = await startServer({ port: 0, root });
  const port = (server.address() as { port: number }).port;
  return { root, file, server, port, close: () => { server.closeAllConnections(); server.close(); } };
}

const request = (port: number, path: string) => new Promise<IncomingMessage>((ok, bad) => get({ port, host: '127.0.0.1', path }, ok).on('error', bad));

// Resolves with the messages seen so far once `n` data messages have arrived.
function collect(res: IncomingMessage, n: number): Promise<string[]> {
  return new Promise((ok) => {
    let buf = '';
    const msgs: string[] = [];
    res.setEncoding('utf8');
    res.on('data', (d: string) => {
      buf += d;
      for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
        const block = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = block.split('\n').find((l) => l.startsWith('data: '));
        if (data) msgs.push(data.slice(6));
      }
      if (msgs.length >= n) ok(msgs);
    });
  });
}

const within = <T>(p: Promise<T>, ms = 5000) => Promise.race([p, new Promise<never>((_, bad) => setTimeout(() => bad(new Error('timed out')), ms))]);

test('serve replays existing lines, then delivers lines appended later, even split across writes', async () => {
  const t = await boot('p1', `${line(1)}\n${line(2)}\n`);
  try {
    const res = await request(t.port, '/events?project=p1');
    assert.equal(res.statusCode, 200);
    assert.match(String(res.headers['content-type']), /text\/event-stream/);
    assert.equal(res.headers['access-control-allow-origin'], '*');
    const got = collect(res, 4);
    await new Promise((r) => setTimeout(r, 250));
    appendFileSync(t.file, line(3) + '\n');
    const half = line(4);
    appendFileSync(t.file, half.slice(0, 20));
    await new Promise((r) => setTimeout(r, 250));
    appendFileSync(t.file, half.slice(20) + '\n');
    assert.deepEqual(await within(got), [line(1), line(2), line(3), line(4)]);
  } finally { t.close(); }
});

test('serve skips what a reconnecting client already has (Last-Event-ID)', async () => {
  const t = await boot('p1', `${line(1)}\n${line(2)}\n${line(3)}\n`);
  try {
    const res = await new Promise<IncomingMessage>((ok, bad) => get({ port: t.port, host: '127.0.0.1', path: '/events?project=p1', headers: { 'Last-Event-ID': '1' } }, ok).on('error', bad));
    assert.deepEqual(await within(collect(res, 1)), [line(3)]);
  } finally { t.close(); }
});

test('serve rejects project names that are not plain, and lists projects', async () => {
  const t = await boot('p1', '');
  try {
    for (const bad of ['../x', '%2e%2e%2fx', 'a/b', 'a.b', '', '..']) {
      const res = await request(t.port, `/events?project=${bad}`);
      assert.equal(res.statusCode, 400, `project=${bad}`);
      res.resume();
    }
    const none = await request(t.port, '/events');
    assert.equal(none.statusCode, 400);
    none.resume();
    const list = await request(t.port, '/projects');
    assert.equal(list.headers['access-control-allow-origin'], '*');
    let body = '';
    for await (const c of list) body += c;
    assert.deepEqual(JSON.parse(body), ['p1']);
  } finally { t.close(); }
});
