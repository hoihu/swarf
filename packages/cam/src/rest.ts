/**
 * What is still left inside a pocket after the operation that clears it: the corners a round
 * cutter cannot reach, read off the height map (rest machining, G10; the first step, a readout
 * only: no toolpath reads it). A pure read of the material model; when unsure it says less is left,
 * never more: metal less than REST_MARGIN above the floor, and cells on the pocket's outline (as
 * the grid places them), count as clean.
 */
import { simulate, type Analysis } from './check.ts';
import { withIds } from './generate.ts';
import { circle, inRegion, offsetRegion, type Loop, type Pt } from './geom2d.ts';
import { holesOf, shapeLoops } from './ops/mill.ts';
import type { Job, Operation } from './schema.ts';
import { MillMaterial } from './sim.ts';

/** Metal less than this (mm) above the floor is taken as cleared. */
const REST_MARGIN = 0.3;

export interface RestLeft {
  /** Height-map cells (y * nx + x) still above the floor by more than the margin. */
  cells: number[];
  nx: number;
  cell: number;
  /** The floor the operation cuts to. */
  floor: number;
  /** Area of those cells (mm²). */
  area: number;
  /** The most metal left above the floor (mm). */
  height: number;
  /** Their extent, cell edges (mm). */
  box: { x0: number; y0: number; x1: number; y1: number };
}

/** The operations that clear a region (inside contours do not: they leave the middle standing). */
const CLEARS: Operation['type'][] = ['mill_pocket_rect', 'mill_pocket_circle', 'mill_pocket'];

/** The region an operation clears, as loops on the stock (even-odd: islands are holes), and its floor; null for any other operation. */
function target(job: Job, op: Operation): { loops: Loop[]; floor: number } | null {
  switch (op.type) {
    case 'mill_pocket_rect': {
      const { x, y, w, h } = op;
      return { loops: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]], floor: op.zBottom };
    }
    case 'mill_pocket_circle':
      return { loops: holesOf(job, op).map((c) => circle([c.x, c.y], op.diameter / 2, 96)), floor: op.zBottom };
    case 'mill_pocket':
      return { loops: shapeLoops(job, op.shape).closed, floor: op.zBottom };
    default:
      return null;
  }
}

/**
 * The metal left inside the region `op` clears, in `material` (block stock: round stock gives
 * null), or null when there is none. Cells whose centre lies within half a cell of the region's
 * outline are not counted: the grid puts them on either side of the wall.
 */
function restLeft(material: unknown, job: Job, op: Operation): RestLeft | null {
  if (!(material instanceof MillMaterial) || material.own) return null;
  const t = target(job, op);
  if (!t || !t.loops.length) return null;
  const { h, nx, ny, cell: c } = material;
  const inner = offsetRegion(t.loops, -c / 2);
  if (!inner.length) return null;
  const cells: number[] = [];
  let height = 0;
  let [i0, i1, j0, j1] = [nx, -1, ny, -1];
  for (let j = 0; j < ny; j++)
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      const above = h[k]! - t.floor;
      if (above <= REST_MARGIN || !inRegion([(i + 0.5) * c, (j + 0.5) * c] as Pt, inner)) continue;
      cells.push(k);
      height = Math.max(height, above);
      [i0, i1, j0, j1] = [Math.min(i0, i), Math.max(i1, i), Math.min(j0, j), Math.max(j1, j)];
    }
  if (!cells.length) return null;
  const r = (v: number) => Math.round(v * 1e3) / 1e3;
  return { cells, nx, cell: c, floor: t.floor, area: r(cells.length * c * c), height: r(height), box: { x0: r(i0 * c), y0: r(j0 * c), x1: r((i1 + 1) * c), y1: r((j1 + 1) * c) } };
}

/**
 * What is left in the region of operation `opId` once it has run: the material model run to the
 * end of the operation's last move. Null when the operation does not clear a region, has no moves
 * (it failed) or nothing is left.
 */
export function leftAfter(job: Job, analysis: Analysis, opId: string): RestLeft | null {
  const op = withIds(job.operations).find((o) => o.id === opId);
  const segs = analysis.program.segments;
  const last = segs.findLastIndex((s) => s.opId === opId);
  if (!op || last < 0 || !CLEARS.includes(op.type)) return null;
  const upTo = segs.slice(0, last + 1).reduce((n, s) => n + s.moves.length, 0);
  const total = segs.reduce((n, s) => n + s.moves.length, 0);
  try {
    // the last operation: the analysis has its material already
    const material = upTo === total ? analysis.material : simulate(job, analysis.program, upTo, { part: analysis.part }).material;
    return restLeft(material, job, op);
  } catch {
    return null; // a drawing or holes that do not resolve: the operation reports that itself
  }
}
