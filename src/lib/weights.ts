// Per-engine weight multiplier. Saved to localStorage and applied in
// both scoring functions. Default = 1 (full weight). Range 0..2.
//
// Kept separate from the scoring code so the raw weights stay declarative
// and the user-tuned multipliers sit on top.

import { KEYS, loadJSON, saveJSON } from './storage';
import type { EngineName } from './types';

export type EngineWeightMult = Partial<Record<EngineName, number>>;

export function loadWeightMult(): EngineWeightMult {
  return loadJSON<EngineWeightMult>(KEYS.ENGINE_WEIGHT_MULT, {});
}
export function saveWeightMult(m: EngineWeightMult): void {
  saveJSON(KEYS.ENGINE_WEIGHT_MULT, m);
}
export function mult(m: EngineWeightMult, name: EngineName): number {
  const v = m[name];
  if (v == null || !Number.isFinite(v) || v < 0) return 1;
  return v;
}
