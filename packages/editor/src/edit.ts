// One edit job: a bundle in, the cut, a result bundle out. This is what the Maestro tab will start.
// It reads nothing but the bundle folder it is given (no provider key, no Studio database) and writes only inside `dir`.
import { join } from 'node:path';
import { defaultAgents, direct } from './director.ts';
import type { Registry } from './director.ts';
import { existingResult, exportResult } from './export.ts';
import type { ExportResult } from './export.ts';
import { importBundle } from './import.ts';
import { probeDuration } from './proc.ts';
import { liveRender } from './render.ts';
import type { RenderTools } from './render.ts';
import { loadState, log, saveState } from './state.ts';
import type { LLM, ProjectState, StylePack } from './types.ts';

export interface EditJob {
  bundleDir: string;      // the incoming ugc-bundle/1 folder
  dir: string;            // the job's own folder: state.json, events.ndjson, renders/, result/
  brief: string;
  stylePack: StylePack;
  llm: (s: ProjectState) => LLM;   // made once the project exists, so a scripted model can read its transcript
  render?: RenderTools;
  agents?: Registry;
}
export interface EditResult { state: ProjectState; resultDir: string; bundle: Extract<ExportResult, { ok: true }>['bundle']; warnings: string[] }

// Running the same job again resumes it: the saved state is kept, finished steps are not redone, and a result bundle
// that is already written and valid is returned as it is.
export async function runEditJob(job: EditJob): Promise<EditResult> {
  let s = loadState(job.dir);
  if (!s) {
    const imported = importBundle(job.bundleDir, job.dir, job.brief, job.stylePack);
    if (!imported.ok) throw new Error(`the bundle was refused:\n  ${imported.errors.join('\n  ')}`);
    s = imported.state;
    saveState(s);
  }
  const render = job.render ?? liveRender;
  let result: Omit<EditResult, 'state'> | undefined;
  await direct(s, {
    llm: job.llm(s), render, agents: job.agents ?? defaultAgents(render),
    // The job is done only when the result bundle exists and the importer has passed it.
    async finish(st) {
      const out = join(st.dir, 'result', `bundle-r${(st.origin?.revision ?? 0) + 1}`);
      const final = st.renders.findLast((r) => r.kind === 'final')!;
      const [duration, loud] = await Promise.all([probeDuration(final.path), render.loudness(final)]);
      const done = existingResult(out) ?? exportResult(st, out, { duration, lufs: loud.lufs });
      if (!done.ok) throw new Error(`the result bundle was refused:\n  ${done.errors.join('\n  ')}`);
      result = { resultDir: done.dir, bundle: done.bundle, warnings: done.warnings };
      log(st, 'director', `Result bundle written and validated: revision ${done.bundle.revision}, ${done.bundle.tracks.length} tracks, ${done.bundle.unsupported.length} unsupported note(s).`);
    },
  });
  return { state: s, ...result! };
}
