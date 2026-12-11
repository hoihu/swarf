/**
 * Round stock in the rotary's chuck, worked at A0 (indexed work, first slice): the golden
 * "cross-drilled pin", and the rotary checks: the chuck, a rapid through the bar, a turn of A
 * with the tool low, a turn that moves X Y Z too, round stock without a rotary.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES, Job, RotaryMaterial, analyze, emit, lintGcode, openJobFile, plannedSeconds, runnable, simulate, type Program } from '../src/index.ts';
import { alignPieces } from '../src/align.ts';
import { Rotary } from '../src/schema.ts';

const read = (name: string) => openJobFile(readFileSync(new URL(`parts/mill/${name}.json`, import.meta.url), 'utf8'));
const pin = () => read('cross-drilled-pin');
const codes = (job: Job) => analyze(job).diagnostics.map((d) => d.code);
const errors = (d: { severity: string; code: string }[]) => d.filter((x) => x.severity === 'error').map((x) => x.code);

/** The pin's analysis with its program swapped for a hand-built one. */
function handBuilt(job: Job, program: Program) {
  const aligned = alignPieces(job, program);
  return { ...analyze(job), program, aligned, diagnostics: simulate(job, program, Infinity, { aligned }).diagnostics };
}

describe('the cross-drilled pin (round stock at A0)', () => {
  const job = pin();
  const a = analyze(job);
  const { text } = emit(job, a.program);

  it('passes the checks; its only warnings: the hole at X25 is within a collet nut of the jaws, the holder not given', () => {
    expect(errors(a.diagnostics)).toEqual([]);
    expect(a.diagnostics.filter((d) => d.severity === 'warning').map((d) => [d.code, d.opId])).toEqual([
      ['ROTARY_NEAR_CHUCK', 'op1'],
      ['ROTARY_NEAR_CHUCK', 'op2'],
    ]);
    expect(a.material).toBeInstanceOf(RotaryMaterial);
  });

  it('writes the pinned G-code', async () => {
    await expect(text).toMatchFileSnapshot('parts/mill/cross-drilled-pin.nc');
  });

  it('says A0 at the start and after the tool change (from 5° short), each time after rising to the home height', () => {
    const lines = text.split('\n');
    const at = lines.flatMap((l, i) => (l === 'G0 A0' ? [i] : []));
    expect(at.length).toBe(2);
    expect(lines[at[0]! - 1]).toBe(`G0 Z${a.program.home.z}`);
    expect(lines.slice(at[1]! - 2, at[1]!)).toEqual([`G0 Z${a.program.home.z}`, 'G0 A-5']);
    expect(text).toMatch(/\(rotary: A along X, chuck on the left, \+A turns the top to the back; X0 = jaw face, Y0 Z0 on the axis, A0 as set\)/);
  });

  it('lints clean with the rotary, and the gate passes it', () => {
    const rotary = { letter: 'A' as const, travel: 'continuous' as const, clear: a.program.home.z };
    expect(lintGcode(text, 'mill', { rotary })).toEqual([]);
    const r = runnable(job, a);
    expect(r.ok && r.text).toBe(text);
  });

  it('drills the hole through and leaves the bar beside it', () => {
    const m = a.material as RotaryMaterial;
    expect(m.topAt(25, 0)).toBeLessThan(-5.9);
    expect(m.topAt(10, 0)).toBeCloseTo(6, 1);
    // (cell centres: Y4 is read at Y4.1)
    expect(m.topAt(35, 4)).toBeCloseTo(Math.sqrt(36 - 4.1 ** 2), 2);
    expect(m.topAt(25, 4)).toBeCloseTo(Math.sqrt(36 - 4.1 ** 2), 2);
  });

  it('counts the time of a turn of A', () => {
    const turned: Program = { ...a.program, segments: [{ ...a.program.segments[0]!, moves: [{ type: 'rapid', to: a.program.home, a: 90 }] }] };
    const still: Program = { ...turned, segments: [{ ...turned.segments[0]!, moves: [] }] };
    // 90° at 3600°/min is 1.5 s at full speed, a little more with the acceleration
    const t = plannedSeconds(turned, job.machine) - plannedSeconds(still, job.machine);
    expect(t).toBeGreaterThan(1.5);
    expect(t).toBeLessThan(1.7);
  });
});

describe('rotary checks', () => {
  it('a drill into the chuck is ROTARY_CHUCK', () => {
    const job = pin();
    job.operations = [{ ...(job.operations[1] as Extract<Job['operations'][number], { type: 'mill_drill' }>), points: [{ x: 1, y: 0 }] }];
    expect(codes(job)).toContain('ROTARY_CHUCK');
  });

  it('a rapid through the bar is RAPID_IN_MATERIAL', () => {
    const job = pin();
    const a = analyze(job);
    const p: Program = { ...a.program, segments: [{ opId: 'op1', label: 'x', tool: 3, rpm: 1000, moves: [{ type: 'rapid', to: { x: 20, y: 0, z: 0 } }] }] };
    expect(errors(simulate(job, p).diagnostics)).toContain('RAPID_IN_MATERIAL');
  });

  it('runnable refuses a hand-built program whose index happens low (INDEX_LOW)', () => {
    const job = pin();
    const low = { x: 20, y: 0, z: 7 };
    const p: Program = {
      ...analyze(job).program,
      segments: [{ opId: 'op1', label: 'x', tool: 3, rpm: 1000, moves: [{ type: 'rapid', to: low }, { type: 'rapid', to: low, a: 90 }, { type: 'rapid', to: { ...low, z: 32 } }] }],
    };
    const r = runnable(job, handBuilt(job, p));
    expect(r.ok).toBe(false);
    const found = r.ok ? [] : r.errors.map((e) => e.code);
    expect(found).toContain('INDEX_LOW');
    // the lint sees it in the text as well
    expect(found).toContain('A_LOW');
  });

  it('a turn of A that also moves the tool is INDEX_MOVES', () => {
    const job = pin();
    const home = analyze(job).program.home;
    const p: Program = { ...analyze(job).program, segments: [{ opId: 'op1', label: 'x', tool: 3, rpm: 1000, moves: [{ type: 'rapid', to: { ...home, x: home.x + 5 }, a: 90 }] }] };
    expect(errors(simulate(job, p).diagnostics)).toContain('INDEX_MOVES');
  });

  it('round stock without a rotary set is ROTARY_NOT_SET', () => {
    const job = pin();
    delete job.machine.rotary;
    expect(errors(analyze(job).diagnostics)).toEqual(['ROTARY_NOT_SET']);
  });

  it('a rotary on a lathe is refused', () => {
    const job = EXAMPLES.lathe();
    job.machine.rotary = Rotary.parse({ chuckDiameter: 60, chuckLength: 40 });
    expect(errors(analyze(job).diagnostics)).toContain('ROTARY_LATHE');
  });

  it('a rotary job in more than one setup is ROTARY_SETUPS', () => {
    const job = pin();
    job.setups = { at: 0, name: 'Rotary', turn: 'none', others: [{ name: 'Vise', turn: 'none', stock: { kind: 'block', x: 10, y: 10, z: 10, top: 0 }, operations: [], obstacles: [] }] };
    expect(errors(analyze(job).diagnostics)).toContain('ROTARY_SETUPS');
  });

  it('only drilling and spotting on round stock for now', () => {
    const job = pin();
    job.tools.push({ id: 1, name: 'Endmill Ø6', type: 'endmill', diameter: 6 });
    job.operations = [Job.shape.operations.element.parse({ type: 'mill_face', tool: 1, z: 5 })];
    expect(analyze(job).diagnostics.find((d) => d.code === 'OP_INVALID')?.message).toMatch(/round stock/);
  });
});

describe('ROTARY_NEAR_CHUCK: a cut near the jaws with no holder or spindle nose given', () => {
  /** The pin with one Ø5 hole at x (no spot), its op id "near". */
  const drilledAt = (x: number, edit: (job: Job) => void = () => {}) => {
    const job = pin();
    job.operations = [{ ...(job.operations[1] as Extract<Job['operations'][number], { type: 'mill_drill' }>), id: 'near', points: [{ x, y: 0 }] }];
    edit(job);
    return analyze(job).diagnostics.filter((d) => d.code === 'ROTARY_NEAR_CHUCK');
  };

  it('a hole a few mm from the jaws warns once, with the operation', () => {
    const d = drilledAt(6);
    expect(d.length).toBe(1);
    expect(d[0]).toMatchObject({ severity: 'warning', opId: 'near' });
    expect(d[0]!.move).toBeTypeOf('number');
    expect(d[0]!.message).toMatch(/holder/);
  });

  it('the same hole 30 mm from the jaws does not', () => {
    expect(drilledAt(30)).toEqual([]);
  });

  it('not when the holder or the spindle nose is given: the holder check applies', () => {
    expect(drilledAt(6, (job) => (job.tools[0]!.holder = { diameter: 50, length: 30 }))).toEqual([]);
    expect(drilledAt(6, (job) => (job.machine.spindleNose = { diameter: 60 }))).toEqual([]);
  });

  it('with the chuck on the right, near its jaws (and not near the free end on the left)', () => {
    const right = (job: Job) => (job.machine.rotary = { ...job.machine.rotary!, chuckSide: 'right' });
    expect(drilledAt(34, right).length).toBe(1);
    expect(drilledAt(6, right)).toEqual([]);
  });

  it('not for a cut above the chuck\'s top', () => {
    const job = pin();
    const p: Program = { ...analyze(job).program, segments: [{ opId: 'op1', label: 'x', tool: 3, rpm: 1000, moves: [{ type: 'feed', to: { x: 6, y: 0, z: 31 }, f: 100 }] }] };
    expect(simulate(job, p).diagnostics.map((d) => d.code)).not.toContain('ROTARY_NEAR_CHUCK');
    const low: Program = { ...p, segments: [{ ...p.segments[0]!, moves: [{ type: 'feed', to: { x: 6, y: 0, z: 29 }, f: 100 }] }] };
    expect(simulate(job, low).diagnostics.map((d) => d.code)).toContain('ROTARY_NEAR_CHUCK');
  });

  it('never on a block job', () => {
    // the mill example, a block, on a machine that has the rotary fitted: a hole near X0 is not near any jaws
    const job = EXAMPLES.mill();
    job.machine.rotary = pin().machine.rotary;
    job.operations = [{ id: 'near', type: 'mill_drill', tool: job.tools.find((t) => t.type === 'drill')!.id, points: [{ x: 3, y: 10 }], zBottom: -3 }] as Job['operations'];
    expect(codes(job)).not.toContain('ROTARY_NEAR_CHUCK');
  });
});

describe('a block job on a machine with a rotary', () => {
  const rotary = Rotary.parse({ chuckDiameter: 60, chuckLength: 40 });
  const withRotary = (job: Job): Job => ({ ...job, machine: { ...job.machine, rotary } });

  it.each(['bracket', 'nameplate', 'pocket-island', 'tapped-block'])('%s: byte-identical G-code, and the gate passes it', (name) => {
    const job = read(name);
    const plain = emit(job, analyze(job).program).text;
    const j = withRotary(job);
    const a = analyze(j);
    expect(emit(j, a.program).text).toBe(plain);
    const r = runnable(j, a);
    expect(r.ok && r.text).toBe(plain);
  });

  it('the example too', () => {
    const job = EXAMPLES.mill();
    expect(emit(withRotary(job), analyze(withRotary(job)).program).text).toBe(emit(job, analyze(job).program).text);
  });
});
