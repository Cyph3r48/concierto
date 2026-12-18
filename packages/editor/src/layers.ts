// Audio layers (music and other non-voice tracks) laid onto a cut that may be shorter than the one they came with.
// Pure, so the renderer and the result bundle read the same plan.
import type { AudioLayer, LayerItem } from './types.ts';

const EPS = 1e-3;
const length = (i: LayerItem) => i.srcOut - i.srcIn;

// Items keep their timeline position. Anything past `end` is dropped, an item over `end` is trimmed, and the layer's
// closing fade moves to its new last item. `was` is the length of the timeline the layer came with.
export function fitLayer(layer: AudioLayer, end: number, was: number): { items: LayerItem[]; note?: string } {
  const sorted = [...layer.items].sort((a, b) => a.at - b.at);
  const tail = sorted.at(-1);
  const reachedEnd = !!tail && tail.at + length(tail) >= was - EPS;   // a bed runs to the end of the timeline it came with
  const closing = reachedEnd ? tail.fadeOut : 0;
  const items: LayerItem[] = [];
  for (const it of sorted) {
    if (it.at >= end - EPS) continue;
    const cut = it.at + length(it) > end + EPS;
    const kept = cut ? { ...it, srcOut: it.srcIn + (end - it.at) } : { ...it };
    if (cut) kept.fadeOut = closing;
    items.push(kept);
  }
  const last = items.at(-1);
  if (last && last.at + length(last) >= end - EPS && closing > 0) last.fadeOut = Math.min(closing, length(last));
  const stops = last ? last.at + length(last) : 0;
  const lost = sorted.length - items.length;
  const parts = [
    lost ? `${lost} item${lost === 1 ? '' : 's'} start${lost === 1 ? 's' : ''} after the cut ends and ${lost === 1 ? 'is' : 'are'} dropped` : '',
    reachedEnd && stops < end - 0.05 ? `it stops ${(end - stops).toFixed(2)} s before the cut ends` : '',
  ].filter(Boolean);
  return { items, ...(parts.length ? { note: `audio track "${layer.id}": ${parts.join('; ')}` } : {}) };
}
