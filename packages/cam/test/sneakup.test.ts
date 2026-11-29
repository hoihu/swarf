/**
 * Sneak-up finishing on the lathe: a lathe_turn with finishBy 'measured' is cut as two ordinary
 * programs. Program 1 roughs it down to a known allowance and stops; the user measures; program 2
 * takes the finish pass, shifted by what the reading says the tool cuts off, and the rest of the
 * job, starting from program 1's material. Each comes out only through analyze and runnable.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Job, analyze, runnable, openJobFile, type LatheMaterial, type Program } from '../src/index.ts';

const pin = () => openJobFile(readFileSync(new URL('parts/grooved-pin.json', import.meta.url), 'utf8'));
/** The pin with its Ø12 turn finished by measuring (and, if given, the reading). */
const sneak = (measured?: number, base = pin()) =>
  Job.parse({ ...base, operations: base.operations.map((o) => (o.type === 'lathe_turn' ? { ...o, finishBy: 'measured', ...(measured !== undefined && { measured }) } : o)) });
const turnId = (job: Job) => analyze(job).program.segments.find((s) => s.label.startsWith('Turn'))!.opId;
/** The smallest radius a feed of the turn reaches. */
const turnMinX = (p: Program, opId: string) => Math.min(...p.segments.filter((s) => s.opId === opId).flatMap((s) => s.moves.filter((m) => m.type === 'feed').map((m) => m.to.x)));
const codesOf = (d: { code: string }[]) => d.map((x) => x.code);

describe('a measured finish splits the job into two programs', () => {
  it('program 1 ends after the semi-finish pass, says what it should measure, and is runnable', () => {
    const job = sneak();
    const a = analyze(job, 1);
    const id = turnId(job);
    expect(a.program.segments.map((s) => s.opId).at(-1)).toBe(id); // nothing after the turn
    expect(turnMinX(a.program, id)).toBeCloseTo(6.2, 6); // Ø12 + 2 × 0.2 allowance: no finish pass
    expect(a.measure).toEqual({ opId: id, expected: 12.4 });
    expect(a.program.segments.at(-1)!.moves.at(-1)!.to).toEqual(a.program.home);
    const r = runnable(job, a);
    expect(r.ok).toBe(true);
    expect(r.ok && r.text.trimEnd().split('\n').slice(-2)).toEqual(['M5', 'M30']);
    // the default program of a job is program 1: nothing else reaches a file unasked
    expect(analyze(job).program).toEqual(a.program);
  });

  it('program 2 without a reading is refused with MEASURE_PENDING, program 1 stays runnable', () => {
    const job = sneak();
    const a = analyze(job, 2);
    const pending = a.diagnostics.filter((d) => d.code === 'MEASURE_PENDING');
    expect(pending).toMatchObject([{ severity: 'error', opId: turnId(job) }]);
    expect(pending[0]!.message).toMatch(/Ø12\.4/);
    const r = runnable(job, a);
    expect(r.ok).toBe(false);
    expect(!r.ok && codesOf(r.errors)).toContain('MEASURE_PENDING');
    expect(runnable(job, analyze(job, 1)).ok).toBe(true);
  });

  it('with a reading, program 2 shifts the finish pass by the correction and passes every check', () => {
    // 12.46 measured where 12.40 was expected: the tool cuts 0.03 mm large on the radius
    const job = sneak(12.46);
    const a = analyze(job, 2);
    const id = turnId(job);
    expect(codesOf(a.diagnostics.filter((d) => d.severity === 'error'))).toEqual([]);
    expect(a.program.segments[0]!.opId).toBe(id);
    expect(turnMinX(a.program, id)).toBeCloseTo(5.97, 6);
    const r = runnable(job, a);
    expect(r.ok).toBe(true);
    expect(r.ok && r.text).toMatch(/X11\.94/);
    // the reading changes program 2 only
    expect(analyze(job, 1).program).toEqual(analyze(sneak(), 1).program);
  });

  it('program 2 starts from what program 1 left: together they cut what the plain job cuts', () => {
    const plain = analyze(pin()).material as LatheMaterial;
    const two = analyze(sneak(12.4), 2).material as LatheMaterial;
    expect(Array.from(two.r)).toEqual(Array.from(plain.r));
    expect(Array.from(two.b)).toEqual(Array.from(plain.b));
    // and program 1 alone leaves the allowance on
    const one = analyze(sneak(), 1).material as LatheMaterial;
    expect(one.radiusAt(-10)).toBeCloseTo(6.2, 3);
  });

  it('a reading more than 0.3 mm off is MEASURE_OUT_OF_RANGE, not clamped, and gives no G-code', () => {
    for (const measured of [12.75, 12.0]) {
      const job = sneak(measured);
      const a = analyze(job, 2);
      expect(a.diagnostics.filter((d) => d.code === 'MEASURE_OUT_OF_RANGE')).toMatchObject([{ severity: 'error' }]);
      const r = runnable(job, a);
      expect(r.ok).toBe(false);
      expect(!r.ok && codesOf(r.errors)).toContain('MEASURE_OUT_OF_RANGE');
    }
  });

  it('a corrected finish pass that trips a check gives no program 2', () => {
    // the X travel ends at R5.9: the uncorrected pass at R6 fits, one shifted 0.14 mm in does not
    const base = pin();
    const turnOnly = Job.parse({ ...base, machine: { ...base.machine, envelope: { ...base.machine.envelope, min: { ...base.machine.envelope.min, x: 5.9 } } }, operations: base.operations.filter((o) => o.type === 'lathe_turn') });
    expect(runnable(sneak(12.4, turnOnly), analyze(sneak(12.4, turnOnly), 2)).ok).toBe(true);
    const job = sneak(12.68, turnOnly);
    expect(runnable(job, analyze(job, 1)).ok).toBe(true);
    const a = analyze(job, 2);
    const r = runnable(job, a);
    expect(r.ok).toBe(false);
    expect(!r.ok && codesOf(r.errors)).toContain('OUT_OF_RANGE');
  });

  it('resuming program 2 part-way is checked against program 1 material too', () => {
    const job = sneak(12.4);
    const a = analyze(job, 2);
    expect(runnable(job, a, { fromSegment: 1 }).ok).toBe(true);
  });

  it('a job without a measured finish is one program, as before; it has no program 2', () => {
    const job = pin();
    expect(analyze(job, 1).program).toEqual(analyze(job).program);
    expect(analyze(job).measure).toBeUndefined();
    const a = analyze(job, 2);
    expect(codesOf(a.diagnostics)).toContain('MEASURE_NONE');
    expect(runnable(job, a).ok).toBe(false);
  });
});
