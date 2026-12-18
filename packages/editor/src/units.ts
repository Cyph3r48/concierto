// The one place seconds and the bundle's integer microseconds meet. Inside the editor every time is a float in
// seconds. A bundle holds whole microseconds. Only units.ts, import.ts and export.ts may name a bundle type or
// a microsecond value (test/units.test.ts checks that), so a microsecond can never leak into an agent's prompt.
import { MAX_MICROS } from '../../bundle/src/index.ts';
import type { Micros } from '../../bundle/src/index.ts';

export function usToSec(us: Micros): number {
  if (!Number.isInteger(us) || us < 0 || us > MAX_MICROS) throw new Error(`not a whole number of microseconds in range: ${us}`);
  return us / 1e6;
}

export function secToUs(s: number): Micros {
  if (!Number.isFinite(s) || s < 0) throw new Error(`not a time in seconds: ${s}`);
  const us = Math.round(s * 1e6);
  if (us > MAX_MICROS) throw new Error(`time is longer than the bundle allows: ${s} s`);
  return us;
}

// Items laid end to end by whole microseconds: each starts exactly where the one before it ends, so rounding
// can neither open a gap nor make two items overlap. `length` is the item's own length rounded once.
export function placeEndToEnd(lengthsSec: number[]): { at: Micros; length: Micros }[] {
  let at = 0;
  return lengthsSec.map((s) => { const length = secToUs(s); const placed = { at, length }; at += length; return placed; });
}

// A trim in microseconds that cannot run past the asset: rounding two seconds values may add a microsecond.
export function trimToUs(srcIn: number, srcOut: number, assetLength: Micros): { srcIn: Micros; srcOut: Micros } {
  const out = { srcIn: Math.min(secToUs(srcIn), assetLength), srcOut: Math.min(secToUs(srcOut), assetLength) };
  if (!(out.srcIn < out.srcOut)) throw new Error(`trim ${srcIn}-${srcOut} s is empty once rounded to microseconds inside a ${assetLength} us asset`);
  return out;
}
