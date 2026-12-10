/**
 * Checks that work out their own fix (N5a, mill): for a check error on an operation, search the
 * bounded edits of that operation's own parameters, with the whole analysis as the oracle, and
 * offer the smallest one after which the job has no error at all. Only ever an edit of the job's
 * operation: never of a check, a limit, the machine, a clamp, the stock or the tool. Computed
 * after the checks, on demand; it changes nothing that blocks.
 */
import { work, type Analysis } from './check.ts';
import type { Diagnostic } from './diagnostic.ts';
import { withIds } from './generate.ts';
import { walk } from './program.ts';
import { Operation, toolOf, type Job } from './schema.ts';
import { samplePath } from './sim.ts';

export interface Suggestion {
  opId: string;
  /** The parameter the suggestion is about, and its value now and after. */
  field: 'x' | 'y' | 'w' | 'h';
  from: number;
  to: number;
  /** Everything the edit sets on the operation (moving a start in also takes the width in, so the far side stays). */
  set: Partial<Record<'x' | 'y' | 'w' | 'h', number>>;
  text: string;
}

type Rect = { x: number; y: number; w: number; h: number };
/** One side of a rectangle brought in by d mm: what it sets, and the side's coordinate before and after. */
interface Side {
  field: Suggestion['field'];
  axis: 'X' | 'Y';
  ends: boolean;
  size: (r: Rect) => number;
  set: (r: Rect, d: number) => Suggestion['set'];
  at: (r: Rect) => number;
}
const SIDES: Side[] = [
  { field: 'w', axis: 'X', ends: true, size: (r) => r.w, set: (r, d) => ({ w: r.w - d }), at: (r) => r.x + r.w },
  { field: 'h', axis: 'Y', ends: true, size: (r) => r.h, set: (r, d) => ({ h: r.h - d }), at: (r) => r.y + r.h },
  { field: 'x', axis: 'X', ends: false, size: (r) => r.w, set: (r, d) => ({ x: r.x + d, w: r.w - d }), at: (r) => r.x },
  { field: 'y', axis: 'Y', ends: false, size: (r) => r.h, set: (r, d) => ({ y: r.y + d, h: r.h - d }), at: (r) => r.y },
];

/**
 * Which errors are searched, and on which operations: the clamps and the travel, on the mill's
 * rectangles, where taking a side in is a plain edit of the op's own x, y, w, h.
 */
const CANDIDATES: Record<string, Partial<Record<Operation['type'], Side[]>>> = {
  OBSTACLE: { mill_pocket_rect: SIDES, mill_contour_rect: SIDES },
  OUT_OF_RANGE: { mill_pocket_rect: SIDES, mill_contour_rect: SIDES },
};

/** Steps of the search: a side comes in by whole steps, at most half the rectangle. */
const STEP = 0.1;
const MAX_ANALYSES = 20;
const MAX_MS = 1500;
/** Clean up float noise in an edited value (x + n × 0.1). */
const tidy = (v: number) => Math.round(v * 1e6) / 1e6;
const mm = (v: number) => `${tidy(Math.round(v * 100) / 100)}`;

/** The smallest edit of the failing operation that leaves the job without any error, or null (none found, not allowed, or out of time). */
export function suggest(given: Job, d: Diagnostic, o: { maxAnalyses?: number; maxMs?: number } = {}): Suggestion | null {
  // (the ids the checks gave the operations)
  const job = { ...given, operations: withIds(given.operations) };
  const op = d.severity === 'error' && job.machine.kind === 'mill' && d.opId ? job.operations.find((x) => x.id === d.opId) : undefined;
  const sides = op && CANDIDATES[d.code]?.[op.type];
  // another setup's part could change with this one: not searched
  if (!op || !sides || job.setups?.others.length) return null;
  const rect = op as unknown as Rect;
  const deadline = performance.now() + (o.maxMs ?? MAX_MS);
  let budget = o.maxAnalyses ?? MAX_ANALYSES;
  let out = false;
  /** The analysis of the job with the side `n` steps in, if it has no error; null if it has, or the edit is not a valid op. */
  const clean = (side: Side, n: number): Analysis | null => {
    if (budget-- <= 0 || performance.now() > deadline) out = true;
    if (out) return null;
    const set = Object.fromEntries(Object.entries(side.set(rect, n * STEP)).map(([k, v]) => [k, tidy(v)]));
    const edited = Operation.safeParse({ ...op, ...set });
    if (!edited.success) return null;
    const a = work({ ...job, operations: job.operations.map((x) => (x === op ? { ...edited.data, id: op.id } : x)) }, 1);
    return a.diagnostics.some((x) => x.severity === 'error') ? null : a;
  };

  let best: { side: Side; n: number; a: Analysis } | null = null;
  for (const side of SIDES.filter((s) => sides.includes(s))) {
    // more than the best so far is no better; no clean edit at the far end, none in between (the clamp or the travel only gets further away)
    let hi = Math.min(Math.floor(side.size(rect) / 2 / STEP), best ? best.n - 1 : Infinity);
    if (hi < 1) continue;
    let a = clean(side, hi);
    if (!a) continue;
    let lo = 0;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      const m = clean(side, mid);
      if (m) [hi, a] = [mid, m];
      else lo = mid;
    }
    best = { side, n: hi, a };
  }
  if (out || !best) return null;

  const { side, n, a } = best;
  const set = Object.fromEntries(Object.entries(side.set(rect, n * STEP)).map(([k, v]) => [k, tidy(v)])) as Suggestion['set'];
  const after = side.at({ ...rect, ...set });
  const where = `${side.ends ? 'Ends' : 'Starts'} at ${side.axis}${mm(after)} instead of ${side.axis}${mm(side.at(rect))}`;
  const why = d.code === 'OBSTACLE' ? clearance(job, a, op.id!) : "stays inside the machine's travel";
  return { opId: op.id!, field: side.field, from: rect[side.field], to: set[side.field]!, set, text: `${where}: ${why}.` };
}

/** How far the edited operation's cutter stays from the nearest clamp below its top. */
function clearance(job: Job, a: Analysis, opId: string): string {
  let near = { gap: Infinity, name: '' };
  for (const { seg, from, move } of walk(a.program)) {
    const s = a.program.segments[seg]!;
    if (s.opId !== opId) continue;
    const r = (toolOf(job, s.tool)?.diameter ?? 0) / 2;
    for (const q of samplePath(from, move, STEP))
      for (const o of job.obstacles) {
        if (q.z >= o.top) continue;
        const gap = Math.hypot(Math.max(o.x0 - q.x, 0, q.x - o.x1), Math.max(o.y0 - q.y, 0, q.y - o.y1)) - r;
        if (gap < near.gap) near = { gap, name: o.name };
      }
  }
  if (!near.name) return "clears the clamps";
  return `clears ${near.name} by ${Math.max(0, near.gap).toFixed(2)} mm`;
}
