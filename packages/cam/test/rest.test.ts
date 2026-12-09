/**
 * What is still left inside a pocket after the operation: the corners a round cutter cannot reach,
 * read from the height map, for a smaller tool to take later (rest machining, G10).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { MILL_TOOLS, Operation, analyze, leftAfter, openJobFile, withIds, type OperationInput } from '../src/index.ts';
import { withOps } from './support/fixtures.ts';

const face: OperationInput = { type: 'mill_face', tool: 2, z: 0 };
const small = { id: 7, name: 'Endmill Ø2 carbide', type: 'endmill' as const, diameter: 2, flutes: 2, fluteLength: 8, centerCutting: true };
const tools = [...MILL_TOOLS, small];
const pocket = (tool: number): OperationInput => ({ id: 'p', type: 'mill_pocket_rect', tool, x: 20, y: 10, w: 40, h: 30, zBottom: -5, zTop: 0 });
const left = (ops: OperationInput[], id = 'p', patch = {}) => {
  const job = withOps('mill', ops, { tools, ...patch });
  return leftAfter(job, analyze(job), id);
};

describe('what is left after a pocket', () => {
  it('a Ø10 end mill leaves the four corner fillets, full depth', () => {
    const r = left([face, pocket(2)])!;
    const want = 4 * (25 - (Math.PI * 25) / 4); // ≈ 21.5 mm²
    expect(r.area).toBeGreaterThan(want * 0.7);
    expect(r.area).toBeLessThan(want * 1.2);
    expect(r.height).toBeCloseTo(5, 1);
    // the corners span the whole pocket
    expect(r.box.x0).toBeLessThan(21);
    expect(r.box.x1).toBeGreaterThan(59);
    expect(r.box.y0).toBeLessThan(11);
    expect(r.box.y1).toBeGreaterThan(39);
  });

  it('a Ø2 end mill leaves next to nothing', () => {
    const r = left([face, pocket(7)]);
    expect(r?.area ?? 0).toBeLessThanOrEqual(0.86 + 0.3);
  });

  it('after a big tool, the small one takes the corners: nothing left after it', () => {
    expect(left([face, pocket(2), { ...pocket(7), id: 'q' }], 'q')?.area ?? 0).toBeLessThanOrEqual(1.2);
  });

  it('a circular pocket leaves nothing', () => {
    expect(left([face, { id: 'p', type: 'mill_pocket_circle', tool: 2, cx: 40, cy: 25, diameter: 24, zBottom: -4, zTop: 0 }])).toBeNull();
  });

  it('an island is not part of the pocket: nothing counted on it', () => {
    const square = (x: number, y: number, s: number): [number, number][] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
    const plate = { id: 's1', name: 'plate.dxf', at: { x: 20, y: 10 }, paths: [{ closed: true, pts: square(0, 0, 40) }, { closed: true, pts: square(15, 15, 10) }] };
    const r = left([face, { id: 'p', type: 'mill_pocket', tool: 1, shape: 's1', zBottom: -3, zTop: 0 }], 'p', { shapes: [plate], stock: { kind: 'block', x: 80, y: 60, z: 15, top: 0.5 } })!;
    // the island (X35..45 Y25..35) stands at full height but is not counted; the corners are
    for (const c of r.cells) {
      const [x, y] = [(c % r.nx + 0.5) * r.cell, (Math.floor(c / r.nx) + 0.5) * r.cell];
      expect(x > 34 && x < 46 && y > 24 && y < 36, `${x}, ${y}`).toBe(false);
    }
    expect(r.height).toBeCloseTo(3, 1);
  });

  it('is a pure read, and says nothing for other operations or round stock', () => {
    const job = withOps('mill', [face, pocket(2)], { tools });
    const a = analyze(job);
    const before = Float32Array.from((a.material as { h: Float32Array }).h);
    leftAfter(job, a, 'p');
    expect((a.material as { h: Float32Array }).h).toEqual(before);
    expect(leftAfter(job, a, withIds(job.operations)[0]!.id!)).toBeNull(); // the facing
    const shaft = openJobFile(readFileSync(new URL('parts/mill/shaft-keyway.json', import.meta.url), 'utf8'));
    const rj = { ...shaft, operations: [Operation.parse({ id: 'p', type: 'mill_pocket_rect', tool: 2, x: 30, y: -5, w: 16, h: 10, zBottom: 7, a: 0 })] };
    expect(analyze(rj).material).not.toBeNull();
    expect(leftAfter(rj, analyze(rj), 'p')).toBeNull();
  });
});
