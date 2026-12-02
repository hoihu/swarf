/**
 * The part as every angle left it (A9): material is carried between index groups, so the checks
 * and the preview see, at one angle, what the cuts at the others took off. Two holes at 0° and
 * 180° meet; a pocket at 90° over a flat cut at 0° finds it; a job at one angle has the same
 * material as before, cell by cell; and the hex golden stays quick.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Job, Operation, RotaryMaterial, analyze, simulate, openJobFile } from '../src/index.ts';

type Op = Job['operations'][number];
const op = (o: object): Op => Operation.parse(o);
const errors = (d: { severity: string; code: string }[]) => d.filter((x) => x.severity === 'error').map((x) => x.code);
/** The Ø20 bar of the hex golden, 30 out of the jaws, with its Ø10 endmill and a Ø5 drill. */
const bar = (...ops: object[]): Job => {
  const job = openJobFile(readFileSync(new URL('parts/mill/hex-flats.json', import.meta.url), 'utf8'));
  return { ...job, tools: [...job.tools, { id: 3, name: 'Drill Ø5 HSS', type: 'drill', diameter: 5, fluteLength: 40 }], operations: ops.map(op) };
};
const drill = (id: string, a: number, zBottom: number) => ({ id, type: 'mill_drill', tool: 3, points: [{ x: 20, y: 0 }], zBottom, peck: 3, a });
/** The material just before operation `opId`'s first move. */
const before = (job: Job, opId: string) => {
  const a = analyze(job);
  const at = a.program.segments.findIndex((s) => s.opId === opId);
  const upTo = a.program.segments.slice(0, at).reduce((n, s) => n + s.moves.length, 0);
  return simulate(job, a.program, upTo).material as RotaryMaterial;
};

describe('two holes, at 0° and 180°', () => {
  it('drilled through from 0°, the hole is air at 180° before that side is touched', () => {
    const job = bar(drill('d0', 0, -11), drill('d180', 180, 5));
    expect(errors(analyze(job).diagnostics)).toEqual([]);
    const m = before(job, 'd180');
    expect(m.topAt(20, 0, 180)).toBeLessThan(-9.9);
    // beside the hole the bar is whole
    expect(m.topAt(20, 4, 180)).toBeCloseTo(Math.sqrt(100 - 4.1 ** 2), 1);
  });

  it('each just past the axis: they meet, a hole right through', () => {
    const job = bar(drill('d0', 0, -1), drill('d180', 180, -1));
    const a = analyze(job);
    expect(errors(a.diagnostics)).toEqual([]);
    const m = a.material as RotaryMaterial;
    for (const at of [0, 180, 90]) expect(m.topAt(20, 0, at)).toBeLessThan(at === 90 ? 10 : -9.9);
  });
});

describe('a pocket at 90° over a flat cut at 0°', () => {
  const job = bar(
    { id: 'flat', type: 'mill_face', tool: 2, z: 4, x0: 5, x1: 30 },
    { id: 'pocket', type: 'mill_pocket_rect', tool: 2, x: 12, y: -1, w: 12, h: 12, zBottom: 2, a: 90 },
  );
  it('starts from the flat: at 90° the top of the part above Z4 at 0° is gone', () => {
    expect(errors(analyze(job).diagnostics)).toEqual([]);
    const m = before(job, 'pocket');
    // +A turns the top to the back: at 90° what was above Z4 is past Y4
    expect(m.topAt(18, 7, 90)).toBeLessThan(-9.9);
    expect(m.topAt(18, 3, 90)).toBeCloseTo(Math.sqrt(100 - 3.1 ** 2), 1);
    // the front (the bottom at 0°) is untouched, and so is the bar before the flat
    expect(m.topAt(18, -7, 90)).toBeCloseTo(Math.sqrt(100 - 6.9 ** 2), 1);
    expect(m.topAt(2, 7, 90)).toBeCloseTo(Math.sqrt(100 - 7.1 ** 2), 1);
  });
});

/** FNV-1a over the bytes of a height map. */
const hash = (h: Float32Array) => {
  let x = 0x811c9dc5;
  for (const b of new Uint8Array(h.buffer, h.byteOffset, h.byteLength)) x = Math.imul(x ^ b, 0x01000193) >>> 0;
  return x;
};

describe('a job at one angle', () => {
  it('leaves the same material as before material was carried, cell by cell', () => {
    const job = bar({ id: 'flat', type: 'mill_face', tool: 2, z: 7, x0: 5, x1: 30, a: 90 }, drill('d', 90, -3));
    const m = analyze(job).material as RotaryMaterial;
    expect(hash(m.at(90).h)).toBe(3881484337);
  });
});

describe('the hex golden', () => {
  it('six angles carried, in well under the test timeout', () => {
    const job = openJobFile(readFileSync(new URL('parts/mill/hex-flats.json', import.meta.url), 'utf8'));
    const t = performance.now();
    analyze(job);
    expect(performance.now() - t).toBeLessThan(1500);
  });
});
