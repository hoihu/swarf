/**
 * The part contract: each dimension the user stated, read off the final material model. A
 * diameter the part misses by more than its tolerance plus the model's resolution is an error
 * and blocks the G-code like any other; where the model cannot tell, a note says so.
 */
import type { Diagnostic } from './diagnostic.ts';
import type { Job } from './schema.ts';
import { LatheMaterial, type MillMaterial, type RotaryMaterial } from './sim.ts';

/** Tolerance on a stated diameter when none is given (±mm). */
const INTENT_TOL = 0.05;

export function intentChecks(job: Job, analysis: { material: LatheMaterial | MillMaterial | RotaryMaterial | null }): Diagnostic[] {
  const m = analysis.material;
  return job.intent.flatMap((it): Diagnostic[] => {
    const name = `Ø${it.value} at Z${it.at}${it.source ? ` ("${it.source}")` : ''}`;
    if (!(m instanceof LatheMaterial)) return [{ severity: 'note', code: 'INTENT_UNMEASURED', message: `${name}: diameters are measured on lathe jobs only.` }];
    const r = m.radiusAt(it.at);
    if (r <= m.boreAt(it.at) + 0.02) return [{ severity: 'note', code: 'INTENT_UNMEASURED', message: `${name}: no material there in the finished part, nothing to measure.` }];
    const d = Math.round(2 * r * 1e3) / 1e3;
    const tol = it.tol ?? INTENT_TOL;
    if (Math.abs(d - it.value) <= tol + m.dz + 1e-6) return [];
    return [{ severity: 'error', code: 'INTENT_OFF', message: `${name}: the part will be Ø${d}, the contract says Ø${it.value} ±${tol} (model to ${m.dz} mm). Change the operation, or correct the contract if it was read wrongly.` }];
  });
}
