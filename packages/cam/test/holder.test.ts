/**
 * The tool holder and the spindle nose (optional): checked above the cutter against the clamps
 * (HOLDER_OBSTACLE, an error), the rotary's chuck (the same) and the material (HOLDER_CLEARANCE,
 * a warning). Absent: nothing changes.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES, Job, analyze, emit, openJobFile } from '../src/index.ts';

const NEW = ['HOLDER_OBSTACLE', 'HOLDER_CLEARANCE'];
const found = (job: Job) => analyze(job).diagnostics.filter((d) => NEW.includes(d.code));

/** The example plate in a vise: the moving jaw along its back side (Y50…60, top Z+5), one pocket near it with T1 (Ø6, 15 mm of flutes). */
function vise(zBottom: number, o: { holder?: { diameter: number; length: number }; nose?: number } = {}): Job {
  const base = EXAMPLES.mill();
  return Job.parse({
    ...base,
    machine: { ...base.machine, ...(o.nose && { spindleNose: { diameter: o.nose } }) },
    tools: base.tools.map((t) => (t.id === 1 && o.holder ? { ...t, holder: o.holder } : t)),
    operations: [{ id: 'op2', type: 'mill_pocket_rect', tool: 1, x: 20, y: 30, w: 40, h: 16, zBottom, zTop: 0 }],
    obstacles: [{ name: 'moving jaw', x0: -5, y0: 50, x1: 85, y1: 60, top: 5 }],
  });
}

describe('tool holder and spindle nose', () => {
  it('a deep pocket next to a tall jaw: the cutter clears it, the holder does not', () => {
    const holder = { diameter: 20, length: 30 };
    // today's check: the Ø6 cutter stays 4 mm from the jaw, at any depth
    expect(analyze(vise(-12)).diagnostics.filter((d) => d.code === 'OBSTACLE')).toEqual([]);
    // the Ø20 holder starts 15 mm above the tip: at Z-12 it is at Z+3, under the jaw's top, and reaches over it
    const deep = found(vise(-12, { holder }));
    expect(deep.map((d) => [d.code, d.severity])).toEqual([['HOLDER_OBSTACLE', 'error']]);
    expect(deep[0]!.message).toMatch(/T1's holder \(Ø20, from 15 mm above the tip\) runs into moving jaw/);
    // shallow: the holder stays above the jaw
    expect(found(vise(-4, { holder }))).toEqual([]);
  });

  it('the spindle nose alone, from the end of the flutes when there is no holder', () => {
    expect(found(vise(-12, { nose: 40 })).map((d) => d.code)).toEqual(['HOLDER_OBSTACLE']);
    expect(found(vise(-12, { nose: 40 }))[0]!.message).toMatch(/^The spindle nose \(Ø40/);
    expect(found(vise(-4, { nose: 40 }))).toEqual([]);
    // with a holder the nose starts at its top: 15 + 30 mm up, clear
    expect(found(vise(-12, { holder: { diameter: 8, length: 30 }, nose: 40 }))).toEqual([]);
  });

  it('the holder dips into the material over the part, no clamp near: a warning', () => {
    const base = vise(-12, { holder: { diameter: 20, length: 30 } });
    const short = Job.parse({ ...base, obstacles: [], tools: base.tools.map((t) => (t.id === 1 ? { ...t, fluteLength: 10 } : t)) });
    const d = found(short);
    expect(d.map((x) => [x.code, x.severity])).toEqual([['HOLDER_CLEARANCE', 'warning']]);
    expect(d[0]!.opId).toBe('op2');
    // a holder no wider than the cutter rides in the cutter's own slot
    const slim = Job.parse({ ...short, tools: short.tools.map((t) => (t.id === 1 ? { ...t, holder: { diameter: 6, length: 30 } } : t)) });
    expect(found(slim)).toEqual([]);
  });

  it('no holder and no nose: no new finding, the same G-code', () => {
    const a = vise(-12);
    expect(found(a)).toEqual([]);
    expect(found(EXAMPLES.mill())).toEqual([]);
    // a holder only adds a check: the program is the same
    const held = vise(-4, { holder: { diameter: 20, length: 30 }, nose: 40 });
    expect(emit(held, analyze(held).program).text).toBe(emit(vise(-4), analyze(vise(-4)).program).text);
  });

  it('rotary: the holder against the rotary chuck', () => {
    const pin = openJobFile(readFileSync(new URL('parts/mill/cross-drilled-pin.json', import.meta.url), 'utf8'));
    const at = (x: number) =>
      Job.parse({
        ...pin,
        tools: pin.tools.map((t) => (t.id === 3 ? { ...t, fluteLength: 20, holder: { diameter: 30, length: 40 } } : t)),
        operations: pin.operations.map((o) => ({ ...o, points: [{ x, y: 0 }] })),
      });
    // Ø30 holder 13 mm over the axis at X8: it reaches over the chuck (Ø60, up to X0)
    expect(found(at(8)).map((d) => d.code)).toEqual(['HOLDER_OBSTACLE']);
    expect(found(at(8))[0]!.message).toMatch(/rotary's chuck/);
    expect(found(at(25))).toEqual([]);
  });
});
