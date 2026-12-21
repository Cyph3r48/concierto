// A ugc-bundle/1 folder in, a ProjectState out. This is the import boundary: bundle microseconds become seconds here.
//
//   main video track  -> the first EDL (author 'import'); its assets become the project's assets, in order of first use
//   caption cues      -> mapped back to asset time through the main track, then spread into words: the transcript the
//                        agents read (no ASR). The Captioner still writes the captions for the new cut.
//   audio on the clips -> the clips' own audio (an audio track that repeats the main track's items)
//   other audio        -> pass-through layers (music keeps its gain and fades)
//   anything else      -> named in `unsupported`, and handed back in the result bundle. Nothing is dropped silently.
import { reconstruct, validateBundle } from '../../bundle/src/index.ts';
import type { EditableItem, EditableProject, EditableTrack } from '../../bundle/src/index.ts';
import { flagFillers } from './archivist.ts';
import { cuesToSource, spreadWords, wordsOfCues } from './captions-in.ts';
import { newState } from './state.ts';
import type { Asset, AudioLayer, Clip, ProjectState, StylePack } from './types.ts';
import { usToSec } from './units.ts';

// By the convention of the Studio's exporter, the track named `voice` is the clips' own speech.
// Audio under that name that does not repeat the picture's clips (a converted voice) cannot be cut with the picture.
export const VOICE_TRACK = 'voice';

export type ImportResult = { ok: true; state: ProjectState } | { ok: false; errors: string[] };

const sig = (i: EditableItem) => `${i.assetId}|${i.srcIn}|${i.srcOut}|${i.at}`;

function layerOf(t: EditableTrack): AudioLayer {
  const assets = new Map<string, Asset>();
  for (const i of t.items) assets.set(i.assetId, { id: i.assetId, path: i.file, duration: 0, hasAudio: true });
  return {
    id: t.id, assets: [...assets.values()],
    items: t.items.map((i) => ({ assetId: i.assetId, srcIn: usToSec(i.srcIn), srcOut: usToSec(i.srcOut), at: usToSec(i.at), gainDb: i.gainDb, fadeIn: usToSec(i.fadeIn), fadeOut: usToSec(i.fadeOut) })),
  };
}

export function importBundle(bundleDir: string, dir: string, brief: string, stylePack: StylePack): ImportResult {
  const checked = validateBundle(bundleDir);
  if (!checked.ok) return { ok: false, errors: checked.errors.map((e) => `${e.at}: ${e.message}`) };
  const edit: EditableProject = reconstruct(checked.bundle, checked.root);
  const declared = new Map(checked.bundle.assets.map((a) => [a.id, a]));
  const unsupported = [...edit.unsupported];

  const [main, ...overlays] = edit.tracks.filter((t) => t.kind === 'video' && t.items.length);
  if (!main) return { ok: false, errors: ['the bundle has no video track with items to edit'] };
  for (const t of overlays) unsupported.push(`video track "${t.id}" (${t.items.length} item${t.items.length === 1 ? '' : 's'}) stacks over the main picture; the editor edits one picture track, so it is not carried`);

  const assets: Asset[] = [];
  for (const i of main.items) {
    if (assets.some((a) => a.id === i.assetId)) continue;
    assets.push({ id: i.assetId, path: i.file, duration: usToSec(declared.get(i.assetId)!.duration), hasAudio: declared.get(i.assetId)!.hasAudio ?? true });
  }
  const clips: Clip[] = main.items.map((i) => ({ id: i.id, assetId: i.assetId, srcIn: usToSec(i.srcIn), srcOut: usToSec(i.srcOut) }));
  const end = main.items.at(-1)!.end;
  if (main.items.some((i, k) => i.at !== (k ? main.items[k - 1].end : 0))) unsupported.push(`video track "${main.id}" has gaps between clips; the editor closes them`);

  const mainSigs = new Set(main.items.map(sig));
  const layers: AudioLayer[] = [];
  for (const t of edit.tracks.filter((t) => t.kind === 'audio' && t.items.length)) {
    const linked = t.items.length === main.items.length && t.items.every((i) => mainSigs.has(sig(i)));
    if (linked) {
      if (t.items.some((i) => i.gainDb !== 0)) unsupported.push(`audio track "${t.id}": a gain on the clips' own audio is not applied`);
      const fade = Math.max(...t.items.map((i) => Math.max(i.fadeIn, i.fadeOut)));
      if (fade > 0) unsupported.push(`audio track "${t.id}": the fades on cut edges (up to ${Math.round(fade / 1000)} ms) are not re-applied; the editor cuts the clips' audio hard`);
    } else if (t.id === VOICE_TRACK) {
      unsupported.push(`audio track "${t.id}" is not the picture clips' own audio (a converted voice?); the editor cannot cut it with the picture, so the clips' own audio is used`);
    } else {
      layers.push(layerOf(t));
    }
  }
  for (const l of layers) for (const a of l.assets) a.duration = usToSec(declared.get(a.id)!.duration);

  // Captions: timeline time -> asset time, so the agents get a transcript with no ASR run.
  const seconds = (i: EditableItem) => ({ assetId: i.assetId, srcIn: usToSec(i.srcIn), srcOut: usToSec(i.srcOut), at: usToSec(i.at) });
  const cues = edit.captions.cues.map((c) => ({ start: usToSec(c.start), end: usToSec(c.end), text: c.text }));
  const mapped = cuesToSource(main.items.map(seconds), cues);
  const words = wordsOfCues(mapped, flagFillers);
  // A bundle with no captions (imported footage) leaves words unset, so the Archivist runs ASR.
  if (cues.length) for (const a of assets) a.words = words.get(a.id) ?? [];
  const lost = cues.reduce((n, c) => n + spreadWords(c.text, c.start, c.end).length, 0) - mapped.reduce((n, c) => n + spreadWords(c.text, c.srcStart, c.srcEnd).length, 0);
  if (lost > 0) unsupported.push(`captions: ${lost} word${lost === 1 ? '' : 's'} fall${lost === 1 ? 's' : ''} where no clip of the main video track plays and ${lost === 1 ? 'is' : 'are'} not carried`);

  const s = newState(dir, assets, brief, stylePack);
  s.layers = layers;
  s.output = { width: edit.canvas.width, height: edit.canvas.height, frameRate: edit.frameRate };
  s.origin = { projectId: edit.projectId, revision: edit.revision, timeline: usToSec(end), unsupported: [...new Set(unsupported)] };
  s.edls = [{ version: 1, clips, author: 'import', reason: `The cut this bundle (${edit.projectId} r${edit.revision}) arrived with: its main video track.` }];
  return { ok: true, state: s };
}
