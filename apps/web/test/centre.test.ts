/**
 * Probing the centre of a bore or a boss (probing.ts, findBore / findBoss) against a simulated
 * round hole or round boss: the cutter a flat cylinder of radius r, contact found to 0.1 µm.
 */
import { describe, expect, it } from 'vitest';
import { findBore, findBoss, type Toucher } from '../src/lib/probing.ts';

const r = 3;
const ok = { connected: true, state: 'Idle', stock: 'block', wants: ['block'], job: 'idle', spindle: 0, tested: true, touching: false } as const;
type P = { x: number; y: number; z: number };

/** A bore (hole from Z0 down to Z−15) or a boss (Z0 down to the table at Z−15) of diameter `d`, centred at (cx, cy). */
function rig(kind: 'bore' | 'boss', d: number, cx: number, cy: number) {
  const R = d / 2;
  const p: P = { x: 0, y: 0, z: 5 };
  const moves: { from: P; to: P }[] = [];
  const at = (q: P) => {
    if (q.z <= -15) return true;
    if (q.z > 0) return false;
    const c = Math.hypot(q.x - cx, q.y - cy);
    return kind === 'bore' ? c + r >= R : c < R + r;
  };
  const io: Toucher = {
    async moveTo(to) {
      const q = { ...p, ...to };
      moves.push({ from: { ...p }, to: q });
      for (let t = 0; t <= 1; t += 0.005) if (at({ x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y), z: p.z + t * (q.z - p.z) })) throw new Error(`touched on the way to ${JSON.stringify(to)}`);
      Object.assign(p, q);
    },
    async touch(axis, dir, dist) {
      if (axis === 'Z') throw new Error('no Z touches here');
      const k = axis.toLowerCase() as 'x' | 'y';
      const from = p[k];
      let lo = 0;
      let hi = 0;
      for (hi = 0.05; hi <= dist && !at({ ...p, [k]: from + dir * hi }); hi += 0.05) lo = hi;
      if (hi > dist) {
        p[k] = from + dir * dist;
        throw new Error('Nothing touched within the distance.');
      }
      while (hi - lo > 1e-7) {
        const m = (lo + hi) / 2;
        if (at({ ...p, [k]: from + dir * m })) hi = m;
        else lo = m;
      }
      p[k] = from + dir * (hi - 1);
      return from + dir * hi;
    },
    async turn() {
      throw new Error('no turning here');
    },
    step() {},
  };
  return { io, moves, at: p };
}

describe('the centre of a bore or a boss as the XY datum', () => {
  const job = { depth: -3, clear: 3, r };

  it('a bore Ø20 off the start by X+0.7 Y−0.4: the centre within 0.01, the diameter within 0.02', async () => {
    const { io } = rig('bore', 20.03, 0.7, -0.4);
    const f = await findBore(io, { ...job, nominal: 20 }, { x: 0, y: 0, z: 5 }, ok);
    expect(Math.abs(f.x - 0.7)).toBeLessThan(0.01);
    expect(Math.abs(f.y + 0.4)).toBeLessThan(0.01);
    expect(Math.abs(f.diameter - 20.03)).toBeLessThan(0.02);
    expect(Math.abs(f.dx - 20.03)).toBeLessThan(0.02);
    expect(Math.abs(f.dy - 20.03)).toBeLessThan(0.02);
    expect(f.round).toBeLessThan(0.01);
  });

  it('a boss Ø30 off the start by X+0.7 Y−0.4: the same, never below the clear height over it', async () => {
    const { io, moves } = rig('boss', 29.98, 0.7, -0.4);
    const f = await findBoss(io, { ...job, nominal: 30 }, { x: 0, y: 0, z: 5 }, ok);
    expect(Math.abs(f.x - 0.7)).toBeLessThan(0.01);
    expect(Math.abs(f.y + 0.4)).toBeLessThan(0.01);
    expect(Math.abs(f.diameter - 29.98)).toBeLessThan(0.02);
    expect(f.round).toBeLessThan(0.01);
    // every move that passes over the boss (the cutter's disc over its circle, with 0.5 mm to spare: a touch backs off 1 mm) stays at the clear height
    for (const m of moves)
      for (let t = 0; t <= 1; t += 0.01) {
        const x = m.from.x + t * (m.to.x - m.from.x);
        const y = m.from.y + t * (m.to.y - m.from.y);
        const z = m.from.z + t * (m.to.z - m.from.z);
        if (Math.hypot(x - 0.7, y + 0.4) < 29.98 / 2 + r + 0.5) expect(z).toBeGreaterThanOrEqual(job.clear);
      }
  });

  it('a bore much bigger than said: stops at the first missed touch with a plain message, nothing more moves', async () => {
    const { io, moves, at } = rig('bore', 40, 0, 0);
    await expect(findBore(io, { ...job, nominal: 20 }, { x: 0, y: 0, z: 5 }, ok)).rejects.toThrow(/Nothing touched.*bigger than Ø20/s);
    // the last move was the way down; the cutter stays where the touch ended, inside the bore
    expect(moves.at(-1)!.to.z).toBe(job.depth);
    expect(at.x).toBeCloseTo(13, 6);
  });

  it('refuses before any motion: spindle on, probe not tested, not idle, a bore too small for the cutter, no start', async () => {
    for (const [s, nominal, start, why] of [
      [{ ...ok, spindle: 8000 }, 20, { x: 0, y: 0, z: 5 }, /spindle is on/],
      [{ ...ok, tested: false }, 20, { x: 0, y: 0, z: 5 }, /Test the circuit first/],
      [{ ...ok, state: 'Jog' }, 20, { x: 0, y: 0, z: 5 }, /must be idle/],
      [ok, 6.5, { x: 0, y: 0, z: 5 }, /bigger than/],
      [ok, 20, undefined, /start/],
      [ok, 20, { x: 0, y: 0, z: 1 }, /above/],
    ] as const) {
      const { io, moves } = rig('bore', 20, 0, 0);
      await expect(findBore(io, { ...job, nominal }, start, s)).rejects.toThrow(why);
      expect(moves).toHaveLength(0);
    }
    const { io, moves } = rig('boss', 30, 0, 0);
    await expect(findBoss(io, { ...job, nominal: 30 }, { x: 0, y: 0, z: 5 }, { ...ok, spindle: 1 })).rejects.toThrow(/spindle is on/);
    expect(moves).toHaveLength(0);
  });
});
