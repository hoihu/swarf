/**
 * What the part will measure: the lathe readout of the final material model, against the sizes
 * the golden parts' operations ask for. Sharp shoulders come out within the model's resolution;
 * where a chamfer or radius meets a diameter the turning tool's nose radius (0.4 mm, not modelled)
 * moves the end of the blend, so those Zs get the chamfer's nominal end and a looser tolerance.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyze, measureLathe, openJobFile, type LatheMaterial, type LatheStep } from '../src/index.ts';
import { withOps } from './support/fixtures.ts';

const RES = 0.05; // a slice
const BLEND = 0.5; // nose radius 0.4 plus a slice

/** [Ø, from Z, to Z], a Z given as [nominal, tolerance] where a blend ends it. */
type Z = number | [number, number];
type Cyl = [number, Z, Z];

interface Part {
  name: string;
  length: number;
  outside: Cyl[];
  bore?: Cyl[];
  /** How many chamfers, radii or tapers lie between the diameters. */
  blends: number;
}

const PARTS: Part[] = [
  {
    name: 'stepped-shaft',
    length: 45,
    outside: [
      [7.85, [-1, BLEND], -12.5], // C1 on the face; the M8 major Ø (thread flanks not modelled)
      [6.4, -12.5, -15], // the groove the thread runs out in
      [12, [-15.5, BLEND], -28],
      [16, [-28.5, BLEND], -40],
      [20, -40, -45], // bar Ø up to the part-off
    ],
    blends: 3,
  },
  { name: 'bushing', length: 20, outside: [[25, [-0.8, BLEND], -20]], bore: [[14, 0, -20]], blends: 1 },
  {
    name: 'handle',
    length: 62,
    outside: [
      [16, [-5, BLEND], [-20, BLEND]], // R5 on the face; the taper starts at Z-20
      [18, [-50, 1], [-58 + 1, BLEND]], // the taper from Ø16 ends in R3; R1 into the shoulder
      [20, -58, -62],
    ],
    blends: 3,
  },
  {
    name: 'grooved-pin',
    length: 30,
    outside: [
      [12, [-1, BLEND], -24],
      [10, -24, -26],
      [12, -26, -30],
    ],
    blends: 1,
  },
];

const read = (name: string) => openJobFile(readFileSync(new URL(`parts/${name}.json`, import.meta.url), 'utf8'));

function expectCylinders(steps: LatheStep[], want: Cyl[]) {
  const cyl = steps.filter((s) => s.kind === 'cylinder');
  expect(cyl.map((s) => s.d)).toEqual(want.map(([d]) => expect.closeTo(d, 2)));
  cyl.forEach((s, i) => {
    const [d, from, to] = want[i]!;
    for (const [got, z] of [[s.zFrom, from], [s.zTo, to]] as const) {
      const [nominal, tol] = typeof z === 'number' ? [z, RES] : z;
      expect(Math.abs(got - nominal), `Ø${d}: Z${got} for Z${nominal}`).toBeLessThanOrEqual(tol + 1e-6);
    }
    expect(s.length).toBeCloseTo(s.zFrom - s.zTo, 6);
  });
}

describe.each(PARTS)('what $name will measure', (part) => {
  const m = measureLathe(analyze(read(part.name)).material as LatheMaterial);

  it('is parted off at its length, from the face', () => {
    expect(m.partedOff).toBe(true);
    expect(m.faceZ).toBeCloseTo(0, 6);
    expect(Math.abs(m.length - part.length)).toBeLessThanOrEqual(RES);
  });

  it('lists the diameters the operations ask for, blends as one entry each', () => {
    expectCylinders(m.outside, part.outside);
    expect(m.outside.filter((s) => s.kind === 'blend')).toHaveLength(part.blends);
    expectCylinders(m.bore, part.bore ?? []);
  });

  it('runs from the face to the back face without gaps', () => {
    const all = m.outside;
    expect(all[0]!.zFrom).toBeCloseTo(m.faceZ, 6);
    expect(all.at(-1)!.zTo).toBeCloseTo(m.backZ, 6);
    for (let i = 1; i < all.length; i++) expect(all[i]!.zFrom).toBeCloseTo(all[i - 1]!.zTo, 6);
  });

  it('states its resolution', () => {
    expect(m.resolution).toBe(RES);
    expect(m.note).toMatch(/0\.05 mm/);
    expect(m.note).toMatch(/nose radius/);
  });
});

describe('an unmachined bar', () => {
  it('measures the stock: its Ø, from the raw face to the chuck', () => {
    const job = withOps('lathe', []);
    const bar = job.stock as Extract<typeof job.stock, { kind: 'bar' }>;
    const m = measureLathe(analyze(job).material as LatheMaterial);
    expect(m.partedOff).toBe(false);
    expect(m.faceZ).toBeCloseTo(bar.front, 6);
    expect(m.backZ).toBeCloseTo(bar.front - bar.stickout, 6);
    expect(m.length).toBeCloseTo(bar.stickout, 6);
    expect(m.outside).toEqual([{ kind: 'cylinder', d: bar.diameter, zFrom: m.faceZ, zTo: m.backZ, length: m.length }]);
    expect(m.bore).toEqual([]);
  });
});
