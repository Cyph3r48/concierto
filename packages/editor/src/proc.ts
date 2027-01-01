import { execFile } from 'node:child_process';

// What a render, probe or ASR child inherits: tool locations, locale and the Whisper model name, nothing else.
// A provider key, a proxy or a token in the parent's environment never reaches ffmpeg or Python, and the
// Hugging Face and uv caches are told to stay offline so a missing model fails instead of downloading.
const WORKER_ENV_KEYS = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'TZ', 'XDG_CACHE_HOME', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'HF_HOME', 'UV_CACHE_DIR', 'UV_PYTHON_INSTALL_DIR', 'ATELIER_WHISPER_MODEL'];

export function workerEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = { HF_HUB_OFFLINE: '1', TRANSFORMERS_OFFLINE: '1', UV_OFFLINE: '1', PYTHONUNBUFFERED: '1' };
  for (const k of WORKER_ENV_KEYS) if (base[k] !== undefined) env[k] = base[k]!;
  return env;
}

export function run(cmd: string, args: string[], opts: { cwd?: string; env?: Record<string, string>; onStdout?: (chunk: string) => void; onStderr?: (chunk: string) => void; signal?: AbortSignal } = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { cwd: opts.cwd, env: opts.env ?? workerEnv(), maxBuffer: 64 * 1024 * 1024, signal: opts.signal }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} failed: ${err.message}\n${stderr.slice(-2000)}`));
      else resolve({ stdout, stderr });
    });
    if (opts.onStdout) child.stdout?.on('data', (d) => opts.onStdout!(String(d)));
    if (opts.onStderr) child.stderr?.on('data', (d) => opts.onStderr!(String(d)));
  });
}

// stdout as bytes, for raw video frames.
export function runBytes(cmd: string, args: string[]): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { env: workerEnv(), encoding: 'buffer', maxBuffer: 512 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} failed: ${err.message}\n${String(stderr).slice(-2000)}`));
      else resolve(stdout);
    });
  });
}

export async function probeDuration(path: string): Promise<number> {
  const { stdout } = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path]);
  return Number(stdout.trim());
}
