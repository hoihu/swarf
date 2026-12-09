/**
 * What is still left inside a pocket after the operation that clears it: the corners a round
 * cutter cannot reach, read off the height map (rest machining, G10). A pure read of the material
 * model; when unsure the readout says less is left, never more: metal less than REST_MARGIN above
 * the floor, and cells on the pocket's outline (as the grid places them), count as clean.
 * restMoves cuts it: a pocket with `rest` keeps only the moves that take some of it off.
 */
import { simulate, type Analysis } from './check.ts';
import { withIds } from './generate.ts';
import { circle, inRegion, offsetRegion, type Loop, type Pt } from './geom2d.ts';
import { holesOf, shapeLoops } from './ops/mill.ts';
import type { Job, Operation } from './schema.ts';
import { moveLength, v, type Move } from './program.ts';
import type { Vec3 } from './schema.ts';
import { MillMaterial, samplePath } from './sim.ts';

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
 * null), or null when there is none. Cells whose centre lies within `edge` (half a cell) of the
 * region's outline are not counted: the grid puts them on either side of the wall.
 */
function restLeft(material: unknown, job: Job, op: Operation, edge?: number): RestLeft | null {
  if (!(material instanceof MillMaterial) || material.own) return null;
  const t = target(job, op);
  if (!t || !t.loops.length) return null;
  const { h, nx, ny, cell: c } = material;
  const e = edge ?? c / 2;
  const inner = e > 0 ? offsetRegion(t.loops, -e) : t.loops;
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

/**
 * A pocket's moves (as generated, from `from`) cut only where `material`, the block as the
 * operations before left it, still has metal: rest machining. A move is kept when, sampled as the
 * material model samples it, the tool sweeps a cell of the pocket (up to its outline, islands not)
 * that stands above the move and more than REST_MARGIN above the floor (the distance test is the
 * material model's, so a cell the same tool could not reach before is not reached now). Between the kept stretches
 * the tool goes straight up to the safe plane, over, down to 1 mm above the top and in at the
 * plunge feed: the point it comes down on is where a move that cut nothing ended, so at most
 * REST_MARGIN of metal is under it. A stretch shorter than that detour is cut as generated.
 * [] when nothing is left this tool reaches; null on anything but a block (round stock).
 */
export function restMoves(moves: Move[], from: Vec3, material: unknown, job: Job, op: Operation, o: { r: number; safeZ: number; zTop: number; plunge: number }): Move[] | null {
  if (!(material instanceof MillMaterial) || material.own) return null;
  const left = restLeft(material, job, op, 0.01); // (a cell centred on the outline is the wall)
  if (!left) return [];
  const { h, nx, ny, cell: c } = material;
  const lh = new Float32Array(nx * ny).fill(-Infinity);
  for (const k of left.cells) lh[k] = h[k]!;
  const step = Math.max(0.1, c * 0.5); // (as simulate samples a move)
  const r2 = o.r * o.r;
  /** Does the tool at p take off metal that is still left? */
  const hits = (p: Vec3) => {
    const [i0, i1] = [Math.max(0, Math.floor((p.x - o.r) / c)), Math.min(nx - 1, Math.floor((p.x + o.r) / c))];
    const [j0, j1] = [Math.max(0, Math.floor((p.y - o.r) / c)), Math.min(ny - 1, Math.floor((p.y + o.r) / c))];
    for (let j = j0; j <= j1; j++)
      for (let i = i0; i <= i1; i++) {
        const [dx, dy] = [(i + 0.5) * c - p.x, (j + 0.5) * c - p.y];
        if (lh[j * nx + i]! > p.z + 0.01 && dx * dx + dy * dy <= r2) return true;
      }
    return false;
  };
  // straight feeds judged a piece (the tool's radius long) at a time, from the points the material
  // model samples the whole move at; kept pieces of one move join up again
  const pieces: Move[] = [];
  const of: number[] = [];
  const need: boolean[] = [];
  moves.forEach((m, i) => {
    const s = i ? moves[i - 1]!.to : from;
    const hit = m.type === 'rapid' ? [] : samplePath(s, m, step).map(hits);
    const n = m.type === 'feed' ? Math.max(1, Math.ceil(moveLength(s, m) / Math.max(o.r, 0.5))) : 1;
    for (let k = 1; k <= n; k++) {
      pieces.push(k === n ? m : { ...m, to: v(s.x + ((m.to.x - s.x) * k) / n, s.y + ((m.to.y - s.y) * k) / n, s.z + ((m.to.z - s.z) * k) / n) });
      of.push(i);
      // the samples in this piece: (k - 1) / n < t <= k / n
      need.push(hit.some((h, q) => h && (q + 1) * n > (k - 1) * hit.length && (q + 1) * n <= k * hit.length));
    }
  });
  const starts = pieces.map((_, i) => (i ? pieces[i - 1]!.to : from));
  if (!need.includes(true)) return [];
  const out: Move[] = [];
  let at = from;
  let last = -1; // the move the last piece kept came from
  const keep = (k: number) => {
    if (last === of[k] && out.at(-1)!.to === starts[k]) out[out.length - 1] = { ...out.at(-1)!, to: pieces[k]!.to };
    else out.push(pieces[k]!);
    at = pieces[k]!.to;
    last = of[k]!;
  };
  const go = (m: Move) => {
    last = -1;
    if (Math.hypot(m.to.x - at.x, m.to.y - at.y, m.to.z - at.z) > 1e-9) out.push(m);
    at = m.to;
  };
  const link = (p: Vec3) => {
    const up = Math.max(at.z, o.safeZ);
    go({ type: 'rapid', to: v(at.x, at.y, up) });
    go({ type: 'rapid', to: v(p.x, p.y, up) });
    go({ type: 'rapid', to: v(p.x, p.y, Math.max(p.z, Math.min(up, o.zTop + 1))) });
    go({ type: 'feed', to: p, f: o.plunge });
  };
  for (let i = 0; i < pieces.length; ) {
    let j = i;
    while (j < pieces.length && !need[j]) j++;
    if (j === i) keep(i++);
    else if (j === pieces.length) {
      link(pieces.at(-1)!.to); // where the pocket ends, above the safe plane
      break;
    } else {
      let len = 0;
      for (let k = i; k < j; k++) if (pieces[k]!.type !== 'rapid') len += moveLength(starts[k]!, pieces[k]!);
      if (len <= 2 * o.r + 3 * (o.zTop + 1 - starts[j]!.z)) for (let k = i; k < j; k++) keep(k);
      else link(starts[j]!);
      i = j;
    }
  }
  return out;
}
