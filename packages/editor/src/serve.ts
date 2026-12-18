// Read-only SSE stream of a project's events.ndjson, for the Control Room UI. node:http only.
//   GET /events?project=<name>   replay from the start, then follow appended lines
//   GET /projects                JSON list of project names
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { closeSync, openSync, readdirSync, readSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { PROJECT_NAME, eventsPath } from './state.ts';

const POLL_MS = 100;
const HEARTBEAT_MS = 15_000;
const CORS = { 'Access-Control-Allow-Origin': '*' };

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { ...CORS, 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

// Tails a file by polling. Holds back a trailing partial line until its newline arrives, and starts over if the file shrinks.
function follow(path: string, onLine: (line: string) => void): () => void {
  let offset = 0;
  let rest = '';
  let decoder = new StringDecoder('utf8');
  const tick = () => {
    let size: number;
    try { size = statSync(path).size; } catch { return; }   // not created yet
    if (size < offset) { offset = 0; rest = ''; decoder = new StringDecoder('utf8'); }
    if (size === offset) return;
    const fd = openSync(path, 'r');
    try {
      const buf = Buffer.alloc(size - offset);
      const n = readSync(fd, buf, 0, buf.length, offset);
      offset += n;
      rest += decoder.write(buf.subarray(0, n));
    } finally { closeSync(fd); }
    const lines = rest.split('\n');
    rest = lines.pop()!;
    lines.filter(Boolean).forEach(onLine);
  };
  const timer = setInterval(tick, POLL_MS);
  tick();
  return () => clearInterval(timer);
}

function events(req: IncomingMessage, res: ServerResponse, root: string, project: string | null) {
  if (project === null || !PROJECT_NAME.test(project)) return json(res, 400, { error: 'project must match [A-Za-z0-9_-]+' });
  res.writeHead(200, { ...CORS, 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
  // A reconnecting EventSource sends the last id it saw; skip what it already has.
  const seen = Number(req.headers['last-event-id'] ?? -1);
  let n = 0;
  const stop = follow(eventsPath(resolve(root, project)), (line) => {
    const id = n++;
    if (id <= seen) return;
    try { JSON.parse(line); } catch { return; }   // a corrupt line is skipped, not forwarded
    res.write(`id: ${id}\ndata: ${line}\n\n`);
  });
  const beat = setInterval(() => res.write(': ping\n\n'), HEARTBEAT_MS);
  res.on('close', () => { stop(); clearInterval(beat); });
}

export function startServer(opts: { port: number; root: string; host?: string }): Promise<Server> {
  const server = createServer((req, res) => {
    if (req.method !== 'GET') return json(res, 405, { error: 'GET only' });
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/events') return events(req, res, opts.root, url.searchParams.get('project'));
    if (url.pathname === '/projects') {
      let names: string[] = [];
      try { names = readdirSync(opts.root, { withFileTypes: true }).filter((d) => d.isDirectory() && PROJECT_NAME.test(d.name)).map((d) => d.name).sort(); } catch { /* no projects yet */ }
      return json(res, 200, names);
    }
    json(res, 404, { error: 'not found' });
  });
  return new Promise((done, fail) => {
    server.once('error', fail);
    // Loopback only: the stream carries the owner's project content, and CORS is open to any local page.
    server.listen(opts.port, opts.host ?? '127.0.0.1', () => done(server));
  });
}
