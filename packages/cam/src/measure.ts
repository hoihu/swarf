/**
 * What the part will measure (lathe): the diameters and lengths that come out of the final
 * material model, read from the face towards the chuck. A pure read of the slices; the numbers are
 * the model's, not a measured part, and say so.
 */
import type { LatheMaterial } from './sim.ts';

/** A plain diameter between two Zs, or a chamfer, radius or taper (a blend) from Ø d to Ø dEnd. */
export type LatheStep =
  | { kind: 'cylinder'; d: number; zFrom: number; zTo: number; length: number }
  | { kind: 'blend'; d: number; dEnd: number; zFrom: number; zTo: number; length: number };

interface LatheReadout {
  /** The front face and the back face (the part-off, or the chuck face if nothing parts it off). */
  faceZ: number;
  backZ: number;
  partedOff: boolean;
  /** Overall length, face to back face. */
  length: number;
  outside: LatheStep[];
  /** Bores, where there are any (solid stretches are left out). */
  bore: LatheStep[];
  /** Z resolution: one slice (mm). */
  resolution: number;
  note: string;
}

/** Slices whose Ø is the same within this are one diameter (float noise, not a taper). */
const SAME = 1e-3;
/** A diameter has to run at least this many slices; anything shorter is part of a blend. */
const MIN_SLICES = 5;

const mm = (v: number) => Math.round(v * 1e4) / 1e4;
const dia = (r: number) => Math.round(2 * r * 1e3) / 1e3;

export function measureLathe(m: LatheMaterial): LatheReadout {
  const solid = (i: number) => m.r[i]! > m.b[i]! + 0.02;
  const top = (i: number) => mm(m.z0 + (i + 1) * m.dz);
  let front = m.n - 1;
  while (front >= 0 && !solid(front)) front--;
  let back = front;
  while (back > 0 && solid(back - 1)) back--;
  const partedOff = back > 0;
  const note = `Read from the material model, not measured: Z to ±${m.dz} mm (one slice). The tool's nose radius, detail of chamfers and radii finer than a slice, and thread flanks are not modelled.`;
  if (front < 0) return { faceZ: m.chuckZ, backZ: m.chuckZ, partedOff: false, length: 0, outside: [], bore: [], resolution: m.dz, note };

  /** Cylinders and blends of one radius array over the part, front to back. */
  const steps = (v: Float32Array): LatheStep[] => {
    const out: LatheStep[] = [];
    let blendFrom = -1; // index of the first slice of an open blend
    const closeBlend = (last: number) => {
      if (blendFrom < 0) return;
      out.push({ kind: 'blend', d: dia(v[blendFrom]!), dEnd: dia(v[last]!), zFrom: top(blendFrom), zTo: top(last - 1), length: mm(top(blendFrom) - top(last - 1)) });
      blendFrom = -1;
    };
    for (let i = front; i >= back; ) {
      let j = i;
      while (j - 1 >= back && Math.abs(v[j - 1]! - v[i]!) * 2 < SAME) j--;
      if (i - j + 1 >= MIN_SLICES) {
        closeBlend(i + 1);
        out.push({ kind: 'cylinder', d: dia(v[i]!), zFrom: top(i), zTo: top(j - 1), length: mm(top(i) - top(j - 1)) });
      } else if (blendFrom < 0) blendFrom = i;
      i = j - 1;
    }
    closeBlend(back);
    return out;
  };

  const faceZ = top(front);
  const backZ = top(back - 1);
  return {
    faceZ,
    backZ,
    partedOff,
    length: mm(faceZ - backZ),
    outside: steps(m.r),
    bore: steps(m.b).filter((s) => s.d > 0 || (s.kind === 'blend' && s.dEnd > 0)),
    resolution: m.dz,
    note,
  };
}
