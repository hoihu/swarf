import { describe, expect, it } from 'vitest';
import { withOps } from './support/fixtures.ts';
import { MillMaterial, Tool, analyze, type OperationInput } from '../src/index.ts';

// a 60 × 40 block, top at Z0: a 0.2 mm grid
const stock = { kind: 'block' as const, x: 60, y: 40, z: 15, top: 0 };
const flat10 = { id: 1, name: 'Flat Ø10', type: 'endmill' as const, diameter: 10, flutes: 3, fluteLength: 22, centerCutting: true };
const bull10 = { ...flat10, id: 2, name: 'Bull Ø10 R2', cornerRadius: 2 };
const ball6 = { id: 3, name: 'Ball Ø6', type: 'endmill' as const, diameter: 6, flutes: 2, fluteLength: 15, centerCutting: true, cornerRadius: 3 };
const job = (ops: OperationInput[]) => withOps('mill', ops, { stock, tools: [flat10, bull10, ball6] });
const height = (a: ReturnType<typeof analyze>, x: number, y: number) => {
  const m = a.material as MillMaterial;
  expect(m.cell).toBeCloseTo(0.2, 9);
  return m.h[Math.floor(y / m.cell) * m.nx + Math.floor(x / m.cell)]!;
};
const errors = (a: ReturnType<typeof analyze>) => a.diagnostics.filter((d) => d.severity === 'error');

describe('corner radius on an end mill', () => {
  // the pocket's wall at X10; the last pass runs with the tool's centre at X15
  const pocket = (tool: number): OperationInput => ({ type: 'mill_pocket_rect', tool, x: 10, y: 10, w: 40, h: 20, zBottom: -4, zTop: 0, stepDown: 2 });

  it('a bull nose pocket keeps the radius where its floor meets the wall', () => {
    const a = analyze(job([pocket(2)]));
    expect(errors(a)).toEqual([]);
    expect(a.diagnostics.map((d) => [d.code, d.severity])).toEqual([['CORNER_RADIUS', 'note']]);
    // cell centres 0.1 and 2.1 mm in from the wall, half way along it
    const atWall = height(a, 10.1, 20.1);
    const in2 = height(a, 12.1, 20.1);
    expect(in2).toBeCloseTo(-4, 2);
    // the R2 at 0.1 mm from the wall: 2 − √(4 − 1.9²) ≈ 1.38 above the floor
    expect(atWall + 4).toBeGreaterThan(1.2);
    expect(atWall + 4).toBeLessThan(1.5);
  });

  it('a flat end mill leaves the same pocket square, as before', () => {
    const a = analyze(job([pocket(1)]));
    expect(a.diagnostics).toEqual([]);
    expect(height(a, 10.1, 20.1)).toBeCloseTo(-4, 2);
    expect(height(a, 12.1, 20.1)).toBeCloseTo(-4, 2);
  });

  it('a ball end mill slot is round at the bottom', () => {
    const a = analyze(job([{ type: 'mill_slot', tool: 3, x0: 10, y0: 20.1, x1: 40, y1: 20.1, zBottom: -3, zTop: 0, stepDown: 1.5 }]));
    expect(errors(a)).toEqual([]);
    expect(height(a, 25.1, 20.1)).toBeCloseTo(-3, 2);
    // 2 mm off the centre line: 3 − √(9 − 4) higher
    const up = 3 - Math.sqrt(5);
    expect(height(a, 25.1, 22.1) + 3).toBeCloseTo(up, 1);
    expect(height(a, 25.1, 18.1) + 3).toBeCloseTo(up, 1);
  });

  it('the schema takes 0 up to half the diameter, on end mills only', () => {
    expect(Tool.safeParse({ ...flat10, cornerRadius: 5 }).success).toBe(true);
    expect(Tool.safeParse({ ...flat10, cornerRadius: 0 }).success).toBe(true);
    expect(Tool.safeParse({ ...flat10, cornerRadius: 5.01 }).success).toBe(false);
    expect(Tool.safeParse({ ...flat10, cornerRadius: -0.1 }).success).toBe(false);
    expect(Tool.safeParse({ id: 4, name: 'Drill', type: 'drill', diameter: 5, cornerRadius: 1 }).success).toBe(false);
  });
});
