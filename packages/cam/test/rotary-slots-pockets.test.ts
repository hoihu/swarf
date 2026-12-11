/**
 * Slots and pockets on round stock (indexed work): mill_slot (a keyway), mill_pocket_rect and
 * mill_pocket_circle with `a` or `around`. Golden "shaft with keyway and D-flat"; each op's moves
 * on the bar equal its moves on a block with the same numbers, shifted by the frame (Y0 on the
 * axis, the top at the bar's radius); a keyway into the jaws is ROTARY_CHUCK; an angle on a block
 * job is OP_NEEDS_ROTARY.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES, Job, Operation, RotaryMaterial, analyze, emit, lintGcode, openJobFile, reviewJob, runnable, type Move } from '../src/index.ts';
import { walk } from '../src/program.ts';
import { cutting } from '../src/feeds.ts';
import { generateMill } from '../src/ops/mill.ts';
import { rotaryOf } from '../src/ops/context.ts';

type Op = Job['operations'][number];
const shaft = () => openJobFile(readFileSync(new URL('parts/mill/shaft-keyway.json', import.meta.url), 'utf8'));
const errors = (d: { severity: string; code: string }[]) => d.filter((x) => x.severity === 'error').map((x) => x.code);
const anglesIn = (text: string) => [...text.matchAll(/^G0 A(-?[\d.]+)$/gm)].map((m) => Number(m[1]));
const withOp = (job: Job, op: Op): Job => ({ ...job, operations: [op] });
/** An operation as the schema fills it in (defaults for stepover, entry, …). */
const op = (o: object): Op => Operation.parse(o);

describe('golden shaft-keyway: Ø20 shaft with a keyway and a D-flat', () => {
  const job = shaft();
  const a = analyze(job);
  const { text } = emit(job, a.program);

  it('passes the checks, lints clean and the gate passes it', () => {
    // warnings: only cuts within a collet nut of the jaws, no holder given (ROTARY_NEAR_CHUCK)
    expect(a.diagnostics.filter((d) => d.severity !== 'note').map((d) => [d.code, d.opId])).toEqual([['ROTARY_NEAR_CHUCK', 'op1']]);
    expect(lintGcode(text, 'mill', { rotary: { letter: 'A', travel: 'continuous', clear: rotaryOf(job)!.clear } })).toEqual([]);
    const r = runnable(job, a);
    expect(r.ok && r.text).toBe(text);
  });

  it('writes the pinned G-code', async () => {
    await expect(text).toMatchFileSnapshot('parts/mill/shaft-keyway.nc');
  });

  it('says the angle in the label and turns A to it', () => {
    expect(a.program.segments.map((s) => s.label)).toEqual(['Flat at Z8.5, X5 to X25', 'Slot tool wide, X32 Y0 to X52 Y0, to Z6.5, at 180°']);
    // (A said again after the tool change, from 5° short to take up the backlash)
    expect(anglesIn(text)).toEqual([0, -5, 0, 180]);
  });

  it('turns A only standing still at or above the clear height', () => {
    const clear = rotaryOf(job)!.clear;
    for (const { from, a: at, move } of walk(a.program))
      if (move.type === 'rapid' && move.a !== undefined && move.a !== at) {
        expect(move.to).toEqual(from);
        expect(from.z).toBeGreaterThanOrEqual(clear);
      }
  });

  it('the keyway is cut 3.5 deep from the bar top at 180°; the bar beside it and at 0° is left', () => {
    const m = a.material as RotaryMaterial;
    expect(m.topAt(42, 0, 180)).toBeCloseTo(6.5, 1);
    expect(m.topAt(42, 0, 0)).toBeCloseTo(10, 1);
    expect(m.topAt(28, 0, 180)).toBeCloseTo(10, 1);
    expect(m.topAt(15, 0, 0)).toBeCloseTo(8.5, 1);
  });
});

/** A block job with the same machine, tool and material, its top at Z0 and its Y0 at the front. */
const block = (job: Job): Job => {
  if (job.stock.kind !== 'round') throw new Error('round');
  const { rotary: _, ...machine } = job.machine;
  return { ...job, machine, stock: { kind: 'block', x: job.stock.length, y: job.stock.diameter, z: job.stock.diameter, top: 0 } };
};
/** The op's moves alone, from one place, on a job. */
const movesOf = (job: Job, op: Op, from: { x: number; y: number; z: number }): Move[] => {
  const tool = job.tools.find((t) => t.id === op.tool)!;
  const cut = cutting(tool, job.machine, tool.diameter!, {}, job.workMaterial);
  return generateMill(op as never, { job, tool, cut, from, c: job.machine.clearance });
};
const shift = (m: Move, dy: number, dz: number): Move => {
  const p = (q: { x: number; y: number; z: number }) => ({ x: q.x, y: q.y + dy, z: q.z + dz });
  return m.type === 'arc' ? { ...m, to: p(m.to), center: p(m.center) } : { ...m, to: p(m.to) } as Move;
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
  const job = shaft();
  const R = 10;
  // on the bar: Y0 on the axis, the top at Z10; on the block: Y0 at the front, the top at Z0
  const cases: [string, Op, Op][] = [
    ['mill_slot (keyway, tool wide)', op({ id: 's', type: 'mill_slot', tool: 2, x0: 32, y0: 0, x1: 52, y1: 0, zBottom: 6.5, a: 90 }), op({ id: 's', type: 'mill_slot', tool: 2, x0: 32, y0: R, x1: 52, y1: R, zBottom: 6.5 - R })],
    ['mill_slot (wider than the tool)', op({ id: 's', type: 'mill_slot', tool: 2, x0: 32, y0: 0, x1: 52, y1: 0, width: 8, zBottom: 7 }), op({ id: 's', type: 'mill_slot', tool: 2, x0: 32, y0: R, x1: 52, y1: R, width: 8, zBottom: 7 - R })],
    ['mill_pocket_rect', op({ id: 'p', type: 'mill_pocket_rect', tool: 2, x: 30, y: -5, w: 16, h: 10, zBottom: 7, around: { count: 2, start: 0 } }), op({ id: 'p', type: 'mill_pocket_rect', tool: 2, x: 30, y: R - 5, w: 16, h: 10, zBottom: 7 - R })],
    ['mill_pocket_circle', op({ id: 'c', type: 'mill_pocket_circle', tool: 2, cx: 40, cy: 0, diameter: 10, zBottom: 7, a: 45 }), op({ id: 'c', type: 'mill_pocket_circle', tool: 2, cx: 40, cy: R, diameter: 10, zBottom: 7 - R })],
  ];
  it.each(cases)('%s', (_, onBar, onBlock) => {
    const bar = withOp(job, onBar);
    const blk = block(withOp(job, onBlock));
    const got = movesOf(bar, onBar, { x: 30, y: 0, z: 40 });
    const want = movesOf(blk, onBlock, { x: 30, y: R, z: 40 - R }).map((m) => shift(m, -R, R));
    close(got, want);
    // and the whole job is clean, cut at its angles
    const a = analyze(bar);
    expect(errors(a.diagnostics)).toEqual([]);
  });

  it('around: the pocket at each angle, labelled', () => {
    const a = analyze(withOp(job, cases[2]![1]));
    expect(a.program.segments[0]!.label).toBe('Pocket 16×10 to Z7, at 0°, 180°');
    const floors = new Map<number, number>();
    for (const { a: at, move } of walk(a.program)) if (move.type === 'feed') floors.set(at, Math.min(floors.get(at) ?? Infinity, move.to.z));
    expect(Object.fromEntries(floors)).toEqual({ 0: 7, 180: 7 });
  });
});

describe('refused', () => {
  it('a keyway that reaches the jaws is ROTARY_CHUCK', () => {
    const job = withOp(shaft(), op({ id: 's', type: 'mill_slot', tool: 2, x0: 2, y0: 0, x1: 20, y1: 0, zBottom: 6.5, a: 180 }));
    expect(errors(analyze(job).diagnostics)).toContain('ROTARY_CHUCK');
  });

  it.each([
    { type: 'mill_slot', x0: 10, y0: 10, x1: 30, y1: 10, zBottom: -2 },
    { type: 'mill_pocket_rect', x: 10, y: 10, w: 20, h: 10, zBottom: -2 },
    { type: 'mill_pocket_circle', cx: 20, cy: 20, diameter: 10, zBottom: -2 },
  ])('$type with an angle on a block job is OP_NEEDS_ROTARY', (o) => {
    const job = EXAMPLES.mill();
    const tool = job.tools.find((t) => t.type === 'endmill')!.id;
    job.operations.push(op({ id: 'x', tool, ...o, a: 90 }));
    expect(errors(analyze(job).diagnostics)).toEqual(['OP_NEEDS_ROTARY']);
  });
});

describe('review: a rotary held by its motor', () => {
  it('a deep pocket well off the axis gets a note; the keyway on the axis does not', () => {
    const job = shaft();
    expect(reviewJob(job, analyze(job)).map((n) => n.code)).not.toContain('ROTARY_HELD_BY_MOTOR');
    const off = withOp(job, op({ id: 'p', type: 'mill_pocket_rect', tool: 2, x: 30, y: 2, w: 16, h: 8, zBottom: 4 }));
    expect(reviewJob(off, analyze(off)).map((n) => n.code)).toContain('ROTARY_HELD_BY_MOTOR');
    off.machine = { ...off.machine, rotary: { ...off.machine.rotary!, holding: 'clamp' } };
    expect(reviewJob(off, analyze(off)).map((n) => n.code)).not.toContain('ROTARY_HELD_BY_MOTOR');
  });

  it('a stiff mill does not loosen it: a cut past one standard pass gets the note on a Rigid mill too', () => {
    // 3.5 mm deep: past the standard 3 mm pass, inside the Rigid 4.2 mm one
    const job = withOp(shaft(), op({ id: 'p', type: 'mill_pocket_rect', tool: 2, x: 30, y: 2, w: 16, h: 8, zBottom: 6.5 }));
    for (const rigidity of ['standard', 'rigid'] as const) {
      const j = { ...job, machine: { ...job.machine, rigidity } };
      expect(reviewJob(j, analyze(j)).map((n) => n.code), rigidity).toContain('ROTARY_HELD_BY_MOTOR');
    }
  });
});
