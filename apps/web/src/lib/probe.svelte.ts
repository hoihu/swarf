/**
 * Setting the work zero by touching (mill): the cutter is the probe, wired to the controller's probe
 * input; it touches either a touch plate of known thickness lying on the stock, or the stock itself
 * with a clip on it (conductive stock). Every touch is grbl's G38.2: towards the part until the
 * input closes, back off, again slowly; the second trigger counts. Moves near the work are guarded
 * (G38.3: stop if anything is touched on the way) rather than rapids.
 */
import { fixed } from '@swarf/cam';
import type { V3 } from './camera/geometry.ts';
import { machine } from './machine.svelte.ts';
import { simWorld } from './simworld.ts';
import { store } from './store.svelte.ts';
import { tooling } from './tooling.svelte.ts';
import { analyseSurface, type SurfaceResult } from './surface.ts';
import { findAxis, findBore, findBoss, refusal } from './probing.ts';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A guarded move stopped: the probe touched something on the way (at work Z `z`). */
class Touched extends Error {
  readonly z: number;
  constructor(message: string, z: number) {
    super(message);
    this.z = z;
  }
}


interface CornerResult {
  /** Front-left corner and top, work coordinates before the new zero was set. */
  corner: V3;
  /** The front edge against X, degrees (counter-clockwise positive). */
  angle: number;
}

class Probe {
  busy = $state(false);
  step = $state('');
  error = $state('');
  /** What the last routine found, in words. */
  result = $state('');
  surface = $state<SurfaceResult | null>(null);
  corner = $state<CornerResult | null>(null);
  #stop = false;

  /** The probe input is closed now (the plate or the stock touches the cutter). */
  get touching(): boolean {
    return machine.status?.pins?.includes('P') ?? false;
  }

  /** Stop now: the move under way is held and the controller reset (the routine then ends with that). */
  cancel(): void {
    this.#stop = true;
    if (this.busy && machine.status?.state !== 'Idle') void machine.stop();
  }

  /** Work offset (machine coordinates of work zero), from the controller. */
  #wco(): V3 {
    const s = machine.status;
    if (!s?.mpos || !s.wpos) throw new Error('No position from the controller yet.');
    return [s.mpos[0] - s.wpos[0], s.mpos[1] - s.wpos[1], s.mpos[2] - s.wpos[2]];
  }

  #wpos(): V3 {
    const p = machine.status?.wpos;
    if (!p) throw new Error('No position from the controller yet.');
    return [...p] as V3;
  }

  async #do(line: string): Promise<void> {
    if (this.#stop) throw new Error('Stopped.');
    const r = await machine.request(line);
    if (!r.ok) throw new Error(r.alarm === 5 ? 'Nothing touched within the distance: is the plate (or the clip) connected, and the cutter above it?' : r.alarm === 4 ? 'The probe input was already closed before moving: check the plate and the clip.' : (r.message ?? `the controller refused "${line}"`));
  }

  /** Wait until the controller is idle again (the status follows the moves). */
  async #settle(): Promise<void> {
    await sleep(80);
    for (let i = 0; i < 600; i++) {
      if (machine.status?.state === 'Idle') return;
      if (machine.status?.state === 'Alarm') throw new Error('The controller is in alarm.');
      await sleep(50);
    }
    throw new Error('The machine did not stop moving.');
  }

  /** Guarded move to a work position: stops (and fails) if anything is touched on the way. */
  async #moveTo(p: Partial<{ x: number; y: number; z: number }>, f = 1200): Promise<void> {
    const words = (['x', 'y', 'z'] as const).filter((k) => p[k] !== undefined).map((k) => `${k.toUpperCase()}${fixed(p[k]!, 3)}`);
    if (!words.length) return;
    machine.probe = null;
    await this.#do(`G90 G38.3 ${words.join(' ')} F${f}`);
    await this.#settle();
    if ((machine.probe as { ok: boolean } | null)?.ok) throw new Touched(`Touched something on the way to ${words.join(' ')}: stopped there.`, this.#wpos()[2]);
  }

  /** Touch along one axis (+1 / −1) up to `dist` mm; returns the work coordinate where it triggered (slow second touch). */
  async #touch(axis: 'X' | 'Y' | 'Z', dir: 1 | -1, dist: number): Promise<number> {
    const i = axis === 'X' ? 0 : axis === 'Y' ? 1 : 2;
    const wco = this.#wco();
    machine.probe = null;
    try {
      await this.#do(`G91 G38.2 ${axis}${fixed(dir * dist, 3)} F150`);
    } finally {
      await machine.request('G90');
    }
    await this.#settle();
    // back off and touch again, slowly
    await this.#do(`G91 G0 ${axis}${fixed(-dir * 1, 3)}`);
    await machine.request('G90');
    await this.#settle();
    machine.probe = null;
    try {
      await this.#do(`G91 G38.2 ${axis}${fixed(dir * 2, 3)} F25`);
    } finally {
      await machine.request('G90');
    }
    await this.#settle();
    const hit = machine.probe as { mpos: V3; ok: boolean } | null;
    if (!hit?.ok) throw new Error('The second, slow touch did not trigger.');
    // back off again
    await this.#do(`G91 G0 ${axis}${fixed(-dir * 1, 3)}`);
    await machine.request('G90');
    await this.#settle();
    return hit.mpos[i]! - wco[i]!;
  }

  /** What refusal() looks at, now. */
  #state(wants: readonly string[] = ['block']): Parameters<typeof refusal>[0] {
    return { connected: machine.connected, state: machine.status?.state, stock: store.job.stock.kind, wants, job: machine.job, spindle: machine.status?.spindle ?? 0, tested: machine.probeTested, touching: this.touching };
  }

  async #run<T>(name: string, f: () => Promise<T>, wants: readonly string[] = ['block']): Promise<T | null> {
    if (this.busy) return null;
    this.error = '';
    this.result = '';
    this.#stop = false;
    const no = refusal(this.#state(wants));
    if (no) {
      this.error = no;
      return null;
    }
    this.busy = true;
    this.step = name;
    try {
      return await f();
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
      return null;
    } finally {
      this.busy = false;
      this.step = '';
    }
  }

  /**
   * Z zero by touching the top: on a touch plate of `thickness` (0: the stock itself, clip on it),
   * straight below the cutter, within `down` mm. Sets work Z so the stock top reads as the job's.
   */
  async zeroZ(thickness: number, toolDiameter: number, down = 30): Promise<void> {
    await this.#run('Touching the top', async () => {
      const stock = store.job.stock as Extract<typeof store.job.stock, { kind: 'block' }>;
      if (machine.simulated) {
        const w = this.#wpos();
        const wco = this.#wco();
        const o = simWorld.origin!;
        simWorld.toolDiameter = toolDiameter;
        // the simulated plate lies where the cutter is
        simWorld.plate = thickness > 0 ? { x: w[0] + wco[0] - o[0], y: w[1] + wco[1] - o[1], size: 40, thickness } : null;
      }
      const before = this.#wco();
      const z = await this.#touch('Z', -1, down);
      // the surface touched is the stock top plus the plate: work Z there becomes stock.top + thickness
      const shift = z - (stock.top + thickness);
      await this.#do(`G10 L2 P1 Z${fixed(before[2] + shift, 3)}`);
      await this.#settle();
      await this.#moveTo({ z: stock.top + thickness + 5 });
      if (machine.simulated) simWorld.plate = null;
      this.result = `Z zero set: the top was ${Math.abs(shift).toFixed(3)} mm ${shift < 0 ? 'lower' : 'higher'} than the old zero said.${thickness > 0 ? ' Take the plate away.' : ''}`;
      // at a tool change: this was the new tool's touch-off
      if (tooling.pending !== null) tooling.touchedOff(false);
    });
  }

  /**
   * The top's evenness: touched at `nx` × `ny` points (stock itself, clip on it), from the current
   * height (which must be above the top and clear everything on the way). Points under the job's
   * obstacles are left out; going down to one, a touch on the way (a clamp's nose, a strap) leaves
   * that point out too. A point far off the others is reported and left out of the figures. Z zero
   * is not changed: see setZ.
   */
  async checkSurface(toolDiameter: number, nx = 3, ny = 3, inset = 6): Promise<void> {
    await this.#run('Touching the top at several points', async () => {
      const stock = store.job.stock as Extract<typeof store.job.stock, { kind: 'block' }>;
      if (machine.simulated) {
        simWorld.toolDiameter = toolDiameter;
        simWorld.plate = null;
      }
      const r = toolDiameter / 2;
      const safe = this.#wpos()[2];
      if (safe < stock.top + 2) throw new Error(`Start above the top (at least Z${stock.top + 2}).`);
      const pts: SurfaceResult['points'] = [];
      const skipped: NonNullable<SurfaceResult['skipped']> = [];
      for (let j = 0; j < ny; j++)
        for (let i = 0; i < nx; i++) {
          const x = inset + ((stock.x - 2 * inset) * (j % 2 ? nx - 1 - i : i)) / Math.max(1, nx - 1);
          const y = inset + ((stock.y - 2 * inset) * j) / Math.max(1, ny - 1);
          this.step = `Point ${pts.length + skipped.length + 1} of ${nx * ny}`;
          // under something known to stand there (anything higher than the touch goes down to)
          const under = store.job.obstacles.find((o) => o.top > stock.top - 4 && Math.hypot(Math.max(o.x0 - x, 0, x - o.x1), Math.max(o.y0 - y, 0, y - o.y1)) < r + 1);
          if (under) {
            skipped.push({ x, y, why: 'obstacle' });
            continue;
          }
          await this.#moveTo({ z: safe });
          await this.#moveTo({ x, y });
          try {
            await this.#moveTo({ z: stock.top + 2 });
          } catch (e) {
            if (!(e instanceof Touched)) throw e;
            // something above the top here: leave the point, back up (unguarded: the input is closed)
            skipped.push({ x, y, why: 'blocked', z: e.z });
            await this.#do(`G90 G0 Z${fixed(safe, 3)}`);
            await this.#settle();
            continue;
          }
          const z = await this.#touch('Z', -1, 6);
          pts.push({ x, y, z });
        }
      await this.#moveTo({ z: safe });
      if (pts.length < 3) throw new Error(`Only ${pts.length} point${pts.length === 1 ? '' : 's'} could be touched: too much is in the way.`);
      this.surface = { ...analyseSurface(pts), skipped };
      const s = this.surface;
      const notes = [
        ...s.skipped!.map((p) => (p.why === 'obstacle' ? `X${p.x.toFixed(0)} Y${p.y.toFixed(0)} left out (under an obstacle of the job)` : `X${p.x.toFixed(0)} Y${p.y.toFixed(0)} left out: touched something at Z${p.z!.toFixed(2)} going down`)),
        ...(s.outliers ?? []).map((p) => `X${p.x.toFixed(0)} Y${p.y.toFixed(0)} is ${p.off.toFixed(2)} mm ${p.off > 0 ? 'above' : 'below'} the others (a chip, a burr?): left out`),
      ];
      this.result = `Top from ${s.lowest.toFixed(3)} to ${s.highest.toFixed(3)} (spread ${(s.highest - s.lowest).toFixed(3)} mm); sloping ${s.slopeX.toFixed(3)} mm per 100 mm in X, ${s.slopeY.toFixed(3)} in Y; ${s.flatness.toFixed(3)} mm off flat.${notes.length ? ` ${notes.join('; ')}.` : ''}`;
    });
  }

  /** Make the top read as the job's stock top at its highest point (to face it) or on average. */
  async setZ(which: 'highest' | 'mean'): Promise<void> {
    const s = this.surface;
    if (!s) return;
    await this.#run('Setting Z zero', async () => {
      const stock = store.job.stock as Extract<typeof store.job.stock, { kind: 'block' }>;
      const shift = (which === 'highest' ? s.highest : s.mean) - stock.top;
      await this.#do(`G10 L2 P1 Z${fixed(this.#wco()[2] + shift, 3)}`);
      await this.#settle();
      this.surface = { ...s, points: s.points.map((p) => ({ ...p, z: p.z - shift })), highest: s.highest - shift, lowest: s.lowest - shift, mean: s.mean - shift };
      this.result = `Z zero moved ${shift >= 0 ? 'up' : 'down'} ${Math.abs(shift).toFixed(3)} mm: the ${which === 'highest' ? 'highest point' : 'average'} of the top is now Z${stock.top}.`;
    });
  }

  /**
   * The front-left corner (stock itself, clip on it): start with the cutter above the corner,
   * within a few millimetres, higher than the top. Touches the top, the left side once and the
   * front side twice (for its angle); sets X, Y and Z zero on the corner.
   */
  async findCorner(toolDiameter: number): Promise<void> {
    await this.#run('Finding the corner', async () => {
      const stock = store.job.stock as Extract<typeof store.job.stock, { kind: 'block' }>;
      if (machine.simulated) {
        simWorld.toolDiameter = toolDiameter;
        simWorld.plate = null;
      }
      const r = toolDiameter / 2;
      const [sx, sy, safe] = this.#wpos();
      if (safe < stock.top + 2) throw new Error(`Start above the top (at least Z${stock.top + 2}), over the front-left corner.`);
      // the top, a little inside the corner
      this.step = 'Touching the top';
      await this.#moveTo({ x: sx + 6, y: sy + 6 });
      const top = await this.#touch('Z', -1, safe - stock.top + 6);
      const depth = top - Math.min(3, stock.z / 3);
      const clear = r + 6;
      // the left side, once; the front side, twice
      const side = async (at: { x: number; y: number }, axis: 'X' | 'Y'): Promise<number> => {
        await this.#moveTo({ z: top + 3 });
        await this.#moveTo(at);
        await this.#moveTo({ z: depth });
        const v = await this.#touch(axis, 1, 12);
        await this.#moveTo({ z: top + 3 });
        return v + r;
      };
      this.step = 'Touching the left side';
      const yl = sy + 8;
      const xl = await side({ x: sx - clear, y: yl }, 'X');
      this.step = 'Touching the front side (1 of 2)';
      const x1 = sx + 8;
      const y1 = await side({ x: x1, y: sy - clear }, 'Y');
      this.step = 'Touching the front side (2 of 2)';
      const x2 = sx + Math.min(stock.x - 16, 50);
      const y2 = await side({ x: x2, y: sy - clear }, 'Y');
      // the front edge's direction; the left edge square to it, through the touched point
      const a = Math.atan2(y2 - y1, x2 - x1);
      const d: [number, number] = [Math.cos(a), Math.sin(a)];
      // corner = front line ∩ left line: p1 + t d = pl + s (−d_y, d_x)
      const p1: [number, number] = [x1, y1];
      const pl: [number, number] = [xl, yl];
      const nrm: [number, number] = [-d[1], d[0]];
      const den = d[0] * nrm[1] - d[1] * nrm[0];
      const t = ((pl[0] - p1[0]) * nrm[1] - (pl[1] - p1[1]) * nrm[0]) / den;
      const cx = p1[0] + t * d[0];
      const cy = p1[1] + t * d[1];
      // the touch on the left side was at yl, not at the corner: correct for the angle
      this.corner = { corner: [cx, cy, top], angle: (a * 180) / Math.PI };
      const wco = this.#wco();
      await this.#do(`G10 L2 P1 X${fixed(wco[0] + cx, 3)} Y${fixed(wco[1] + cy, 3)} Z${fixed(wco[2] + top - stock.top, 3)}`);
      await this.#settle();
      await this.#moveTo({ z: stock.top + 5 });
      await this.#moveTo({ x: 0, y: 0 });
      const ang = (a * 180) / Math.PI;
      this.result = `Work zero on the corner (it was ${(cx).toFixed(3)}, ${(cy).toFixed(3)}, ${(top - stock.top).toFixed(3)} off). The front edge is ${Math.abs(ang) < 0.05 ? 'square to X' : `turned ${ang.toFixed(2)}° against X: square the block, or the cuts will be turned against it by as much`}.`;
    });
  }

  /**
   * The centre of a round bore or boss of nominal Ø `nominal` as X0 Y0 (probing.ts, findBore /
   * findBoss), clip on the stock: start above the top, over its centre. Touches `depth` mm below
   * the stock top; Z zero is not changed. Reports the diameter and how far out of round it is.
   */
  async findCentre(kind: 'bore' | 'boss', nominal: number, depth: number, toolDiameter: number): Promise<void> {
    await this.#run(kind === 'bore' ? 'Finding the bore' : 'Finding the boss', async () => {
      const stock = store.job.stock as Extract<typeof store.job.stock, { kind: 'block' }>;
      if (machine.simulated) {
        simWorld.toolDiameter = toolDiameter;
        simWorld.plate = null;
      }
      const [x, y, z] = this.#wpos();
      const io = { moveTo: (p: Partial<{ x: number; y: number; z: number }>) => this.#moveTo(p), touch: (axis: 'X' | 'Y' | 'Z', dir: 1 | -1, dist: number) => this.#touch(axis, dir, dist), turn: () => Promise.reject(new Error('No turning here.')), step: (text: string) => (this.step = text) };
      const f = await (kind === 'bore' ? findBore : findBoss)(io, { nominal, depth: stock.top - depth, clear: stock.top + 3, r: toolDiameter / 2 }, { x, y, z }, this.#state());
      const wco = this.#wco();
      await this.#do(`G10 L2 P1 X${fixed(wco[0] + f.x, 3)} Y${fixed(wco[1] + f.y, 3)}`);
      await this.#settle();
      this.result = `Centre set: Ø ${f.diameter.toFixed(2)} (X ${f.dx.toFixed(2)} / Y ${f.dy.toFixed(2)}), out of round ${f.round.toFixed(2)}. X0 Y0 moved by ${f.x.toFixed(3)}, ${f.y.toFixed(3)}; Z unchanged.`;
    });
  }

  /**
   * Round stock in the rotary: find its axis by touching (probing.ts, findAxis), clip on the bar.
   * Start above the bar, over its middle, higher than its top. Sets Y0 and Z0 on the axis (in the
   * middle of the touched length) and X on the free end face; reports the diameter, how far the
   * bar runs off the axis and how far the axis runs out of line with X (not compensated).
   */
  async findAxis(toolDiameter: number): Promise<void> {
    await this.#run(
      'Finding the axis',
      async () => {
        const stock = store.job.stock as Extract<typeof store.job.stock, { kind: 'round' }>;
        if (!store.job.machine.rotary) throw new Error('Set the rotary up in the machine settings first.');
        if (machine.simulated) simWorld.toolDiameter = toolDiameter;
        const chuckSide = store.job.machine.rotary?.chuckSide ?? 'left';
        const a = machine.status?.wposA ?? 0;
        const f = await findAxis(
          {
            moveTo: (p) => this.#moveTo(p),
            touch: (axis, dir, dist) => this.#touch(axis, dir, dist),
            // A on a G0 of its own, the cutter clear above the bar
            turn: async (to) => {
              await this.#do(`G90 G0 ${store.job.machine.rotary?.letter ?? 'A'}${fixed(to, 3)}`);
              await this.#settle();
            },
            step: (text) => (this.step = text),
          },
          stock,
          toolDiameter / 2,
          { z: this.#wpos()[2], a, chuckSide },
        );
        const wco = this.#wco();
        const x0 = chuckSide === 'left' ? f.end - stock.length : f.end;
        await this.#do(`G10 L2 P1 X${fixed(wco[0] + x0, 3)} Y${fixed(wco[1] + f.y, 3)} Z${fixed(wco[2] + f.z, 3)}`);
        await this.#settle();
        const skew = Math.hypot(...f.skew);
        this.result = `Y0 and Z0 on the axis (it was ${f.y.toFixed(3)}, ${f.z.toFixed(3)} off), X on the end face. The bar is Ø${f.diameter.toFixed(3)} and its centre runs ${f.off.toFixed(3)} mm off the axis (${(2 * f.off).toFixed(3)} on a dial). ${f.skew.every((v) => v === 0) ? 'Too short to tell whether the axis runs along X.' : skew < 0.02 ? 'The axis runs along X.' : `The axis runs out of line with X by ${f.skew[0].toFixed(3)} mm in Y and ${f.skew[1].toFixed(3)} in Z per 100 mm: tram the rotary (or the tailstock); nothing is compensated.`}`;
      },
      ['round'],
    );
  }
}

export const probe = new Probe();
if (import.meta.env.DEV && typeof window !== "undefined") (window as unknown as { __swarfProbe?: Probe }).__swarfProbe = probe;
