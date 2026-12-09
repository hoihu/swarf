/**
 * What a mill part will measure: the readout of the final height map (top, pockets and steps,
 * an outline cut through), against the sizes the operations ask for, to within a cell.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyze, measureMill, openJobFile, type OperationInput } from '../src/index.ts';
import { withOps } from './support/fixtures.ts';

const face: OperationInput = { type: 'mill_face', tool: 2, z: 0 };
const read = (name: string) => openJobFile(readFileSync(new URL(`parts/mill/${name}.json`, import.meta.url), 'utf8'));
const measure = (ops: OperationInput[]) => measureMill(analyze(withOps('mill', ops)).material)!;
const near = (got: number, want: number, tol: number) => expect(Math.abs(got - want), `${got} for ${want}`).toBeLessThanOrEqual(tol + 1e-6);

describe('what a mill part will measure', () => {
  it('a 40 × 30 pocket 5 deep in a faced block', () => {
    const m = measure([face, { type: 'mill_pocket_rect', tool: 1, x: 20, y: 10, w: 40, h: 30, zBottom: -5, zTop: 0 }]);
    expect(m.top).toEqual({ z: 0, faced: true });
    expect(m.outline).toBeNull();
    expect(m.levels).toHaveLength(1);
    const [p] = m.levels;
    expect(p!.round).toBe(false);
    near(p!.depth, 5, m.cell);
    near(p!.w, 40, m.cell);
    near(p!.l, 30, m.cell);
    near(p!.x, 40, m.cell);
    near(p!.y, 25, m.cell);
    expect(m.note).toMatch(new RegExp(`±${+m.cell.toFixed(2)} mm`));
  });

  it('a round pocket reads as its Ø', () => {
    const m = measure([face, { type: 'mill_pocket_circle', tool: 1, cx: 40, cy: 25, diameter: 20, zBottom: -2, zTop: 0 }]);
    expect(m.levels).toHaveLength(1);
    expect(m.levels[0]!.round).toBe(true);
    near(m.levels[0]!.w, 20, m.cell);
    near(m.levels[0]!.depth, 2, m.cell);
  });

  it('a step in a pocket gives both levels, shallow first', () => {
    const m = measure([
      face,
      { type: 'mill_pocket_rect', tool: 1, x: 10, y: 10, w: 50, h: 30, zBottom: -2, zTop: 0 },
      { type: 'mill_pocket_rect', tool: 1, x: 40, y: 15, w: 15, h: 20, zBottom: -6, zTop: -2 },
    ]);
    expect(m.levels.map((l) => l.depth)).toEqual([expect.closeTo(2, 2), expect.closeTo(6, 2)]);
    near(m.levels[0]!.w, 50, m.cell);
    near(m.levels[1]!.w, 15, m.cell);
    near(m.levels[1]!.l, 20, m.cell);
  });

  it('a faced top reads at its Z; an untouched block is just the raw top', () => {
    expect(measure([{ ...face, z: -0.2 } as OperationInput])).toMatchObject({ top: { z: -0.2, faced: true }, levels: [], outline: null });
    expect(measure([])).toMatchObject({ top: { z: 0.5, faced: false }, levels: [], outline: null });
  });

  it('the bracket: cut out 50 × 30 on tabs, four Ø5 holes through', () => {
    const m = measureMill(analyze(read('bracket')).material)!;
    near(m.outline!.w, 50, m.cell);
    near(m.outline!.l, 30, m.cell);
    const holes = m.levels.filter((l) => l.through);
    expect(holes).toHaveLength(4);
    for (const h of holes) {
      expect(h.round).toBe(true);
      near(h.w, 5, m.cell);
    }
  });

  it('the pocket round a boss: the pocket 3 deep, its outer size', () => {
    const m = measureMill(analyze(read('pocket-island')).material)!;
    expect(m.top.z).toBe(0);
    expect(m.levels).toHaveLength(1);
    near(m.levels[0]!.depth, 3, m.cell);
    expect(m.levels[0]!.round).toBe(false);
  });

  it('says nothing for round stock or a lathe', () => {
    expect(measureMill(analyze(read('cross-drilled-pin')).material)).toBeNull();
    expect(measureMill(analyze(withOps('lathe', [])).material)).toBeNull();
  });
});

describe('what it leaves out', () => {
  it('the ledge a thread mill leaves at the end of the thread: only the core hole', () => {
    const m = measureMill(analyze(read('tapped-block')).material)!;
    expect(m.levels).toHaveLength(1);
    expect(m.levels[0]!.round).toBe(true);
    near(m.levels[0]!.w, 6.8, m.cell);
    near(m.levels[0]!.depth, 13, m.cell);
  });
});
