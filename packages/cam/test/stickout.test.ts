/**
 * A typed stick-out on a mill tool (S7d): how far the tip stands out of the holder. The holder
 * and the spindle nose start there instead of at the end of the flutes; with the holder's size
 * unknown, ROTARY_NEAR_CHUCK places the guessed nut there; less than the setup sheet asks for is
 * STICKOUT_SHORT. Absent: nothing changes.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES, Job, analyze, openJobFile, setupSheet } from '../src/index.ts';

const pin = () => openJobFile(readFileSync(new URL('parts/mill/cross-drilled-pin.json', import.meta.url), 'utf8'));
const codes = (job: Job, code: string) => analyze(job).diagnostics.filter((d) => d.code === code);

describe('ROTARY_NEAR_CHUCK with a typed stick-out', () => {
  /** The pin's Ø5 drill (T3, to Z-7) at X6, a few mm from the jaws of the Ø60 chuck; no holder size. */
  const near = (stickOut?: number) => {
    const job = pin();
    job.operations = [{ ...(job.operations[1] as Extract<Job['operations'][number], { type: 'mill_drill' }>), id: 'near', points: [{ x: 6, y: 0 }] }];
    if (stickOut !== undefined) job.tools[0]!.stickOut = stickOut;
    return codes(job, 'ROTARY_NEAR_CHUCK');
  };

  it('none typed: warns as before', () => {
    expect(near().map((d) => d.severity)).toEqual(['warning']);
  });

  it('out far enough that the nut stays above the chuck\'s top (Z+30) at the bottom of the hole: no warning', () => {
    expect(near(40)).toEqual([]);
  });

  it('too short: the nut comes below the chuck\'s top, the warning stays', () => {
    const d = near(30);
    expect(d.map((x) => x.severity)).toEqual(['warning']);
    expect(d[0]!.message).toMatch(/30 mm above the tip/);
  });
});

describe('the holder measured from the typed stick-out', () => {
  /** The example plate, a pocket to `zBottom` with T1 (Ø6, 15 mm of flutes) in a Ø20 holder; a vise jaw up to Z+5 behind it, or none. */
  function vise(zBottom: number, tool: { stickOut?: number; fluteLength?: number }, jaw = true): Job {
    const base = EXAMPLES.mill();
    return Job.parse({
      ...base,
      tools: base.tools.map((t) => (t.id === 1 ? { ...t, ...tool, holder: { diameter: 20, length: 30 } } : t)),
      operations: [{ id: 'op2', type: 'mill_pocket_rect', tool: 1, x: 20, y: 30, w: 40, h: 16, zBottom, zTop: 0 }],
      obstacles: jaw ? [{ name: 'moving jaw', x0: -5, y0: 50, x1: 85, y1: 60, top: 5 }] : [],
    });
  }

  it('HOLDER_OBSTACLE: the flutes would put the holder into the jaw, the stick-out keeps it above', () => {
    expect(codes(vise(-12, {}), 'HOLDER_OBSTACLE').length).toBe(1);
    expect(codes(vise(-12, { stickOut: 20 }), 'HOLDER_OBSTACLE')).toEqual([]);
  });

  it('HOLDER_OBSTACLE: the flutes would keep the holder above, the stick-out is shorter', () => {
    expect(codes(vise(-4, {}), 'HOLDER_OBSTACLE')).toEqual([]);
    const d = codes(vise(-4, { stickOut: 5 }), 'HOLDER_OBSTACLE');
    expect(d.length).toBe(1);
    expect(d[0]!.message).toMatch(/from 5 mm above the tip/);
  });

  it('HOLDER_CLEARANCE both ways', () => {
    expect(codes(vise(-12, { fluteLength: 10 }, false), 'HOLDER_CLEARANCE').length).toBe(1);
    expect(codes(vise(-12, { fluteLength: 10, stickOut: 15 }, false), 'HOLDER_CLEARANCE')).toEqual([]);
    expect(codes(vise(-12, {}, false), 'HOLDER_CLEARANCE')).toEqual([]);
    expect(codes(vise(-12, { stickOut: 10 }, false), 'HOLDER_CLEARANCE').length).toBe(1);
  });
});

describe('STICKOUT_SHORT: less out of the holder than the setup sheet asks for', () => {
  /** The pin: the sheet asks for 39 mm of the drill (T3), to clear the Ø60 chuck from Z-7. */
  const withDrill = (stickOut?: number) => {
    const job = pin();
    if (stickOut !== undefined) job.tools[0]!.stickOut = stickOut;
    return job;
  };

  it('fires below the needed length, naming the tool and both lengths; the sheet says it', () => {
    const job = withDrill(20);
    const d = codes(job, 'STICKOUT_SHORT');
    expect(d.map((x) => [x.severity, x.opId])).toEqual([['warning', undefined]]);
    expect(d[0]!.message).toMatch(/T3/);
    expect(d[0]!.message).toMatch(/20 mm/);
    expect(d[0]!.message).toMatch(/39 mm/);
    expect(setupSheet(job, analyze(job)).tools.find((t) => t.id === 3)!.reach).toBe('goes to Z-7: at least 39 mm out of the holder; you gave 20 mm');
  });

  it('not at or above it, and the sheet is as before', () => {
    for (const s of [39, 50, undefined]) {
      const job = withDrill(s);
      expect(codes(job, 'STICKOUT_SHORT')).toEqual([]);
      expect(setupSheet(job, analyze(job)).tools.find((t) => t.id === 3)!.reach).toBe('goes to Z-7: at least 39 mm out of the holder');
    }
  });
});
