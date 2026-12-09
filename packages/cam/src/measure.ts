/**
 * What the part will measure: on the lathe the diameters and lengths that come out of the final
 * material model, read from the face towards the chuck; on the mill the top, the floors cut below
 * it and an outline cut through, read from the height map. A pure read of the model; the numbers
 * are the model's, not a measured part, and say so.
 */
import { MillMaterial, type LatheMaterial } from './sim.ts';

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

/** A floor cut below the top: one connected patch of cells at one Z. Sizes over the cells (±1 cell). */
interface MillLevel {
  z: number;
  depth: number;
  /** Down to the stock's bottom. */
  through: boolean;
  /** Round to within 2 cells: w (= l) is its Ø, from its area. Otherwise w × l is its extent in X and Y. */
  round: boolean;
  w: number;
  l: number;
  /** Centre of the extent. */
  x: number;
  y: number;
}

interface MillReadout {
  /** The highest flat Z left, and whether it lies below the raw top (nothing of the raw top is left). */
  top: { z: number; faced: boolean };
  /** Shallow to deep, then front to back, left to right. */
  levels: MillLevel[];
  /** A part cut free on tabs (or loose): the size of its top, when the cut runs round most of it. */
  outline: { w: number; l: number; x: number; y: number } | null;
  /** XY resolution: one cell (mm). */
  cell: number;
  note: string;
}

/** Cells within this of each other in Z are one floor. */
const FLAT = 0.02;
/** A floor has to be this many cells either side of one of its cells: 5 cells wide somewhere. */
const NEAR = [-2, -1, 0, 1, 2];

/**
 * Read a mill part off its height map (block stock only: round stock and the lathe give null).
 * Floors narrower than 5 cells (chamfers, drill points, the slopes of a V-cutter, the ledge a
 * thread mill leaves) are left out rather than guessed at.
 */
export function measureMill(material: unknown): MillReadout | null {
  if (!(material instanceof MillMaterial) || material.own) return null;
  const { h, nx, ny, cell: c, bottom } = material;
  const label = new Int32Array(nx * ny).fill(-1);
  const patches: { z: number; cells: number[]; core: boolean }[] = [];
  for (let k0 = 0; k0 < h.length; k0++) {
    if (label[k0]! >= 0) continue;
    const z = h[k0]!;
    const id = patches.length;
    const cells = [k0];
    label[k0] = id;
    for (let q = 0; q < cells.length; q++) {
      const k = cells[q]!;
      const i = k % nx;
      for (const n of [i > 0 ? k - 1 : -1, i < nx - 1 ? k + 1 : -1, k - nx, k + nx]) {
        if (n >= 0 && n < h.length && label[n]! < 0 && Math.abs(h[n]! - z) <= FLAT) (label[n] = id), cells.push(n);
      }
    }
    // a cell with the 5 × 5 round it in the patch: it is at least 5 cells wide somewhere
    const inside = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < ny && label[j * nx + i] === id;
    const core = cells.some((k) => NEAR.every((dj) => NEAR.every((di) => inside((k % nx) + di, Math.floor(k / nx) + dj))));
    patches.push({ z, cells, core });
  }
  const kept = patches.filter((p) => p.core);
  if (!kept.length) return null; // a block under 5 cells across: nothing to say for sure
  const topZ = Math.max(...kept.map((p) => p.z));
  const box = (cells: number[]) => {
    let [i0, i1, j0, j1] = [nx, -1, ny, -1];
    for (const k of cells) {
      const i = k % nx;
      const j = Math.floor(k / nx);
      [i0, i1, j0, j1] = [Math.min(i0, i), Math.max(i1, i), Math.min(j0, j), Math.max(j1, j)];
    }
    return { i0, i1, j0, j1, w: mm((i1 - i0 + 1) * c), l: mm((j1 - j0 + 1) * c), x: mm(((i0 + i1 + 1) * c) / 2), y: mm(((j0 + j1 + 1) * c) / 2) };
  };
  const through = (z: number) => z <= bottom + FLAT;

  // a top patch off the block's edge, with most of what is round it cut through
  let outline: MillReadout['outline'] = null;
  let ring = new Set<number>();
  for (const p of kept) {
    if (p.z < topZ - FLAT) continue;
    const b = box(p.cells);
    if (b.i0 === 0 || b.j0 === 0 || b.i1 === nx - 1 || b.j1 === ny - 1) continue;
    const id = label[p.cells[0]!]!;
    const edge = new Set<number>();
    for (const k of p.cells) for (const n of [k - 1, k + 1, k - nx, k + nx]) if (label[n] !== id) edge.add(n);
    const cut = [...edge].filter((n) => through(h[n]!)).length;
    if (cut > edge.size / 2 && (!outline || b.w * b.l > outline.w * outline.l)) {
      outline = { w: b.w, l: b.l, x: b.x, y: b.y };
      ring = new Set([...edge].map((n) => label[n]!));
    }
  }

  const levels: MillLevel[] = [];
  for (const p of kept) {
    if (p.z >= topZ - FLAT || ring.has(label[p.cells[0]!]!)) continue;
    const b = box(p.cells);
    // round: every cell of the extent is in the patch inside the circle and out of it outside, but near the rim
    const r = (b.w + b.l) / 4;
    const id = label[p.cells[0]!]!;
    let round = Math.abs(b.w - b.l) <= 2 * c;
    for (let j = b.j0; round && j <= b.j1; j++)
      for (let i = b.i0; round && i <= b.i1; i++) {
        const d = Math.hypot((i + 0.5) * c - b.x, (j + 0.5) * c - b.y);
        if ((label[j * nx + i] === id) !== (d <= r) && Math.abs(d - r) > 2 * c) round = false;
      }
    const d = round ? mm(2 * Math.sqrt((p.cells.length * c * c) / Math.PI)) : 0;
    levels.push({ z: mm(p.z), depth: mm(topZ - p.z), through: through(p.z), round, w: round ? d : b.w, l: round ? d : b.l, x: b.x, y: b.y });
  }
  levels.sort((a, b) => a.depth - b.depth || a.y - b.y || a.x - b.x);
  const note = `Read from the material model, not measured: X and Y to ±${+c.toFixed(2)} mm (one cell), Z as cut. Floors narrower than 5 cells (chamfers, drill points, thread ends) are left out.`;
  return { top: { z: mm(topZ), faced: topZ < material.top - FLAT }, levels, outline, cell: mm(c), note };
}
