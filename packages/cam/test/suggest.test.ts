// N5a: a check error on a mill rectangle works out its own fix, an edit of the operation's own sides.
// N5b: the fix keeps a margin of 0.5 mm when it can, and a circular pocket gets one too.
// N5c: a slot gets shorter from either end.
import { describe, expect, it } from 'vitest';
import { EXAMPLES, Job, analyze, withIds, errorsOf, suggest, type Diagnostic } from '../src/index.ts';
import type { JobInput, OperationInput } from '../src/schema.ts';
import { withOps } from './support/fixtures.ts';

const pocket = (patch: Partial<OperationInput> = {}): OperationInput => ({ type: 'mill_pocket_rect', tool: 1, x: 10, y: 10, w: 40, h: 30, zBottom: -2, ...patch }) as OperationInput;
const first = (job: Job, code: string): Diagnostic => {
  const d = analyze(job).diagnostics.find((x) => x.code === code);
  expect(d, `${code} in ${JSON.stringify(analyze(job).diagnostics)}`).toBeDefined();
  return d!;
};
/** The job with the op's fields set. */
const edited = (job: Job, opId: string, set: Record<string, number>): Job => Job.parse({ ...job, operations: withIds(job.operations).map((o) => (o.id === opId ? { ...o, ...set } : o)) });
const errors = (job: Job) => errorsOf(analyze(job).diagnostics);

describe('suggest: OBSTACLE', () => {
  // a clamp over the pocket's right end: the pocket must end at X45 or before
  const clamp = { name: 'clamp 1', x0: 45, y0: 15, x1: 60, y1: 30, top: 5 };

  for (const type of ['mill_pocket_rect', 'mill_contour_rect'] as const) {
    it(`${type} into a clamp: the right end comes in just far enough`, () => {
      const job = withOps('mill', [pocket({ type, ...(type === 'mill_contour_rect' && { side: 'inside' }) } as Partial<OperationInput>)], { obstacles: [clamp] });
      const s = suggest(job, first(job, 'OBSTACLE'));
      expect(s).toMatchObject({ opId: 'op1', field: 'w', from: 40 });
      expect(s!.to).toBeLessThan(40);
      expect(s!.text).toMatch(/^Ends at X[\d.]+ instead of X50: clears clamp 1 by 0\.[5-6]\d mm\.$/);
      // applied: no error at all
      expect(errors(edited(job, 'op1', s!.set))).toEqual([]);
      // the smallest to 0.1 mm, then 0.5 mm more: 0.6 mm less taken in still runs into the clamp
      expect(errors(edited(job, 'op1', { w: s!.to + 0.6 })).map((d) => d.code)).toContain('OBSTACLE');
      expect(errors(edited(job, 'op1', { w: s!.to + 0.5 }))).toEqual([]);
    });
  }

  it('a clamp over the left end moves the start in and keeps the right end', () => {
    const job = withOps('mill', [pocket()], { obstacles: [{ ...clamp, x0: 0, x1: 14 }] });
    const s = suggest(job, first(job, 'OBSTACLE'))!;
    expect(s).toMatchObject({ field: 'x', from: 10 });
    expect(s.set.x! + s.set.w!).toBeCloseTo(50, 6);
    expect(s.text).toMatch(/^Starts at X[\d.]+ instead of X10: clears clamp 1 by 0\.[5-6]\d mm\.$/);
    expect(errors(edited(job, 'op1', s.set))).toEqual([]);
    expect(errors(edited(job, 'op1', { x: s.set.x! - 0.6, w: s.set.w! + 0.6 })).map((d) => d.code)).toContain('OBSTACLE');
    expect(errors(edited(job, 'op1', { x: s.set.x! - 0.5, w: s.set.w! + 0.5 }))).toEqual([]);
  });

  it('when only the edit right at the clamp is within half the pocket, it says there is no margin', () => {
    // the right end must come in about 20.2 of the 40: 0.5 mm more would be over half
    const job = withOps('mill', [pocket()], { obstacles: [{ ...clamp, x0: 30.2 }] });
    const s = suggest(job, first(job, 'OBSTACLE'))!;
    expect(s).toMatchObject({ field: 'w', from: 40 });
    expect(s.to).toBeGreaterThanOrEqual(20);
    expect(s.text).toMatch(/^Ends at X[\d.]+ instead of X50: clears clamp 1 by 0\.0\d mm with no margin to spare\.$/);
    expect(errors(edited(job, 'op1', s.set))).toEqual([]);
    expect(errors(edited(job, 'op1', { w: s.to + 0.1 })).map((d) => d.code)).toContain('OBSTACLE');
  });

  it('when the budget runs out at the margin, the edit right at the clamp is offered and says so', () => {
    const job = withOps('mill', [pocket()], { obstacles: [clamp] });
    const d = first(job, 'OBSTACLE');
    // the fewest analyses that give any suggestion: the search is done, the margin step is not
    let n = 1;
    while (!suggest(job, d, { maxAnalyses: n, maxMs: 60_000 }) && n < 40) n++;
    const s = suggest(job, d, { maxAnalyses: n, maxMs: 60_000 })!;
    expect(s.text).toMatch(/with no margin to spare\.$/);
    expect(errors(edited(job, 'op1', s.set))).toEqual([]);
    expect(errors(edited(job, 'op1', { w: s.to + 0.1 })).map((d) => d.code)).toContain('OBSTACLE');
    expect(suggest(job, d, { maxAnalyses: n + 1, maxMs: 60_000 })!.text).not.toMatch(/margin/);
  });

  it('a clamp in the middle of the pocket: no edit of the sides clears it, so no suggestion', () => {
    const job = withOps('mill', [pocket()], { obstacles: [{ ...clamp, x0: 25, x1: 35, y0: 20, y1: 30 }] });
    expect(suggest(job, first(job, 'OBSTACLE'))).toBeNull();
  });

  it('an edit that clears the clamp but leaves another error is no suggestion', () => {
    // a second pocket deeper than the travel: nothing on the first one clears that
    const job = withOps('mill', [pocket(), pocket({ x: 60, y: 5, w: 10, h: 10, zBottom: -100 })], { obstacles: [clamp] });
    expect(errors(job).map((d) => d.code)).toContain('OUT_OF_RANGE');
    expect(suggest(job, first(job, 'OBSTACLE'))).toBeNull();
  });
});

describe('suggest: OUT_OF_RANGE', () => {
  it('a pocket past the end of the X travel ends inside it', () => {
    // travel X ≤ 300; the pocket's far side at X310
    const big: Partial<JobInput> = { stock: { kind: 'block', x: 320, y: 100, z: 15, top: 0 } };
    const job = withOps('mill', [pocket({ x: 270, w: 40 })], big);
    const s = suggest(job, first(job, 'OUT_OF_RANGE'));
    expect(s).toMatchObject({ opId: 'op1', field: 'w', from: 40 });
    expect(s!.text).toMatch(/^Ends at X[\d.]+ instead of X310: stays inside the machine's travel\.$/);
    expect(errors(edited(job, 'op1', s!.set))).toEqual([]);
    expect(errors(edited(job, 'op1', { w: s!.to + 0.6 })).map((d) => d.code)).toContain('OUT_OF_RANGE');
    expect(errors(edited(job, 'op1', { w: s!.to + 0.5 }))).toEqual([]);
  });
});

describe('suggest: mill_pocket_circle', () => {
  const circle = (patch: Partial<OperationInput> = {}): OperationInput => ({ type: 'mill_pocket_circle', tool: 1, cx: 30, cy: 25, diameter: 30, zBottom: -2, ...patch }) as OperationInput;

  it('into a clamp: a smaller pocket, with 0.5 mm to spare', () => {
    // the pocket reaches X45; the clamp starts at X42
    const job = withOps('mill', [circle()], { obstacles: [{ name: 'clamp 1', x0: 42, y0: 15, x1: 60, y1: 35, top: 5 }] });
    const s = suggest(job, first(job, 'OBSTACLE'))!;
    expect(s).toMatchObject({ opId: 'op1', field: 'diameter', from: 30 });
    expect(s.set).toEqual({ diameter: s.to });
    expect(s.text).toMatch(/^Ø[\d.]+ instead of Ø30: clears clamp 1 by 0\.[5-6]\d mm\.$/);
    expect(errors(edited(job, 'op1', s.set))).toEqual([]);
    // the smallest Ø to 0.1 mm, then 1 mm less (0.5 mm on the radius)
    expect(errors(edited(job, 'op1', { diameter: s.to + 1 }))).toEqual([]);
    expect(errors(edited(job, 'op1', { diameter: s.to + 1.1 })).map((d) => d.code)).toContain('OBSTACLE');
  });

  it('a pocket no bigger than twice the tool has no room to get smaller: no suggestion', () => {
    // Ø7 with the Ø6 tool: it may only come down to Ø6, and only Ø5 would clear a clamp at X32.5
    const job = withOps('mill', [circle({ diameter: 7 })], { obstacles: [{ name: 'clamp 1', x0: 32.5, y0: 15, x1: 60, y1: 35, top: 5 }] });
    expect(suggest(job, first(job, 'OBSTACLE'))).toBeNull();
  });

  it('past the end of the X travel: a smaller pocket inside it', () => {
    const big: Partial<JobInput> = { stock: { kind: 'block', x: 320, y: 100, z: 15, top: 0 } };
    const job = withOps('mill', [circle({ cx: 290, diameter: 30 })], big);
    const s = suggest(job, first(job, 'OUT_OF_RANGE'))!;
    expect(s).toMatchObject({ field: 'diameter', from: 30 });
    expect(s.text).toMatch(/^Ø[\d.]+ instead of Ø30: stays inside the machine's travel\.$/);
    expect(errors(edited(job, 'op1', s.set))).toEqual([]);
  });

  it('a clamp over the centre: no smaller pocket clears it, so no suggestion', () => {
    const job = withOps('mill', [circle()], { obstacles: [{ name: 'clamp 1', x0: 25, y0: 20, x1: 35, y1: 30, top: 5 }] });
    expect(suggest(job, first(job, 'OBSTACLE'))).toBeNull();
  });
});

describe('suggest: mill_slot', () => {
  // along X at Y25 with the Ø6 tool, X10 to X50
  const slot = (patch: Partial<OperationInput> = {}): OperationInput => ({ type: 'mill_slot', tool: 1, x0: 10, y0: 25, x1: 50, y1: 25, zBottom: -2, ...patch }) as OperationInput;
  const clamp = { name: 'clamp 1', x0: 45, y0: 15, x1: 60, y1: 35, top: 5 };

  it('its end into a clamp: a shorter slot, with 0.5 mm to spare, the other end where it was', () => {
    const job = withOps('mill', [slot()], { obstacles: [clamp] });
    const s = suggest(job, first(job, 'OBSTACLE'))!;
    expect(s).toMatchObject({ opId: 'op1', field: 'x1', from: 50 });
    expect(s.set).toEqual({ x1: s.to, y1: 25 });
    expect(s.text).toMatch(/^Ends at X[\d.]+ Y25 instead of X50 Y25: clears clamp 1 by 0\.[5-6]\d mm\.$/);
    expect(errors(edited(job, 'op1', s.set))).toEqual([]);
    expect(errors(edited(job, 'op1', { x1: s.to + 0.6 })).map((d) => d.code)).toContain('OBSTACLE');
    expect(errors(edited(job, 'op1', { x1: s.to + 0.5 }))).toEqual([]);
  });

  it('a slant slot into a clamp at its start: the start comes along the slot', () => {
    // from (12, 12) to (40, 33): the clamp over the start
    const job = withOps('mill', [slot({ x0: 12, y0: 12, x1: 40, y1: 33 })], { obstacles: [{ ...clamp, x0: 0, y0: 0, x1: 12, y1: 12 }] });
    const s = suggest(job, first(job, 'OBSTACLE'))!;
    expect(s).toMatchObject({ field: 'x0', from: 12 });
    // still on the line through both ends
    expect((s.set.y0! - 12) * 28).toBeCloseTo((s.set.x0! - 12) * 21, 4);
    // the margin is 0.5 mm along the slot; the gap it says is the true one, at a slant to the clamp's corner
    expect(s.text).toMatch(/^Starts at X[\d.]+ Y[\d.]+ instead of X12 Y12: clears clamp 1 by 0\.[1-6]\d mm\.$/);
    expect(errors(edited(job, 'op1', s.set))).toEqual([]);
  });

  it('past the end of the X travel: a shorter slot inside it', () => {
    const big: Partial<JobInput> = { stock: { kind: 'block', x: 320, y: 100, z: 15, top: 0 } };
    const job = withOps('mill', [slot({ x0: 260, x1: 305 })], big);
    const s = suggest(job, first(job, 'OUT_OF_RANGE'))!;
    expect(s).toMatchObject({ field: 'x1', from: 305 });
    expect(s.text).toMatch(/^Ends at X[\d.]+ Y25 instead of X305 Y25: stays inside the machine's travel\.$/);
    expect(errors(edited(job, 'op1', s.set))).toEqual([]);
    expect(errors(edited(job, 'op1', { x1: s.to + 0.6 })).map((d) => d.code)).toContain('OUT_OF_RANGE');
  });

  it('a slot that would have to get shorter than the tool: no suggestion', () => {
    // 10 mm long; only an end at X14.5 or less clears a clamp at X17.5, leaving 4.5 mm, less than Ø6
    const job = withOps('mill', [slot({ x1: 20 })], { obstacles: [{ ...clamp, x0: 17.5 }] });
    expect(suggest(job, first(job, 'OBSTACLE'))).toBeNull();
    // the same clamp with room: a suggestion
    const long = withOps('mill', [slot({ x1: 30 })], { obstacles: [{ ...clamp, x0: 27.5 }] });
    expect(suggest(long, first(long, 'OBSTACLE'))).not.toBeNull();
  });
});

describe('suggest: what it leaves alone', () => {
  it('a job without errors: nothing to work out', () => {
    const job = EXAMPLES.mill();
    expect(errors(job)).toEqual([]);
    for (const d of analyze(job).diagnostics) expect(suggest(job, d)).toBeNull();
  });

  it('warnings, other codes and the lathe get no suggestion', () => {
    const lathe = EXAMPLES.lathe();
    expect(suggest(lathe, { severity: 'error', code: 'OBSTACLE', message: '', opId: lathe.operations[0]!.id })).toBeNull();
    const job = withOps('mill', [pocket()], { obstacles: [{ name: 'clamp 1', x0: 45, y0: 15, x1: 60, y1: 30, top: 5 }] });
    const d = first(job, 'OBSTACLE');
    expect(suggest(job, { ...d, severity: 'warning' })).toBeNull();
    expect(suggest(job, { ...d, code: 'HOLDER_OBSTACLE' })).toBeNull();
  });
});
