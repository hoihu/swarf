/**
 * The part contract: diameters the user stated, held against the final lathe material model.
 * A diameter that is off is an error and blocks the G-code like any other check error.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Job, analyze, openJobFile, runnable, type Diagnostic } from '../src/index.ts';
import { withOps } from './support/fixtures.ts';

const pin = () => openJobFile(readFileSync(new URL('parts/grooved-pin.json', import.meta.url), 'utf8'));
const withIntent = (job: Job, intent: unknown[]) => Job.parse({ ...job, intent });
const intentOf = (d: Diagnostic[]) => d.filter((x) => x.code.startsWith('INTENT_'));
const turnTo = (job: Job, diameter: number) =>
  Job.parse({ ...job, operations: job.operations.map((o) => (o.type === 'lathe_turn' ? { ...o, diameter } : o)) });

describe('a diameter in the contract', () => {
  const stated = [{ id: 'pin', kind: 'diameter', at: -10, value: 12, source: 'pin Ø12' }];

  it('holds on the golden pin: no INTENT_OFF, and G-code comes out', () => {
    const job = withIntent(pin(), stated);
    const a = analyze(job);
    expect(intentOf(a.diagnostics)).toEqual([]);
    expect(runnable(job, a).ok).toBe(true);
  });

  it('turns red when an edit makes it Ø11, and then there is no G-code', () => {
    const job = turnTo(withIntent(pin(), stated), 11);
    const a = analyze(job);
    const off = intentOf(a.diagnostics);
    expect(off).toMatchObject([{ severity: 'error', code: 'INTENT_OFF' }]);
    expect(off[0]!.message).toMatch(/Ø12/);
    expect(off[0]!.message).toMatch(/Ø11/);
    const r = runnable(job, a);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors.map((e) => e.code)).toContain('INTENT_OFF');
    expect(runnable(job, a, { fromSegment: 1 }).ok).toBe(false);
  });

  it('keeps to its tolerance', () => {
    const job = turnTo(pin(), 11.8);
    expect(intentOf(analyze(withIntent(job, [{ kind: 'diameter', at: -10, value: 12, tol: 0.3 }])).diagnostics)).toEqual([]);
    expect(intentOf(analyze(withIntent(job, [{ kind: 'diameter', at: -10, value: 12, tol: 0.1 }])).diagnostics)).toMatchObject([{ code: 'INTENT_OFF' }]);
  });

  it('is a note where the model has no material, or on a mill job', () => {
    const lathe = analyze(withIntent(pin(), [{ kind: 'diameter', at: 5, value: 12 }]));
    expect(intentOf(lathe.diagnostics)).toMatchObject([{ severity: 'note', code: 'INTENT_UNMEASURED' }]);
    const mill = withOps('mill', [], { intent: [{ kind: 'diameter', at: 0, value: 12 }] } as never);
    expect(intentOf(analyze(mill).diagnostics)).toMatchObject([{ severity: 'note', code: 'INTENT_UNMEASURED' }]);
  });

  it('leaves a job without a contract as it was', () => {
    const job = pin();
    expect(job.intent).toEqual([]);
    const without = analyze(job);
    expect(intentOf(without.diagnostics)).toEqual([]);
    expect(runnable(job, without).ok).toBe(true);
  });
});
