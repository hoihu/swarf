/**
 * The rest of the 2.5D operations on round stock (indexed work): mill_engrave, mill_chamfer,
 * mill_thread, mill_contour (on and inside) and mill_pocket with `a` or `around`. Golden "knob
 * with 8 flutes"; each op's moves on the bar equal its moves on a block with the same numbers,
 * shifted by the frame (Y0 on the axis, the top at the bar's radius); refused: a contour outside
 * through the bar (nothing holds the piece cut out) and following a probed top; a cut into the
 * jaws is ROTARY_CHUCK.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Job, Operation, analyze, emit, lintGcode, openJobFile, runnable, type Move } from '../src/index.ts';
import { walk } from '../src/program.ts';
import { cutting } from '../src/feeds.ts';
import { generateMill } from '../src/ops/mill.ts';
import { rotaryOf } from '../src/ops/context.ts';

type Op = Job['operations'][number];
const knob = () => openJobFile(readFileSync(new URL('parts/mill/knob-flutes.json', import.meta.url), 'utf8'));
const errors = (d: { severity: string; code: string }[]) => d.filter((x) => x.severity === 'error').map((x) => x.code);
const messages = (d: { severity: string; message: string }[]) => d.filter((x) => x.severity === 'error').map((x) => x.message).join('\n');
const anglesIn = (text: string) => [...text.matchAll(/^G0 A(-?[\d.]+)$/gm)].map((m) => Number(m[1]));
const op = (o: object): Op => Operation.parse(o);

describe('golden knob-flutes: Ø30 knob with 8 flutes and an engraved mark', () => {
  const job = knob();
  const a = analyze(job);
  const { text } = emit(job, a.program);

  it('passes the checks, lints clean and the gate passes it', () => {
    // warnings: only cuts within a collet nut of the jaws, no holder given (ROTARY_NEAR_CHUCK)
    expect(a.diagnostics.filter((d) => d.severity !== 'note').map((d) => [d.code, d.opId])).toEqual([['ROTARY_NEAR_CHUCK', 'op1'], ['ROTARY_NEAR_CHUCK', 'op2']]);
    expect(lintGcode(text, 'mill', { rotary: { letter: 'A', travel: 'continuous', clear: rotaryOf(job)!.clear } })).toEqual([]);
    const r = runnable(job, a);
    expect(r.ok && r.text).toBe(text);
  });

  it('writes the pinned G-code', async () => {
    await expect(text).toMatchFileSnapshot('parts/mill/knob-flutes.nc');
  });

  it('cuts a flute at each eighth from 22.5°, then engraves at 0°', () => {
    expect(a.program.segments.map((s) => s.label)).toEqual([
      'Slot tool wide, X12 Y0 to X40 Y0, to Z13, at 22.5°, 67.5°, 112.5°, 157.5°, 202.5°, 247.5°, 292.5°, 337.5°',
      'Engrave "MAX", at 0°',
    ]);
    // (A said again after the tool change from 5° short, then back to 0 from 5° past: both take up the backlash)
    expect(anglesIn(text)).toEqual([0, 22.5, 67.5, 112.5, 157.5, 202.5, 247.5, 292.5, 337.5, 332.5, 337.5, -5, 0]);
  });

  it('turns A only standing still at or above the clear height', () => {
    const clear = rotaryOf(job)!.clear;
    for (const { from, a: at, move } of walk(a.program))
      if (move.type === 'rapid' && move.a !== undefined && move.a !== at) {
        expect(move.to).toEqual(from);
        expect(from.z).toBeGreaterThanOrEqual(clear);
      }
  });
});

/** A job on a Ø20 bar 60 out, with an endmill, a chamfer mill, a thread mill and a 14×10 rectangle drawn at X30, across the axis. */
const bar = (ops: Op[], at = { x: 30, y: -5 }): Job => {
  const job = knob();
  job.stock = { kind: 'round', diameter: 20, length: 60 };
  job.tools.push({ id: 5, name: 'Thread mill Ø5', type: 'threadmill', diameter: 5, fluteLength: 15, flutes: 3 } as Job['tools'][number]);
  job.shapes = [{ id: 'r', name: 'rect', paths: [{ closed: true, pts: [[0, 0], [14, 0], [14, 10], [0, 10]] }], at }];
  job.operations = ops;
  return job;
};
/** The same job on a block: no rotary, its top at Z0 and its Y0 at the front (the drawing moved with it). */
const block = (job: Job, R: number): Job => {
  if (job.stock.kind !== 'round') throw new Error('round');
  const { rotary: _, ...machine } = job.machine;
  return { ...job, machine, stock: { kind: 'block', x: job.stock.length, y: job.stock.diameter, z: job.stock.diameter, top: 0 }, shapes: job.shapes.map((s) => ({ ...s, at: { x: s.at.x, y: s.at.y + R } })) };
};
const movesOf = (job: Job, op: Op, from: { x: number; y: number; z: number }): Move[] => {
  const tool = job.tools.find((t) => t.id === op.tool)!;
  const cut = cutting(tool, job.machine, tool.diameter!, {}, job.workMaterial);
  return generateMill(op as never, { job, tool, cut, from, c: job.machine.clearance });
};
const shift = (m: Move, dy: number, dz: number): Move => {
  const p = (q: { x: number; y: number; z: number }) => ({ x: q.x, y: q.y + dy, z: q.z + dz });
  return m.type === 'arc' ? { ...m, to: p(m.to), center: p(m.center) } : ({ ...m, to: p(m.to) } as Move);
};
const close = (got: Move[], want: Move[]) => {
  expect(got.length).toBe(want.length);
  got.forEach((m, i) => {
    const w = want[i]!;
    expect(m.type).toBe(w.type);
    for (const k of ['x', 'y', 'z'] as const) expect(m.to[k]).toBeCloseTo(w.to[k], 6);
    if (m.type === 'arc' && w.type === 'arc') for (const k of ['x', 'y'] as const) expect(m.center[k]).toBeCloseTo(w.center[k], 6);
  });
};

describe('each op on the bar is the same op on a block, shifted by the frame', () => {
  const R = 10;
  // (the thread goes down a core hole pocketed before it)
  const core = op({ id: 'h', type: 'mill_pocket_circle', tool: 2, cx: 40, cy: 0, diameter: 8.5, zBottom: 1, a: 45 });
  const cases: [string, Op, Op][] = [
    ['mill_engrave', op({ id: 'e', type: 'mill_engrave', tool: 4, text: 'AB', x: 30, y: -1.5, height: 3, depth: 0.3, a: 90 }), op({ id: 'e', type: 'mill_engrave', tool: 4, text: 'AB', x: 30, y: R - 1.5, height: 3, depth: 0.3 })],
    ['mill_chamfer (a hole)', op({ id: 'c', type: 'mill_chamfer', tool: 4, size: 0.5, cx: 40, cy: 0, diameter: 6, side: 'inside', around: { count: 2, start: 0 } }), op({ id: 'c', type: 'mill_chamfer', tool: 4, size: 0.5, cx: 40, cy: R, diameter: 6, side: 'inside' })],
    ['mill_thread (a tapped cross hole)', op({ id: 't', type: 'mill_thread', tool: 5, cx: 40, cy: 0, diameter: 10, pitch: 1.5, zBottom: 2, a: 45 }), op({ id: 't', type: 'mill_thread', tool: 5, cx: 40, cy: R, diameter: 10, pitch: 1.5, zBottom: 2 - R })],
    ['mill_contour on', op({ id: 'o', type: 'mill_contour', tool: 2, shape: 'r', side: 'on', zBottom: 9.5, a: 180 }), op({ id: 'o', type: 'mill_contour', tool: 2, shape: 'r', side: 'on', zBottom: -0.5 })],
    ['mill_contour inside', op({ id: 'i', type: 'mill_contour', tool: 2, shape: 'r', side: 'inside', zBottom: 7 }), op({ id: 'i', type: 'mill_contour', tool: 2, shape: 'r', side: 'inside', zBottom: 7 - R })],
    ['mill_pocket', op({ id: 'p', type: 'mill_pocket', tool: 2, shape: 'r', zBottom: 7, a: 270 }), op({ id: 'p', type: 'mill_pocket', tool: 2, shape: 'r', zBottom: 7 - R })],
  ];
  it.each(cases)('%s', (_, onBar, onBlock) => {
    const job = bar(onBar.type === 'mill_thread' ? [core, onBar] : [onBar]);
    const got = movesOf(job, onBar, { x: 30, y: 0, z: 40 });
    const want = movesOf(block(bar([onBlock]), R), onBlock, { x: 30, y: R, z: 40 - R }).map((m) => shift(m, -R, R));
    close(got, want);
    expect(errors(analyze(job).diagnostics)).toEqual([]);
  });

  it('labels say the angles', () => {
    const a = analyze(bar(cases.map((c) => c[1]).filter((o) => o.type !== 'mill_thread')));
    expect(a.program.segments.map((s) => s.label)).toEqual([
      'Engrave "AB", at 90°',
      'Chamfer 0.5 mm, inside Ø6, at 0°, 180°',
      'Contour on r to Z9.5, at 180°',
      'Contour inside r to Z7',
      'Pocket r to Z7, at 270°',
    ]);
  });
});

describe('refused', () => {
  it('a contour outside through the bar: nothing holds the piece cut out', () => {
    const a = analyze(bar([op({ id: 'o', type: 'mill_contour', tool: 2, shape: 'r', side: 'outside', zBottom: -11, tabs: 2 })]));
    expect(errors(a.diagnostics)).toEqual(['OP_INVALID']);
    expect(messages(a.diagnostics)).toMatch(/through the bar/);
  });

  it('a contour outside not through the bar (a boss) is cut', () => {
    const a = analyze(bar([op({ id: 'o', type: 'mill_contour', tool: 2, shape: 'r', side: 'outside', zBottom: 8 })]));
    expect(errors(a.diagnostics)).toEqual([]);
  });

  it.each([
    { type: 'mill_engrave', tool: 4, text: 'A', x: 30, y: 0, follow: true },
    { type: 'mill_contour', tool: 2, shape: 'r', side: 'on', zBottom: 9.5, follow: true },
  ])('$type following a probed top', (o) => {
    const a = analyze(bar([op({ id: 'f', ...o })]));
    expect(errors(a.diagnostics)).toEqual(['OP_INVALID']);
    expect(messages(a.diagnostics)).toMatch(/round stock/);
  });

  it('a pocket that reaches the jaws is ROTARY_CHUCK', () => {
    const a = analyze(bar([op({ id: 'p', type: 'mill_pocket', tool: 2, shape: 'r', zBottom: 7 })], { x: -3, y: -5 }));
    expect(errors(a.diagnostics)).toContain('ROTARY_CHUCK');
  });
});
