/**
 * What is still left inside a pocket after the operation: the corners a round cutter cannot reach,
 * read from the height map, for a smaller tool to take later (rest machining, G10).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Job, MILL_TOOLS, Operation, analyze, leftAfter, moveLength, openJobFile, plannedSeconds, runnable, samplePath, walk, withIds, type OperationInput } from '../src/index.ts';
import { withOps } from './support/fixtures.ts';

const face: OperationInput = { type: 'mill_face', tool: 2, z: 0 };
const small = { id: 7, name: 'Endmill Ø2 carbide', type: 'endmill' as const, diameter: 2, flutes: 2, fluteLength: 8, centerCutting: true };
const tools = [...MILL_TOOLS, small];
const pocket = (tool: number): Extract<OperationInput, { type: 'mill_pocket_rect' }> => ({ id: 'p', type: 'mill_pocket_rect', tool, x: 20, y: 10, w: 40, h: 30, zBottom: -5, zTop: 0 });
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

describe('rest machining: a pocket that cuts only what is left (rest: true)', () => {
  const four = { id: 8, name: 'Endmill Ø4 carbide', type: 'endmill' as const, diameter: 4, flutes: 2, fluteLength: 12, centerCutting: true };
  const job = (ops: OperationInput[], patch = {}) => withOps('mill', ops, { tools: [...tools, four], ...patch });
  const segOf = (a: ReturnType<typeof analyze>, id: string) => a.program.segments.find((s) => s.opId === id)!;
  /** Where each move of an operation starts, with the move. */
  const movesOf = (a: ReturnType<typeof analyze>, id: string) => [...walk(a.program)].filter((w) => a.program.segments[w.seg]!.opId === id);
  const cutLength = (a: ReturnType<typeof analyze>, id: string) => movesOf(a, id).reduce((n, w) => n + (w.move.type === 'rapid' ? 0 : moveLength(w.from, w.move)), 0);
  const cuts = (a: ReturnType<typeof analyze>, id: string) => movesOf(a, id).filter((w) => w.move.type !== 'rapid').length;
  const errors = (a: ReturnType<typeof analyze>) => a.diagnostics.filter((d) => d.severity === 'error').map((d) => d.code);
  /** Every rapid that is below the stock top at either end only goes straight up. */
  const rapidsInAir = (a: ReturnType<typeof analyze>, id: string, top = 0) => {
    for (const { from, move } of movesOf(a, id)) {
      if (move.type !== 'rapid' || Math.min(from.z, move.to.z) >= top - 1e-9) continue;
      expect(Math.hypot(move.to.x - from.x, move.to.y - from.y), `G0 at Z${move.to.z} from ${JSON.stringify(from)}`).toBeLessThan(1e-9);
      expect(move.to.z).toBeGreaterThan(from.z);
    }
  };
  const proven = (j: Job) => {
    const a = analyze(j);
    expect(errors(a)).toEqual([]);
    expect(runnable(j, a).ok).toBe(true);
    return a;
  };

  it('after a Ø10, a Ø4 with rest takes the corners only: as little left as a full Ø4 pocket, for far less cutting', () => {
    const rest = job([face, pocket(2), { ...pocket(8), id: 'q', rest: true }]);
    const full = job([face, pocket(2), { ...pocket(8), id: 'q' }]);
    const [ar, af] = [proven(rest), proven(full)];
    const left = leftAfter(rest, ar, 'q')?.area ?? 0;
    // a Ø4 leaves 4 · (4 − π) ≈ 3.4 mm² in the corners, give or take the grid
    expect(left).toBeLessThanOrEqual(Math.max(3.4, leftAfter(full, af, 'q')?.area ?? 0) + 0.2);
    const [lr, lf] = [cutLength(ar, 'q'), cutLength(af, 'q')];
    expect(lr).toBeGreaterThan(0);
    expect(lr).toBeLessThan(lf * 0.3);
    const time = (a: ReturnType<typeof analyze>) => plannedSeconds({ ...a.program, segments: [segOf(a, 'q')] }, rest.machine);
    expect(time(ar)).toBeLessThan(time(af));
    rapidsInAir(ar, 'q');
    expect(ar.diagnostics.find((d) => d.code === 'REST_NOTHING_LEFT')).toBeUndefined();
  });

  it('with nothing cut before it, it is the whole pocket', () => {
    const a = proven(job([face, { ...pocket(8), rest: true }]));
    const b = analyze(job([face, pocket(8)]));
    expect(segOf(a, 'p').moves).toEqual(segOf(b, 'p').moves);
  });

  it('the same pocket again with the same tool: no cutting, and a note that nothing is left', () => {
    const a = proven(job([face, pocket(2), { ...pocket(2), id: 'q', rest: true }]));
    expect(cuts(a, 'q')).toBe(0);
    const note = a.diagnostics.find((d) => d.code === 'REST_NOTHING_LEFT');
    expect(note).toMatchObject({ severity: 'note', opId: 'q' });
  });

  it('a drawing pocket with an island: no cut over the island', () => {
    const square = (x: number, y: number, s: number): [number, number][] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
    const plate = { id: 's1', name: 'plate.dxf', at: { x: 20, y: 10 }, paths: [{ closed: true, pts: square(0, 0, 40) }, { closed: true, pts: square(15, 15, 10) }] };
    const drawn = (tool: number, id: string, rest?: boolean): OperationInput => ({ id, type: 'mill_pocket', tool, shape: 's1', zBottom: -3, zTop: 0, ...(rest && { rest }) });
    const a = proven(job([face, drawn(2, 'p'), drawn(8, 'q', true)], { shapes: [plate], stock: { kind: 'block', x: 80, y: 60, z: 15, top: 0.5 } }));
    expect(cutLength(a, 'q')).toBeGreaterThan(0);
    // the island stands at X35..45 Y25..35: the Ø4 stays 2 mm off it wherever it is below its top
    for (const { from, move } of movesOf(a, 'q')) {
      if (move.type === 'rapid') continue;
      for (const p of [from, ...samplePath(from, move, 0.1)]) {
        if (p.z >= 0) continue;
        const off = Math.hypot(Math.max(35 - p.x, 0, p.x - 45), Math.max(25 - p.y, 0, p.y - 35));
        expect(off, `${p.x}, ${p.y}, ${p.z}`).toBeGreaterThan(2 - 0.01); // (the rings round the island corners are chords)
      }
    }
    rapidsInAir(a, 'q');
  });

  it('a circular pocket after a smaller one: only the ring that is left, rapids only in the air', () => {
    const circ = (id: string, d: number, rest?: boolean): OperationInput => ({ id, type: 'mill_pocket_circle', tool: 8, cx: 40, cy: 25, diameter: d, zBottom: -4, zTop: 0, ...(rest && { rest }) });
    const a = proven(job([face, circ('p', 12), circ('q', 24, true)]));
    const b = analyze(job([face, circ('p', 12), circ('q', 24)]));
    expect(cutLength(a, 'q')).toBeGreaterThan(0);
    expect(cutLength(a, 'q')).toBeLessThan(cutLength(b, 'q'));
    expect(leftAfter(job([face, circ('p', 12), circ('q', 24, true)]), a, 'q')).toBeNull();
    rapidsInAir(a, 'q');
  });

  it('on round stock it has no effect, and says so', () => {
    const shaft = openJobFile(readFileSync(new URL('parts/mill/shaft-keyway.json', import.meta.url), 'utf8'));
    const op = (rest?: boolean) => Operation.parse({ id: 'p', type: 'mill_pocket_rect', tool: 2, x: 30, y: -5, w: 16, h: 10, zBottom: 7, a: 0, ...(rest && { rest }) });
    const a = analyze({ ...shaft, operations: [op(true)] });
    expect(segOf(a, 'p').moves).toEqual(segOf(analyze({ ...shaft, operations: [op()] }), 'p').moves);
    expect(a.diagnostics.find((d) => d.code === 'REST_ROUND')).toMatchObject({ severity: 'note', opId: 'p' });
  });
});
