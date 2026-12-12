/**
 * Checks that work out their own fix (N5a, mill): for a check error on an operation, search the
 * bounded edits of that operation's own parameters, with the whole analysis as the oracle, and
 * offer the smallest one after which the job has no error at all, with a margin when there is
 * room (N5b; a circular pocket gets smaller; N5c: a slot gets shorter). Only ever an edit of the job's
 * operation: never of a check, a limit, the machine, a clamp, the stock or the tool. Computed
 * after the checks, on demand; it changes nothing that blocks.
 */
import { work, type Analysis } from './check.ts';
import type { Diagnostic } from './diagnostic.ts';
import { withIds } from './generate.ts';
import { walk } from './program.ts';
import { Operation, toolOf, type Job } from './schema.ts';
import { samplePath } from './sim.ts';

type Field = 'x' | 'y' | 'w' | 'h' | 'diameter' | 'x0' | 'y0' | 'x1' | 'y1';
export interface Suggestion {
  opId: string;
  /** The parameter the suggestion is about, and its value now and after. */
  field: Field;
  from: number;
  to: number;
  /** Everything the edit sets on the operation (moving a start in also takes the width in, so the far side stays; a slot's end moves in X and Y). */
  set: Partial<Record<Field, number>>;
  text: string;
}

/** Steps of the search: a side comes in by whole steps, at most half the rectangle. */
const STEP = 0.1;
const MAX_ANALYSES = 20;
const MAX_MS = 1500;
/** Steps taken in past the smallest clean edit (0.5 mm): right at the clamp or the travel's end is no margin for a real setup (a clamp set down a little off, a stock edge not quite where it was touched off). */
const MARGIN = 5;
type Rect = Record<Field, number>;
/** One side of a rectangle (or a circle's size, a slot's end) brought in by d mm: what it sets, how far it may come in, and what it says. */
interface Side {
  /** The field the text is about (a slot's end: the coordinate that moves most). */
  field: (r: Rect) => Field;
  /** How far in it may come: at most half the size (a circle: and never smaller than the tool, which generation refuses). */
  most: (r: Rect, tool: number) => number;
  set: (r: Rect, d: number) => Suggestion['set'];
  /** Steps of the margin: the wall moves by the margin (a diameter takes twice as many, its wall moves half a step). */
  margin: number;
  where: (before: Rect, after: Rect) => string;
}
const side = (field: 'w' | 'h' | 'x' | 'y'): Side => {
  const [axis, start, size] = field === 'w' || field === 'x' ? (['X', 'x', 'w'] as const) : (['Y', 'y', 'h'] as const);
  const ends = field === size;
  const at = (r: Rect) => (ends ? r[start] + r[size] : r[start]);
  return {
    field: () => field,
    most: (r) => r[size] / 2,
    margin: MARGIN,
    set: (r, d) => (ends ? { [size]: r[size] - d } : { [start]: r[start] + d, [size]: r[size] - d }),
    where: (b, a) => `${ends ? 'Ends' : 'Starts'} at ${axis}${mm(at(a))} instead of ${axis}${mm(at(b))}`,
  };
};
const SIDES: Side[] = (['w', 'h', 'x', 'y'] as const).map(side);
const SIZE: Side[] = [
  {
    field: () => 'diameter',
    most: (r, tool) => Math.min(r.diameter / 2, r.diameter - tool),
    set: (r, d) => ({ diameter: r.diameter - d }),
    margin: 2 * MARGIN,
    where: (b, a) => `Ø${mm(a.diameter)} instead of Ø${mm(b.diameter)}`,
  },
];
/** A slot's end brought along it towards the other end: never shorter than the tool, at most half its length. */
const end = (which: '0' | '1'): Side => {
  const [x, y, ox, oy] = (which === '0' ? ['x0', 'y0', 'x1', 'y1'] : ['x1', 'y1', 'x0', 'y0']) as Field[];
  const len = (r: Rect) => Math.hypot(r[ox!] - r[x!], r[oy!] - r[y!]);
  const at = (r: Rect) => `X${mm(r[x!])} Y${mm(r[y!])}`;
  return {
    field: (r) => (Math.abs(r[ox!] - r[x!]) >= Math.abs(r[oy!] - r[y!]) ? x! : y!),
    most: (r, tool) => Math.min(len(r) / 2, len(r) - tool),
    margin: MARGIN,
    set: (r, d) => ({ [x!]: r[x!] + ((r[ox!] - r[x!]) * d) / len(r), [y!]: r[y!] + ((r[oy!] - r[y!]) * d) / len(r) }),
    where: (b, a) => `${which === '0' ? 'Starts' : 'Ends'} at ${at(a)} instead of ${at(b)}`,
  };
};
const ENDS: Side[] = [end('1'), end('0')];

/**
 * Which errors are searched, and on which operations: the clamps and the travel, on the mill's
 * rectangles, where taking a side in is a plain edit of the op's own x, y, w, h, and on the
 * circular pocket, made smaller about its centre (moving the centre is not searched), and on the
 * slot, made shorter from either end (moving or turning it is not; a face has no sides of its own).
 */
const CANDIDATES: Record<string, Partial<Record<Operation['type'], Side[]>>> = {
  OBSTACLE: { mill_pocket_rect: SIDES, mill_contour_rect: SIDES, mill_pocket_circle: SIZE, mill_slot: ENDS },
  OUT_OF_RANGE: { mill_pocket_rect: SIDES, mill_contour_rect: SIDES, mill_pocket_circle: SIZE, mill_slot: ENDS },
};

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
  const tool = toolOf(job, (op as { tool?: number }).tool)?.diameter ?? 0;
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
  const most = (side: Side) => Math.floor(tidy(side.most(rect, tool) / STEP));
  for (const side of sides) {
    // more than the best so far is no better; no clean edit at the far end, none in between (the clamp or the travel only gets further away)
    let hi = Math.min(most(side), best ? best.n - 1 : Infinity);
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

  // the margin, if the job is still clean there and it stays within the bound; else (or out of time) the edit right at it, and say so
  const m = best.n + best.side.margin;
  const wide = m <= most(best.side) && clean(best.side, m);
  if (wide) best = { ...best, n: m, a: wide };
  const { side, n, a } = best;
  const set = Object.fromEntries(Object.entries(side.set(rect, n * STEP)).map(([k, v]) => [k, tidy(v)])) as Suggestion['set'];
  const field = side.field(rect);
  const why = (d.code === 'OBSTACLE' ? clearance(job, a, op.id!) : "stays inside the machine's travel") + (wide ? '' : ' with no margin to spare');
  return { opId: op.id!, field, from: rect[field], to: set[field]!, set, text: `${side.where(rect, { ...rect, ...set })}: ${why}.` };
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
