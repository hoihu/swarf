/**
 * Property tests for the mill generator: random valid jobs, on a block and on round stock in a
 * rotary, with 1–3 tools and 1–4 of the mill operations that have their own tests (drill,
 * rectangular and circular pocket, slot, face / flat; on round stock at an angle or around).
 * Whatever the job, the pipeline answers with diagnostics, not exceptions; a job with no error
 * rapids only through air, stays in the travel, emits text that reads back as its moves and that
 * the gate lets through; arc fitting moves no point by more than the machine's 5 µm tolerance.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { EXAMPLES, Job, MillMaterial, RotaryMaterial, analyze, emit, errorsOf, millWithRotary, runnable, samplePath, walk, type Move, type OperationInput } from '../src/index.ts';
import type { Tool, Vec3 } from '../src/schema.ts';
import { carried } from '../src/carry.ts';
import { parseGcode } from './support/parse.ts';

/** S6_SEED / S6_RUNS: a longer search for a counterexample (as it is, the file takes about 15 s). */
const RUNS = { seed: Number(process.env.S6_SEED ?? 20261207), numRuns: Number(process.env.S6_RUNS ?? 25) };
/** Half the emitter's last digit (0.001 mm), and a hair for a half that rounds either way. */
const HALF = 5e-4 + 1e-9;

// ---------- arbitraries ----------

const endmill = fc.record({ d: fc.constantFrom(2, 3, 4, 6, 8, 10, 12), flutes: fc.integer({ min: 2, max: 4 }) })
  .map(({ d, flutes }): Omit<Tool, 'id'> => ({ name: `Endmill Ø${d}`, type: 'endmill', diameter: d, flutes, fluteLength: d * 2.5, centerCutting: true }));
const drill = fc.integer({ min: 4, max: 20 })
  .map((h): Omit<Tool, 'id'> => ({ name: `Drill Ø${h / 2}`, type: 'drill', diameter: h / 2, fluteLength: 40 }));
const tools = fc.array(fc.oneof(endmill, drill), { minLength: 1, maxLength: 3 }).map((ts) => ts.map((t, i) => ({ ...t, id: i + 1 }) as Tool));

/** A number in [lo, hi] at 0.1 mm (lo when the range is empty). */
const mm = (lo: number, hi: number) => fc.integer({ min: Math.round(lo * 10), max: Math.max(Math.round(lo * 10), Math.round(hi * 10)) }).map((n) => n / 10);
const angle = fc.oneof(
  fc.constant({}),
  fc.integer({ min: -180, max: 360 }).map((a) => ({ a })),
  fc.record({ count: fc.integer({ min: 1, max: 6 }), start: fc.constantFrom(0, 22.5, 45) }).map((around) => ({ around })),
);

/** The part of the stock the operations go in: X and Y ranges, the top and how deep they may go. */
interface Room { x: [number, number]; y: [number, number]; top: number; deepest: number; round: boolean }

function operation(tools: Tool[], r: Room): fc.Arbitrary<OperationInput> {
  const ends = tools.filter((t) => t.type === 'endmill');
  const anyTool = fc.constantFrom(...tools);
  const at = r.round ? angle : fc.constant({});
  // (now and then deeper than the flutes: the checks refuse it)
  const depth = (t: Tool) => mm(r.top - Math.min(r.deepest, (t.fluteLength ?? 10) + 1), r.top - 0.3);
  const xIn = (m: number) => mm(r.x[0] + m, r.x[1] - m);
  const yIn = (m: number) => mm(r.y[0] + m, r.y[1] - m);
  const drillOp = anyTool.chain((t) =>
    fc.record({ type: fc.constant('mill_drill' as const), tool: fc.constant(t.id), at, points: fc.array(fc.record({ x: xIn(t.diameter! / 2 + 1), y: r.round ? fc.constant(0) : yIn(t.diameter! / 2 + 1) }), { minLength: 1, maxLength: 3 }), zBottom: mm(r.top - r.deepest - 1, r.top - 0.5), peck: fc.option(mm(1, 5), { nil: undefined }) }),
  );
  if (!ends.length) return drillOp.map(({ at, ...o }) => ({ ...o, ...at }));
  const end = fc.constantFrom(...ends);
  const pocketRect = end.chain((t) => {
    const d = t.diameter!;
    return fc.record({ w: mm(d + 1, r.x[1] - r.x[0] - 2), h: mm(d + 1, r.y[1] - r.y[0] - 2) }).chain(({ w, h }) =>
      fc.record({ type: fc.constant('mill_pocket_rect' as const), tool: fc.constant(t.id), at, w: fc.constant(w), h: fc.constant(h), x: mm(r.x[0] + 1, r.x[1] - 1 - w), y: mm(r.y[0] + 1, r.y[1] - 1 - h), zBottom: depth(t), finish: fc.constantFrom(0, 0.2), entry: fc.constantFrom('ramp', 'plunge') as fc.Arbitrary<'ramp'> }),
    );
  });
  const pocketCircle = end.chain((t) =>
    mm(t.diameter! + 0.5, Math.min(r.x[1] - r.x[0], r.y[1] - r.y[0]) - 2).chain((diameter) =>
      fc.record({ type: fc.constant('mill_pocket_circle' as const), tool: fc.constant(t.id), at, diameter: fc.constant(diameter), cx: xIn(diameter / 2 + 1), cy: yIn(diameter / 2 + 1), zBottom: depth(t), entry: fc.constantFrom('helix', 'plunge') as fc.Arbitrary<'helix'> }),
    ),
  );
  const slot = end.chain((t) => {
    const m = t.diameter! / 2 + 1;
    return fc.record({ type: fc.constant('mill_slot' as const), tool: fc.constant(t.id), at, x0: xIn(m), x1: xIn(m), y0: yIn(m), y1: yIn(m), zBottom: depth(t) });
  });
  const face = end.chain((t) =>
    r.round
      ? mm(r.x[0] + 1, r.x[1] - t.diameter! - 2).chain((x0) => fc.record({ type: fc.constant('mill_face' as const), tool: fc.constant(t.id), at, x0: fc.constant(x0), x1: mm(x0 + t.diameter! + 1, r.x[1] - 1), z: mm(r.top * 0.6, r.top - 0.2) }))
      : fc.record({ type: fc.constant('mill_face' as const), tool: fc.constant(t.id), at, z: mm(r.top - 1, 0) }),
  );
  return fc.oneof({ arbitrary: drillOp, weight: 1 }, { arbitrary: pocketRect, weight: 2 }, { arbitrary: pocketCircle, weight: 2 }, { arbitrary: slot, weight: 2 }, { arbitrary: face, weight: 2 }).map(({ at, ...o }) => ({ ...o, ...at }) as OperationInput);
}

const block = fc.record({ x: mm(30, 120), y: mm(20, 80), z: mm(6, 30), top: fc.constantFrom(0, 0.5) });
const round = fc.record({ diameter: mm(10, 40), length: mm(25, 90), chuck: mm(40, 80) });

/** A valid mill job: a block on the plain mill, or round stock on the mill with a rotary. */
const millJob: fc.Arbitrary<Job> = fc.tuple(tools, fc.oneof(block.map((b) => ({ b })), round.map((rd) => ({ rd })))).chain(([ts, s]) => {
  const base = EXAMPLES.mill();
  if ('b' in s) {
    const { b } = s;
    const room: Room = { x: [0, b.x], y: [0, b.y], top: 0, deepest: b.z - b.top, round: false };
    return fc.array(operation(ts, room), { minLength: 1, maxLength: 4 }).map((ops) => Job.parse({ ...base, tools: ts, stock: { kind: 'block', ...b }, operations: ops }));
  }
  const { rd } = s;
  const R = rd.diameter / 2;
  // (X0 at the jaw face: an operation close to it runs into the jaws, and is refused)
  const room: Room = { x: [-4, rd.length], y: [-R * 0.7, R * 0.7], top: R, deepest: R, round: true };
  return fc.array(operation(ts, room), { minLength: 1, maxLength: 4 }).map((ops) =>
    Job.parse({ ...base, machine: millWithRotary(rd.chuck, 30), tools: ts, stock: { kind: 'round', diameter: rd.diameter, length: rd.length }, operations: ops }),
  );
});

// ---------- helpers ----------

const ok = (job: Job) => errorsOf(analyze(job).diagnostics).length === 0;
const near = (p: Vec3, q: Vec3, tol: number) => Math.abs(p.x - q.x) <= tol && Math.abs(p.y - q.y) <= tol && Math.abs(p.z - q.z) <= tol;

/** How far p is from the move that starts at `from` (a line, or an XY arc / helix). */
function distance(p: Vec3, from: Vec3, m: Move): number {
  if (m.type !== 'arc') {
    const d = { x: m.to.x - from.x, y: m.to.y - from.y, z: m.to.z - from.z };
    const len2 = d.x ** 2 + d.y ** 2 + d.z ** 2;
    const t = len2 ? Math.max(0, Math.min(1, ((p.x - from.x) * d.x + (p.y - from.y) * d.y + (p.z - from.z) * d.z) / len2)) : 0;
    return Math.hypot(p.x - from.x - t * d.x, p.y - from.y - t * d.y, p.z - from.z - t * d.z);
  }
  const c = m.center;
  const ang = (q: Vec3) => Math.atan2(q.y - c.y, q.x - c.x);
  const sweepTo = (q: Vec3) => { const s = (m.cw ? ang(from) - ang(q) : ang(q) - ang(from)); return s < 0 ? s + 2 * Math.PI : s; };
  const total = sweepTo(m.to) || 2 * Math.PI;
  const s = sweepTo(p);
  if (s > total) return Math.min(Math.hypot(p.x - from.x, p.y - from.y, p.z - from.z), Math.hypot(p.x - m.to.x, p.y - m.to.y, p.z - m.to.z));
  const r = Math.hypot(from.x - c.x, from.y - c.y);
  return Math.hypot(Math.hypot(p.x - c.x, p.y - c.y) - r, p.z - (from.z + ((m.to.z - from.z) * s) / total));
}

// ---------- properties ----------

describe('random mill and rotary jobs', { timeout: 1000 * RUNS.numRuns + 10_000 }, () => {
  it('never throw: a job that cannot be made comes back with errors', () => {
    fc.assert(
      fc.property(millJob, (job) => {
        const a = analyze(job);
        const r = runnable(job, a);
        // (refused: with the errors that refuse it)
        expect(r.ok || r.errors.length > 0).toBe(true);
      }),
      RUNS,
    );
  });

  it('with no error: no rapid goes into material, no move leaves the travel', () => {
    fc.assert(
      fc.property(millJob.filter(ok), (job) => {
        const { program } = analyze(job);
        const st = job.stock;
        // the material model the checks use, replayed on its own at a quarter of the checks' step
        const m = st.kind === 'round' ? new RotaryMaterial(st) : st.kind === 'block' ? new MillMaterial(st, undefined, carried(job)) : null;
        if (!m) throw new Error('mill stock');
        const env = job.machine.envelope;
        for (const { seg, from, a, move } of walk(program)) {
          const tool = job.tools.find((t) => t.id === program.segments[seg]!.tool)!;
          const pts = samplePath(from, move, m.cell * 0.25);
          for (const p of pts) {
            expect(p.x >= env.min.x - 1e-6 && p.x <= env.max.x + 1e-6 && p.y >= env.min.y - 1e-6 && p.y <= env.max.y + 1e-6, `X${p.x} Y${p.y}`).toBe(true);
            expect(p.z >= env.min.z - 1e-6 && p.z <= env.max.z + 1e-6, `Z${p.z}`).toBe(true);
          }
          if (move.type === 'rapid') for (const p of pts) expect(m.hit(p, tool, a), `rapid through material at ${JSON.stringify(p)}`).toBeNull();
          else m.cutPath(pts, tool, a);
        }
      }),
      RUNS,
    );
  });

  it('emit → parse gives the same moves back, to the emitted 0.001 mm', () => {
    fc.assert(
      fc.property(millJob, (job) => {
        const a = analyze(job);
        const { program, home } = { program: a.aligned.program, home: a.aligned.program.home };
        const { text, lineOfMove } = emit(job, a.program, { aligned: a.aligned });
        const parsed = parseGcode(text, 'mill');
        expect(parsed.warnings).toEqual([]);
        const byLine = new Map(parsed.moves.map((p) => [p.line, p.move]));
        const moves = [...walk(program)];
        // the tool-change positioning (to home, above it first) is the only motion not of the program
        const own = new Set(lineOfMove);
        for (const p of parsed.moves) if (!own.has(p.line)) expect(p.move.type === 'rapid' && (near(p.move.to, home, HALF) || Math.abs(p.move.to.z - home.z) <= HALF)).toBe(true);
        let k = 0; // the last parsed move at or before the line
        moves.forEach(({ move }, i) => {
          const line = lineOfMove[i]!;
          while (k + 1 < parsed.moves.length && parsed.moves[k + 1]!.line <= line) k++;
          const got = byLine.get(line);
          if (got) {
            expect(got.type).toBe(move.type);
            if (got.type === 'arc' && move.type === 'arc') {
              // (I J are the centre less the start, rounded; the start is read back rounded too)
              expect(near(got.center, move.center, 2 * HALF)).toBe(true);
              expect(got.cw).toBe(move.cw);
            }
          }
          // a move with nothing to say (an A turn, a move to where it is) leaves the tool where it was
          expect(near(parsed.moves[k]!.move.to, move.to, HALF), `move ${i} at line ${line + 1}`).toBe(true);
        });
      }),
      RUNS,
    );
  });

  it('arc fitting moves no point by more than the machine arc tolerance (5 µm)', () => {
    fc.assert(
      fc.property(millJob, (job) => {
        const fitted = analyze(job).program;
        const raw = analyze({ ...job, machine: { ...job.machine, arcTolerance: 0 } }).program;
        expect(fitted.segments.length).toBe(raw.segments.length);
        fitted.segments.forEach((s, n) => {
          const pts = raw.segments[n]!.moves;
          let from = n ? fitted.segments[n - 1]!.moves.at(-1)?.to ?? fitted.home : fitted.home;
          let j = 0;
          // every point of the unfitted path is an end of a fitted move, or within 5 µm inside it
          for (const p of pts) {
            const m = s.moves[j]!;
            expect(m, `segment ${n}: more points than fitted moves`).toBeDefined();
            if (near(p.to, m.to, 1e-9)) {
              from = m.to;
              j++;
            } else expect(distance(p.to, from, m), `segment ${n}, point ${JSON.stringify(p.to)}`).toBeLessThanOrEqual(0.005 + 1e-9);
          }
          expect(j).toBe(s.moves.length);
        });
      }),
      RUNS,
    );
  });

  it('with no error: the gate lets the emitted text through (checks and lint)', () => {
    fc.assert(
      fc.property(millJob.filter(ok), (job) => {
        const r = runnable(job, analyze(job));
        expect(r.ok ? [] : r.errors).toEqual([]);
      }),
      RUNS,
    );
  });
});
