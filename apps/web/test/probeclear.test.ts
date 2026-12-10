/**
 * Probing keeps clear of what the job knows stands on the table (probing.ts): a routine whose
 * approach, touches or retracts would sweep the probe through a clamp or a vise jaw refuses
 * before anything moves; with nothing in the way it makes exactly the moves it made before.
 */
import { describe, expect, it } from 'vitest';
import { findAxis, findBore, findBoss, findCorner, type Toucher } from '../src/lib/probing.ts';

const r = 3;
const ok = { connected: true, state: 'Idle', stock: 'block', wants: ['block'], job: 'idle', spindle: 0, tested: true, touching: false } as const;
type P = { x: number; y: number; z: number };

/** A simulated part: `solid(p)` says whether the cutter (radius r, tip at p) touches it. Records every move and touch it is asked for. */
function rig(solid: (p: P) => boolean, start: P) {
  const p: P = { ...start };
  const log: string[] = [];
  const io: Toucher = {
    async moveTo(to) {
      log.push(`move ${JSON.stringify(to)}`);
      Object.assign(p, to);
    },
    async touch(axis, dir, dist) {
      log.push(`touch ${axis}${dir} ${dist}`);
      const k = axis.toLowerCase() as 'x' | 'y' | 'z';
      const from = p[k];
      let lo = 0;
      let hi = 0.05;
      for (; hi <= dist && !solid({ ...p, [k]: from + dir * hi }); hi += 0.05) lo = hi;
      if (hi > dist) throw new Error('Nothing touched within the distance.');
      while (hi - lo > 1e-7) {
        const m = (lo + hi) / 2;
        if (solid({ ...p, [k]: from + dir * m })) hi = m;
        else lo = m;
      }
      p[k] = from + dir * (hi - 1);
      return from + dir * hi;
    },
    async turn() {
      throw new Error('no turning here');
    },
    step(text) {
      log.push(`step ${text}`);
    },
  };
  return { io, log };
}

describe('probing keeps clear of the clamps and jaws of the job', () => {
  // a block 80 × 50 × 20, top at Z0, its front-left corner 0.3 / 0.4 off the start
  const stock = { x: 80, y: 50, z: 20, top: 0 };
  const start = { x: 0, y: 0, z: 10 };
  const block = (q: P) => q.z <= 0 && q.z >= -20 && q.x > 0.3 - r && q.x < 80.3 + r && q.y > 0.4 - r && q.y < 50.4 + r;
  const margin = 2;

  it('the corner: a clamp at the left side where it touches refuses, naming the clamp, and nothing moves', async () => {
    const { io, log } = rig(block, start);
    const clamp = { name: 'Clamp left', x0: -15, y0: 0, x1: -2, y1: 16, top: 8 };
    await expect(findCorner(io, stock, r, start, { obstacles: [clamp], margin })).rejects.toThrow(/Clamp left.*left side/s);
    expect(log).toEqual([]);
  });

  it('the corner: the same clamp further back leaves the moves as they were', async () => {
    const before = rig(block, start);
    const a = await findCorner(before.io, stock, r, start);
    const after = rig(block, start);
    const clamp = { name: 'Clamp left', x0: -15, y0: 30, x1: -2, y1: 46, top: 8 };
    const b = await findCorner(after.io, stock, r, start, { obstacles: [clamp], margin });
    expect(after.log).toEqual(before.log);
    expect(b).toEqual(a);
  });

  // a boss Ø30 on the centre, 15 high on the table at Z−15
  const boss = (q: P) => q.z <= -15 || (q.z <= 0 && Math.hypot(q.x, q.y) < 15 + r);
  const job = { nominal: 30, depth: -3, clear: 3, r };
  const centre = { x: 0, y: 0, z: 5 };

  it('a boss whose approach from outside crosses a vise jaw refuses, and nothing moves', async () => {
    const { io, log } = rig(boss, centre);
    const jaw = { name: 'Vise jaw', x0: -60, y0: 24, x1: 60, y1: 40, top: 0 };
    await expect(findBoss(io, job, centre, ok, { obstacles: [jaw], margin })).rejects.toThrow(/Vise jaw/);
    expect(log).toEqual([]);
  });

  it('the boss with the jaw clear of it moves as before', async () => {
    const before = rig(boss, centre);
    const a = await findBoss(before.io, job, centre, ok);
    const after = rig(boss, centre);
    const b = await findBoss(after.io, job, centre, ok, { obstacles: [{ name: 'Vise jaw', x0: -60, y0: 40, x1: 60, y1: 56, top: 0 }], margin });
    expect(after.log).toEqual(before.log);
    expect(b).toEqual(a);
  });

  it('a bore with no obstacles moves as before', async () => {
    const bore = (q: P) => q.z <= -15 || (q.z <= 0 && Math.hypot(q.x - 0.7, q.y + 0.4) + r >= 10);
    const before = rig(bore, centre);
    const a = await findBore(before.io, { ...job, nominal: 20 }, centre, ok);
    const after = rig(bore, centre);
    const b = await findBore(after.io, { ...job, nominal: 20 }, centre, ok, { obstacles: [], margin });
    expect(after.log).toEqual(before.log);
    expect(b).toEqual(a);
  });
});

describe('finding the axis keeps clear of the rotary chuck and the tailstock', () => {
  // a bar Ø30, 120 out of the jaws, X0 at its left end, its axis 0.3 / −0.2 off Y0 Z0
  const stock = { diameter: 30, length: 120 };
  const bar = (q: P) => q.x + r > 0 && q.x - r < 120 && Math.max(0, Math.abs(q.y - 0.3) - r) < 15 && q.z + 0.2 < Math.sqrt(225 - Math.max(0, Math.abs(q.y - 0.3) - r) ** 2);
  const start = { x: 60, y: 0, z: 25 };
  const turns = (io: Toucher, log: string[]): Toucher => ({ ...io, turn: async (a) => void log.push(`turn ${a}`) });
  const run = (at: P, chuckSide: 'left' | 'right', clear?: Parameters<typeof findAxis>[4]) => {
    const { io, log } = rig(bar, at);
    return { log, f: findAxis(turns(io, log), stock, r, { ...at, a: 0, chuckSide }, clear) };
  };
  const left = { bar: { x0: 0, x1: 120, r: 15 }, chuck: { x0: -40, x1: 0, r: 50 } };
  const right = { bar: { x0: 0, x1: 120, r: 15 }, chuck: { x0: 120, x1: 160, r: 50 } };

  it('a tailstock at the free end where the end face is touched refuses, naming it, and nothing moves', async () => {
    const { f, log } = run(start, 'left', { obstacles: [], margin: 2, rotary: { ...left, tail: { x0: 120, x1: 180, r: 15 } } });
    await expect(f).rejects.toThrow(/tailstock.*end face/is);
    expect(log).toEqual([]);
  });

  for (const [side, rotary] of [['left', left], ['right', right]] as const) {
    it(`no tailstock, the chuck on the ${side} clear: the same moves and result as before`, async () => {
      const before = run(start, side);
      const a = await before.f;
      const after = run(start, side, { obstacles: [], margin: 2, rotary });
      expect(await after.f).toEqual(a);
      expect(after.log).toEqual(before.log);
    });

    it(`the chuck on the ${side} within the clearance of the section next to it refuses, naming it, and nothing moves`, async () => {
      const { f, log } = run(start, side, { obstacles: [], margin: 6, rotary });
      await expect(f).rejects.toThrow(/rotary's chuck/);
      expect(log).toEqual([]);
    });
  }

  it('the right side tailstock (at X0) refuses too', async () => {
    const { f, log } = run(start, 'right', { obstacles: [], margin: 2, rotary: { ...right, tail: { x0: -60, x1: 0, r: 15 } } });
    await expect(f).rejects.toThrow(/tailstock/);
    expect(log).toEqual([]);
  });

  it('A does not turn with the cutter within the clearance of the bar: refused before anything moves', async () => {
    const low = { ...start, z: 17 };
    const { f, log } = run(low, 'left', { obstacles: [], margin: 5.5, rotary: { ...left, chuck: { x0: -40, x1: 0, r: 1 } } });
    await expect(f).rejects.toThrow(/turn/i);
    expect(log).toEqual([]);
  });

  it('a clamp of the job in the way of the end face refuses too', async () => {
    const clamp = { name: 'Steady', x0: 124, y0: -10, x1: 140, y1: 10, top: 20 };
    const { f, log } = run(start, 'left', { obstacles: [clamp], margin: 2, rotary: left });
    await expect(f).rejects.toThrow(/Steady.*end face/s);
    expect(log).toEqual([]);
  });
});
