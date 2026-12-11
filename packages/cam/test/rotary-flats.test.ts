/**
 * Flats on round stock (indexed work): mill_face with x0/x1 (the length along the axis) and `a` or
 * `around`. Golden "hex 17 across flats on Ø20"; a D-flat and a square; a flat into the jaws is
 * ROTARY_CHUCK; on a block job mill_face is as before and an angle on it is OP_NEEDS_ROTARY.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES, Job, RotaryMaterial, analyze, emit, lintGcode, openJobFile, runnable } from '../src/index.ts';
import { walk } from '../src/program.ts';
import { rotaryOf } from '../src/ops/context.ts';

type Face = Extract<Job['operations'][number], { type: 'mill_face' }>;
const hex = () => openJobFile(readFileSync(new URL('parts/mill/hex-flats.json', import.meta.url), 'utf8'));
const errors = (d: { severity: string; code: string }[]) => d.filter((x) => x.severity === 'error').map((x) => x.code);
const anglesIn = (text: string) => [...text.matchAll(/^G0 A(-?[\d.]+)$/gm)].map((m) => Number(m[1]));
/** The lowest cutting Z at each angle. */
const floors = (job: Job) => {
  const out = new Map<number, number>();
  for (const { a, move } of walk(analyze(job).program)) if (move.type === 'feed') out.set(a, Math.min(out.get(a) ?? Infinity, move.to.z));
  return Object.fromEntries(out);
};
const withFace = (job: Job, o: Partial<Face>): Job => ({ ...job, operations: [{ ...(job.operations[0] as Face), ...o }] });

describe('golden hex-flats: hex 17 across flats on Ø20', () => {
  const job = hex();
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
    await expect(text).toMatchFileSnapshot('parts/mill/hex-flats.nc');
  });

  it('says the flats, across them and the angles in the label', () => {
    expect(a.program.segments.map((s) => s.label)).toEqual(['6 flats, 17 across, X5 to X30, at 0°, 60°, 120°, 180°, 240°, 300°']);
    expect(anglesIn(text)).toEqual([0, 60, 120, 180, 240, 300]);
  });

  it('cuts six flats, each floor at Z8.5', () => {
    expect(floors(job)).toEqual({ 0: 8.5, 60: 8.5, 120: 8.5, 180: 8.5, 240: 8.5, 300: 8.5 });
  });

  it('turns A only standing still at or above the clear height', () => {
    const clear = rotaryOf(job)!.clear;
    for (const { from, a: at, move } of walk(a.program))
      if (move.type === 'rapid' && move.a !== undefined && move.a !== at) {
        expect(move.to).toEqual(from);
        expect(from.z).toBeGreaterThanOrEqual(clear);
      }
  });

  it('the flats are cut; the corners between them and the bar by the jaws are left', () => {
    const m = a.material as RotaryMaterial;
    for (const at of [0, 60, 120, 180, 240, 300]) {
      expect(m.topAt(15, 0, at)).toBeCloseTo(8.5, 1);
      expect(m.topAt(28, 4.5, at)).toBeCloseTo(8.5, 1);
    }
    // at 30° the corner of the hex is on top, as the flats either side left it (A9): 8.5 / cos 30°
    // on the ridge, 0.1 lower at the cell's centre (Y0.1); the bar before X5 is not cut
    expect(m.topAt(15, 0, 30)).toBeCloseTo(8.5 / Math.cos(Math.PI / 6) - 0.1 * Math.tan(Math.PI / 6), 1);
    expect(m.topAt(15, 0, 30)).toBeGreaterThanOrEqual(8.5 / Math.cos(Math.PI / 6) - 0.1 * Math.tan(Math.PI / 6) - 1e-3);
    expect(m.topAt(3, 0, 0)).toBeCloseTo(10, 1);
  });
});

describe('other flats', () => {
  it('a D-flat: one angle', () => {
    const job = withFace(hex(), { around: undefined, a: 90, z: 7 });
    const a = analyze(job);
    expect(errors(a.diagnostics)).toEqual([]);
    expect(a.program.segments[0]!.label).toBe('Flat at Z7, X5 to X30, at 90°');
    expect(anglesIn(emit(job, a.program).text)).toEqual([0, 90]);
    expect(floors(job)).toEqual({ 90: 7 });
  });

  it('a square: around 4', () => {
    const job = withFace(hex(), { around: { count: 4, start: 45 }, z: 7 });
    const a = analyze(job);
    expect(errors(a.diagnostics)).toEqual([]);
    expect(a.program.segments[0]!.label).toBe('4 flats, 14 across, X5 to X30, at 45°, 135°, 225°, 315°');
    expect(floors(job)).toEqual({ 45: 7, 135: 7, 225: 7, 315: 7 });
  });

  it('a flat that reaches the jaws is ROTARY_CHUCK', () => {
    expect(errors(analyze(withFace(hex(), { x0: -3 })).diagnostics)).toContain('ROTARY_CHUCK');
  });

  it('on round stock the flat needs x0 and x1, longer than the tool is wide', () => {
    expect(errors(analyze(withFace(hex(), { x0: undefined })).diagnostics)).toEqual(['OP_INVALID']);
    expect(errors(analyze(withFace(hex(), { x0: 25 })).diagnostics)).toEqual(['OP_INVALID']);
  });
});

describe('mill_face on a block job', () => {
  it('an angle is OP_NEEDS_ROTARY', () => {
    const job = EXAMPLES.mill();
    const k = job.operations.findIndex((o) => o.type === 'mill_face');
    job.operations[k] = { ...(job.operations[k] as Face), a: 90 };
    expect(errors(analyze(job).diagnostics)).toEqual(['OP_NEEDS_ROTARY']);
  });

  it('x0/x1 are for round stock: refused, the face left as it was', () => {
    const job = EXAMPLES.mill();
    const k = job.operations.findIndex((o) => o.type === 'mill_face');
    job.operations[k] = { ...(job.operations[k] as Face), x0: 5, x1: 20 };
    expect(errors(analyze(job).diagnostics)).toEqual(['OP_INVALID']);
  });
});
