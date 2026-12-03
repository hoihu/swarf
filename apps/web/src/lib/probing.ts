/**
 * The parts of probing that need no controller: when a routine refuses to start, and finding the
 * rotary's axis on round stock from the touches (docs/4th-axis-plan.md, section 2, "Setting up at
 * the machine", steps 2 to 4). probe.svelte.ts runs them with the guarded G38 moves; the tests with
 * the simulated bar.
 */

/** Why a probing routine must not start now, or null. */
export function refusal(s: { connected: boolean; state?: string; stock: string; wants: readonly string[]; job: string; spindle: number; tested: boolean; touching: boolean }): string | null {
  if (!s.connected) return 'Connect the machine first.';
  if (s.state !== 'Idle') return 'The machine must be idle.';
  if (!s.wants.includes(s.stock)) return s.wants.includes('round') ? 'Probing the axis is for round stock in the rotary.' : 'Probing is for the mill.';
  if (s.job === 'running' || s.job === 'paused') return 'Not while the program runs (at a tool change it waits: then yes).';
  if (s.spindle > 0) return 'The spindle is on: stop it (M5) before touching anything with the cutter.';
  if (!s.tested) return 'Test the circuit first: hold the plate (or the clip) against the cutter until the probe input reads closed. With a broken wire the cutter would not stop at the plate.';
  if (s.touching) return 'The probe input is closed already: is the plate or the clip touching the cutter?';
  return null;
}

/** The moves a routine is made of (work coordinates). */
export interface Toucher {
  /** Guarded move: fails if anything is touched on the way. */
  moveTo(p: Partial<{ x: number; y: number; z: number }>): Promise<void>;
  /** Touch along an axis within `dist` mm; where it triggered, backed off 1 mm after. */
  touch(axis: 'X' | 'Y' | 'Z', dir: 1 | -1, dist: number): Promise<number>;
  /** Turn A to `a` degrees (the cutter is clear above the bar). */
  turn(a: number): Promise<void>;
  step(text: string): void;
}

export interface AxisResult {
  /** The axis at X `x` (the middle of the touched length), work coordinates before the new zero. */
  x: number;
  y: number;
  z: number;
  /** The free end face's X. */
  end: number;
  diameter: number;
  /** How far the bar's centre is off the axis of rotation (half the difference between the two turns). */
  off: number;
  /** How far the axis runs out of line with X, in Y and Z, mm per 100 mm (0 when touched at one X only). */
  skew: [number, number];
}

/**
 * Find the axis: start above the bar (higher than its top), its axis near Y0 Z0 within a few mm.
 * At two X positions (near the jaws, near the free end): the front and back sides, below the
 * middle so the cutter's side meets the widest point, and the top above their midpoint; then A
 * turned by 180° and the same again. The mean of the two turns is the axis whatever the bar's
 * run-out. Last the free end face, at the axis' height. A is turned back where it was.
 */
export async function findAxis(io: Toucher, stock: { diameter: number; length: number }, r: number, start: { z: number; a: number; chuckSide: 'left' | 'right' }): Promise<AxisResult> {
  const R = stock.diameter / 2;
  if (start.z < R + 2) throw new Error(`Start above the bar (at least Z${(R + 2).toFixed(1)}).`);
  const edge = r + 5;
  const xs = stock.length - 2 * edge >= 10 ? [edge, stock.length - edge] : [stock.length / 2];
  let high = start.z;
  let guess = { y: 0, z: 0 };
  const clear = R + r + 4;
  const section = async (x: number, label: string) => {
    io.step(`${label}: the front side`);
    await io.moveTo({ z: high });
    await io.moveTo({ x, y: guess.y - clear });
    const below = guess.z - Math.min(3, R / 2);
    await io.moveTo({ z: below });
    const front = (await io.touch('Y', 1, 8)) + r;
    await io.moveTo({ z: high });
    io.step(`${label}: the back side`);
    await io.moveTo({ y: guess.y + clear });
    await io.moveTo({ z: below });
    const back = (await io.touch('Y', -1, 8)) - r;
    await io.moveTo({ z: high });
    io.step(`${label}: the top`);
    const y = (front + back) / 2;
    await io.moveTo({ y });
    const top = await io.touch('Z', -1, high - guess.z - R + 4);
    await io.moveTo({ z: high });
    guess = { y, z: top - (back - front) / 2 };
    return { ...guess, d: back - front };
  };
  const first: { y: number; z: number; d: number }[] = [];
  for (const x of xs) first.push(await section(x, `A${start.a.toFixed(1)}, X${x.toFixed(0)}`));
  // the bar turning sweeps a circle round the axis: lift clear of it, assuming the axis no further off Y0 Z0 than the bar's centre
  const out = Math.max(...first.map((c) => Math.hypot(c.y, c.z)));
  high = Math.max(high, R + 2 * out + 5);
  await io.moveTo({ z: high });
  await io.turn(start.a + 180);
  const second: typeof first = [];
  for (const x of [...xs].reverse()) second.unshift(await section(x, `A${(start.a + 180).toFixed(1)}, X${x.toFixed(0)}`));
  await io.moveTo({ z: high });
  await io.turn(start.a);
  const axis = xs.map((x, i) => ({ x, y: (first[i]!.y + second[i]!.y) / 2, z: (first[i]!.z + second[i]!.z) / 2 }));
  const off = xs.reduce((s, _, i) => s + Math.hypot(first[i]!.y - second[i]!.y, first[i]!.z - second[i]!.z) / 2, 0) / xs.length;
  const diameter = [...first, ...second].reduce((s, c) => s + c.d, 0) / (2 * xs.length);
  const a0 = axis[0]!;
  const a1 = axis[axis.length - 1]!;
  const span = a1.x - a0.x;
  const skew: [number, number] = span > 0 ? [((a1.y - a0.y) / span) * 100, ((a1.z - a0.z) / span) * 100] : [0, 0];
  // the free end face, at the axis' height (the bar has turned back as it was first touched)
  io.step('The end face');
  const left = start.chuckSide === 'right';
  const near = left ? a0 : a1;
  await io.moveTo({ x: left ? -edge : stock.length + edge, y: near.y });
  await io.moveTo({ z: near.z });
  const end = (await io.touch('X', left ? 1 : -1, 10)) + (left ? r : -r);
  await io.moveTo({ z: high });
  await io.moveTo({ x: near.x });
  // a flat cutter on a top sloping along X rests on its higher edge: r × the slope too high
  const z = (a0.z + a1.z) / 2 - (r * Math.abs(skew[1])) / 100;
  return { x: (a0.x + a1.x) / 2, y: (a0.y + a1.y) / 2, z, end, diameter, off, skew };
}
