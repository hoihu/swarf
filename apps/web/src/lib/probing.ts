/**
 * The parts of probing that need no controller: when a routine refuses to start, and finding the
 * rotary's axis on round stock from the touches (docs/4th-axis-plan.md, section 2, "Setting up at
 * the machine", steps 2 to 4); the centre of a bore or a boss as X0 Y0. probe.svelte.ts runs them with the guarded G38 moves; the tests with
 * the simulated bar.
 */
import { inRound, intoObstacle, samplePath, type Job, type Round } from '@swarf/cam';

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

/** What the job knows stands on the table (work coordinates as the zero being probed will put them), and how far to keep from it (the machine's clearance). */
export interface Clearance {
  obstacles: readonly Job['obstacles'][number][];
  margin: number;
  /** Round stock in the rotary (rotaryOf): the bar, the chuck and the tailstock, with X0 the bar's left end and Y0 Z0 on the axis. */
  rotary?: { bar: Round; chuck: Round; tail?: Round };
}

type P = { x: number; y: number; z: number };

/**
 * A routine's moves checked before any is made: `run` on the part as the routine expects to find
 * it (`solid`: the cutter, tip at p, touches it), with the new X0 Y0 where it starts. Every move, and
 * each touch's whole search plus the 1 mm the slow second touch may go beyond, swept with the
 * clamp check of the toolpaths, the cutter grown by the margin; the rotary's chuck and tailstock
 * with the round-body test of the toolpaths, and A turned only with the cutter clear of what turns
 * (the bar and the chuck grown by the margin, as INDEX_LOW). Throws, naming the obstacle and the
 * move, if one is in the way. `zero`: where the job's X0 Y0 is (the start for a zero being probed).
 */
async function keepClear(clear: Clearance | undefined, start: P, r: number, solid: (p: P) => boolean, run: (io: Toucher) => Promise<unknown>, zero: { x: number; y: number } = start): Promise<void> {
  if (!clear?.obstacles.length && !clear?.rotary) return;
  const p = { ...start };
  let step = 'Getting into position';
  const rot = clear.rotary;
  const rounds = [...(rot ? [[rot.chuck, "The rotary's chuck"] as const] : []), ...(rot?.tail ? [[rot.tail, 'The tailstock'] as const] : [])];
  const job = (q: P) => ({ x: q.x - zero.x, y: q.y - zero.y, z: q.z });
  const at = (q: P) => `X${q.x.toFixed(2)} Y${q.y.toFixed(2)} Z${q.z.toFixed(2)}${zero === start ? ' (X0 Y0 where it starts)' : ''}`;
  const refuse = (what: string, why: string, q: P, fix = 'take it out of the way, start elsewhere') =>
    new Error(`${what} is in the way: ${/^[A-Z][a-z]/.test(step) ? step[0]!.toLowerCase() + step.slice(1) : step}, ${why}, the cutter would pass closer than ${clear.margin} mm to it near ${at(q)}. Nothing has moved: ${fix} or set this zero by hand.`);
  const sweep = (to: P, what: string) => {
    for (const q of [p, ...samplePath(p, { type: 'feed', to, f: 0 }, 0.1)].map(job)) {
      const o = clear.obstacles.find((o) => intoObstacle(q, r + clear.margin, o));
      if (o) throw refuse(`${o.name} (X${o.x0}…${o.x1} Y${o.y0}…${o.y1}, up to Z${o.top})`, what, q);
      const c = rounds.find(([c]) => inRound(q, r + clear.margin, c));
      if (c) throw refuse(`${c[1]} (Ø${c[0].r * 2}, X${c[0].x0}…${c[0].x1})`, what, q);
    }
  };
  await run({
    async moveTo(to) {
      const q = { ...p, ...to };
      sweep(q, `going to ${at(job(q))}`);
      Object.assign(p, q);
    },
    async touch(axis, dir, dist) {
      const k = axis.toLowerCase() as 'x' | 'y' | 'z';
      sweep({ ...p, [k]: p[k] + dir * (dist + 1) }, `touching ${dir > 0 ? '+' : '−'}${axis}`);
      let t = 0;
      while (t < dist && !solid({ ...p, [k]: p[k] + dir * t })) t += 0.01;
      const hit = p[k] + dir * t;
      p[k] = hit - dir;
      return hit;
    },
    async turn(a) {
      if (!rot) throw new Error('No turning here.');
      const q = job(p);
      if (inRound(q, r, rot.bar, clear.margin) || inRound(q, r, rot.chuck, clear.margin)) throw refuse('What turns with A (the bar and the chuck)', `turning A to ${a.toFixed(1)}°`, q, 'start higher');
    },
    step: (text) => (step = text),
  });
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
 * With `clear`: first gone through on the bar as expected (X0 its left end, its axis on Y0 Z0;
 * from X Y where it starts, over the bar's middle if not given), refused before anything moves
 * if it would come near the chuck, the tailstock or an obstacle (keepClear).
 */
export async function findAxis(io: Toucher, stock: { diameter: number; length: number }, r: number, start: { x?: number; y?: number; z: number; a: number; chuckSide: 'left' | 'right' }, clear?: Clearance): Promise<AxisResult> {
  const bar = { x0: 0, x1: stock.length, r: stock.diameter / 2 };
  await keepClear(clear, { x: start.x ?? stock.length / 2, y: start.y ?? 0, z: start.z }, r, (q) => inRound(q, r, bar), (plan) => axis(plan, stock, r, start), { x: 0, y: 0 });
  return axis(io, stock, r, start);
}

async function axis(io: Toucher, stock: { diameter: number; length: number }, r: number, start: { z: number; a: number; chuckSide: 'left' | 'right' }): Promise<AxisResult> {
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

/** The front-left corner and the top (work coordinates before the new zero); the front edge against X, degrees (counter-clockwise positive). */
export interface CornerResult {
  x: number;
  y: number;
  z: number;
  angle: number;
}

/**
 * The front-left corner of a block (stock itself, clip on it): start with the cutter above the
 * corner, within a few millimetres, higher than the top. Touches the top, the left side once and
 * the front side twice (for its angle), each side from r + 6 mm out.
 */
export async function findCorner(io: Toucher, stock: { x: number; y: number; z: number; top: number }, r: number, start: P, clear?: Clearance): Promise<CornerResult> {
  const { x: sx, y: sy, z: safe } = start;
  if (safe < stock.top + 2) throw new Error(`Start above the top (at least Z${stock.top + 2}), over the front-left corner.`);
  // planned on the block with its corner under the start, and the way back to the new X0 Y0 after (probe.svelte.ts)
  const block = (q: P) => q.z <= stock.top && q.z >= stock.top - stock.z && q.x > sx - r && q.x < sx + stock.x + r && q.y > sy - r && q.y < sy + stock.y + r;
  await keepClear(clear, start, r, block, async (plan) => {
    await corner(plan, stock, r, start);
    await plan.moveTo({ z: stock.top + 5 });
    await plan.moveTo({ x: sx, y: sy });
  });
  return corner(io, stock, r, start);
}

async function corner(io: Toucher, stock: { x: number; z: number; top: number }, r: number, start: P): Promise<CornerResult> {
  const { x: sx, y: sy, z: safe } = start;
  // the top, a little inside the corner
  io.step('Touching the top');
  await io.moveTo({ x: sx + 6, y: sy + 6 });
  const top = await io.touch('Z', -1, safe - stock.top + 6);
  const depth = top - Math.min(3, stock.z / 3);
  const clear = r + 6;
  // the left side, once; the front side, twice
  const side = async (at: { x: number; y: number }, axis: 'X' | 'Y'): Promise<number> => {
    await io.moveTo({ z: top + 3 });
    await io.moveTo(at);
    await io.moveTo({ z: depth });
    const v = await io.touch(axis, 1, 12);
    await io.moveTo({ z: top + 3 });
    return v + r;
  };
  io.step('Touching the left side');
  const yl = sy + 8;
  const xl = await side({ x: sx - clear, y: yl }, 'X');
  io.step('Touching the front side (1 of 2)');
  const x1 = sx + 8;
  const y1 = await side({ x: x1, y: sy - clear }, 'Y');
  io.step('Touching the front side (2 of 2)');
  const x2 = sx + Math.min(stock.x - 16, 50);
  const y2 = await side({ x: x2, y: sy - clear }, 'Y');
  // the front edge's direction; the left edge square to it, through the touched point
  const a = Math.atan2(y2 - y1, x2 - x1);
  const d: [number, number] = [Math.cos(a), Math.sin(a)];
  // corner = front line ∩ left line: p1 + t d = pl + s (−d_y, d_x)
  const nrm: [number, number] = [-d[1], d[0]];
  const den = d[0] * nrm[1] - d[1] * nrm[0];
  const t = ((xl - x1) * nrm[1] - (yl - y1) * nrm[0]) / den;
  // the touch on the left side was at yl, not at the corner: corrected for the angle
  return { x: x1 + t * d[0], y: y1 + t * d[1], z: top, angle: (a * 180) / Math.PI };
}

export interface CentreResult {
  /** The centre, work coordinates before the new zero. */
  x: number;
  y: number;
  /** Diameter measured along X and along Y; their mean; how far they differ (out of round). */
  dx: number;
  dy: number;
  diameter: number;
  round: number;
}

/** A bore or boss to find: its nominal diameter, the work Z to touch at, the work Z to travel at (above its top), the cutter's radius. */
export interface CentreJob {
  nominal: number;
  depth: number;
  clear: number;
  r: number;
}

type Start = { x: number; y: number; z: number } | undefined;

/** Why finding a centre must not start: the routine's refusal first, then what is specific to bores and bosses. */
function centreRefusal(kind: 'bore' | 'boss', s: Parameters<typeof refusal>[0], job: CentreJob, start: Start): string | null {
  const no = refusal(s);
  if (no) return no;
  if (!start || ![start.x, start.y, start.z].every(Number.isFinite)) return 'No start position: bring the cutter over the centre first.';
  if (!(job.r > 0)) return 'Choose the cutter that touches.';
  if (kind === 'bore' && !(job.nominal > 2 * job.r + 1)) return `The bore must be bigger than the cutter: more than Ø${(2 * job.r + 1).toFixed(1)} with this one.`;
  if (!(job.nominal > 0)) return 'Type the nominal diameter.';
  if (!(job.clear > job.depth)) return 'The probe depth must be below the top.';
  if (start.z < job.clear) return `Start above the top (at least Z${job.clear.toFixed(1)}), over the ${kind === 'bore' ? 'bore' : 'boss'}'s centre.`;
  return null;
}

/** A touch that finds nothing stops the routine with what that likely means (the controller is in alarm then: nothing more moves). */
async function touch(io: Toucher, axis: 'X' | 'Y', dir: 1 | -1, dist: number, hint: string): Promise<number> {
  try {
    return await io.touch(axis, dir, dist);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    throw new Error(/nothing touched/i.test(m) ? `Nothing touched going ${dir > 0 ? '+' : '−'}${axis} within ${dist.toFixed(1)} mm: ${hint} No zero was set.` : m);
  }
}

/**
 * The centre of a round bore: start above it, near its centre (within a few mm), higher than the
 * top. Down to `depth` inside; touches +X and −X, goes to the middle, touches +Y and −Y, goes to
 * the middle, then +X and −X again from there: the first X chord need not pass through the centre,
 * the second does. Up to the clear height over the centre at the end.
 */
export async function findBore(io: Toucher, job: CentreJob, start: Start, s: Parameters<typeof refusal>[0], clear?: Clearance): Promise<CentreResult> {
  const no = centreRefusal('bore', s, job, start);
  if (no) throw new Error(no);
  await keepClear(clear, start!, job.r, (q) => q.z < job.clear && Math.hypot(q.x - start!.x, q.y - start!.y) + job.r >= job.nominal / 2, (plan) => bore(plan, job, start!));
  return bore(io, job, start!);
}

async function bore(io: Toucher, job: CentreJob, start: P): Promise<CentreResult> {
  const { r, nominal } = job;
  const reach = nominal / 2 + 3;
  const hint = `is the bore much bigger than Ø${nominal}, or the cutter not inside it?`;
  const c = { x: start.x, y: start.y };
  const across = async (axis: 'X' | 'Y'): Promise<number> => {
    const k = axis === 'X' ? 'x' : 'y';
    io.step(`Touching the wall, ${axis}`);
    const plus = (await touch(io, axis, 1, reach, hint)) + r;
    await io.moveTo({ [k]: c[k] });
    const minus = (await touch(io, axis, -1, reach, hint)) - r;
    c[k] = (plus + minus) / 2;
    await io.moveTo({ [k]: c[k] });
    return plus - minus;
  };
  await io.moveTo({ z: job.clear });
  await io.moveTo(c);
  await io.moveTo({ z: job.depth });
  await across('X');
  const dy = await across('Y');
  const dx = await across('X');
  await io.moveTo({ z: job.clear });
  return { ...c, dx, dy, diameter: (dx + dy) / 2, round: Math.abs(dx - dy) };
}

/**
 * The centre of a round boss: start above it, near its centre, higher than its top. Each side
 * from outside (nominal radius + 5 mm + the cutter's radius out), down to `depth`, touching
 * inwards, and up to the clear height before moving on: never over the boss below it. +X and −X,
 * +Y and −Y through the middle found, then X again through the centre.
 */
export async function findBoss(io: Toucher, job: CentreJob, start: Start, s: Parameters<typeof refusal>[0], clear?: Clearance): Promise<CentreResult> {
  const no = centreRefusal('boss', s, job, start);
  if (no) throw new Error(no);
  await keepClear(clear, start!, job.r, (q) => q.z < job.clear && Math.hypot(q.x - start!.x, q.y - start!.y) < job.nominal / 2 + job.r, (plan) => boss(plan, job, start!));
  return boss(io, job, start!);
}

async function boss(io: Toucher, job: CentreJob, start: P): Promise<CentreResult> {
  const { r, nominal } = job;
  const out = nominal / 2 + 5 + r;
  const reach = 5 + 3;
  const hint = `is the boss much smaller than Ø${nominal}, or the start not over its centre?`;
  const c = { x: start.x, y: start.y };
  const side = async (axis: 'X' | 'Y', dir: 1 | -1): Promise<number> => {
    const k = axis === 'X' ? 'x' : 'y';
    await io.moveTo({ z: job.clear });
    await io.moveTo({ ...c, [k]: c[k] + dir * out });
    await io.moveTo({ z: job.depth });
    const v = (await touch(io, axis, dir > 0 ? -1 : 1, reach, hint)) - dir * r;
    await io.moveTo({ z: job.clear });
    return v;
  };
  const across = async (axis: 'X' | 'Y'): Promise<number> => {
    io.step(`Touching the side, ${axis}`);
    const plus = await side(axis, 1);
    const minus = await side(axis, -1);
    c[axis === 'X' ? 'x' : 'y'] = (plus + minus) / 2;
    return plus - minus;
  };
  await across('X');
  const dy = await across('Y');
  const dx = await across('X');
  await io.moveTo(c);
  return { ...c, dx, dy, diameter: (dx + dy) / 2, round: Math.abs(dx - dy) };
}
