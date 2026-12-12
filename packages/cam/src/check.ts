/**
 * Verifies a generated program: travel limits, the chuck, rapids into material and cuts
 * deeper than the tool can take. Runs the material model move by move, so it also yields the
 * finished part for the preview.
 */
import type { Diagnostic } from './diagnostic.ts';
import { generate, retract, withIds } from './generate.ts';
import { walk, type Move, type Program } from './program.ts';
import { alignPieces, alignmentChecks, type Aligned } from './align.ts';
import { carried } from './carry.ts';
import { plannedSeconds, segmentStats } from './planner.ts';
import { intentChecks } from './intent.ts';
import { outputChecks } from './outputs.ts';
import { cone, toolOf, type Job, type Tool, type Vec3 } from './schema.ts';
import { LatheMaterial, MillMaterial, RotaryMaterial, samplePath } from './sim.ts';
import { rotaryOf, type Round } from './ops/context.ts';
import { cuttingData } from './feeds.ts';
import { MATERIALS } from './materials.ts';

export interface Analysis {
  program: Program;
  /** The program as emitted: for the block as measured (align.ts), checked for travel and clamps too. */
  aligned: Aligned;
  diagnostics: Diagnostic[];
  /** Material after the whole program (or after `upTo` moves). */
  material: LatheMaterial | MillMaterial | RotaryMaterial | null;
  seconds: number;
  moves: number;
  /** Which program of a job with a measured finish (generate's `part`; 1 for any other job). */
  part: 1 | 2;
  /** A job with a measured finish: the operation, and the Ø it should measure after program 1. */
  measure?: { opId: string; expected: number };
}

const offBox = (q: Vec3, o: Job['obstacles'][number]) => Math.hypot(Math.max(o.x0 - q.x, 0, q.x - o.x1), Math.max(o.y0 - q.y, 0, q.y - o.y1));
/** Mill: a cylinder of radius `r` standing on its tip at `q` reaches into obstacle `o` (its outline in X/Y, from the table up to its top). The clamp check of every move; probing too. */
export const intoObstacle = (q: Vec3, r: number, o: Job['obstacles'][number]): boolean => q.z < o.top - 1e-6 && offBox(q, o) < r - 1e-6;

/** Rotary: the tool (a cylinder from its tip at p up) inside a cylinder lying along X (the bar, the chuck, the tailstock), grown by `grow`. The chuck and tailstock checks and INDEX_LOW; finding the axis too. */
export const inRound = (p: Vec3, r: number, c: Round, grow = 0): boolean => {
  const R = c.r + grow;
  const y = Math.max(0, Math.abs(p.y) - r);
  return p.x + r > c.x0 + 1e-6 && p.x - r < c.x1 - 1e-6 && y < R - 1e-6 && p.z < Math.sqrt(R * R - y * y) - 1e-6;
};

const fmt = (p: Vec3, lathe: boolean) => (lathe ? `X${(p.x * 2).toFixed(2)} Z${p.z.toFixed(2)}` : `X${p.x.toFixed(2)} Y${p.y.toFixed(2)} Z${p.z.toFixed(2)}`);

/**
 * The collet nut's radius taken when neither the tool's holder nor the spindle nose is given
 * (ROTARY_NEAR_CHUCK): an ER32 nut, Ø50, the larger and safer guess than the 17 mm of an ER20.
 */
const NUT_R = 25;

/**
 * Run the material model over the first `upTo` moves (all by default) and report problems.
 * `walls`: note where the cutter leaves walls in the material, for drawing it (MillMaterial.ex/ey); the checks do not need it.
 * `aligned`: the program as it will be emitted for the block as measured (align.ts); the clamps and
 * the travel are checked on it as well, the material on the block as drawn.
 * `part`: 2 for program 2 of a measured finish, which starts from what program 1 leaves.
 */
export function simulate(job: Job, program: Program, upTo = Infinity, o: { walls?: boolean; aligned?: Aligned; part?: 1 | 2 } = {}): { material: LatheMaterial | MillMaterial | RotaryMaterial | null; diagnostics: Diagnostic[] } {
  const docOf = (tool: Tool) => cuttingData(tool, job.workMaterial, job.machine).doc;
  const diagnostics: Diagnostic[] = [];
  const lathe = program.kind === 'lathe';
  /** Operations that take a small bite over the depth of the flutes (adaptive clearing). */
  const lightOps = new Set(withIds(job.operations).filter((o) => 'strategy' in o && o.strategy === 'adaptive').map((o) => o.id!));
  // (a later setup of a part starts from what the ones before left: carry.ts)
  // and program 2 of a measured finish from what program 1 left
  const after1 = o.part === 2 ? analyze(job, 1).material : null;
  const st = job.stock;
  const rot = rotaryOf(job);
  const material = st.kind === 'bar' ? (after1 instanceof LatheMaterial ? after1.copy() : new LatheMaterial(st)) : st.kind === 'round' ? new RotaryMaterial(st) : new MillMaterial(st, undefined, carried(job));
  if (lathe !== material instanceof LatheMaterial || (material instanceof RotaryMaterial && !rot)) return { material: null, diagnostics };
  if (!(material instanceof LatheMaterial)) material.noteWalls = !!o.walls;

  const env = job.machine.envelope;
  const chuckR = job.stock.kind === 'bar' ? (job.machine.chuckDiameter ?? job.stock.diameter * 2.5) / 2 : 0;
  const flagged = new Set<string>();
  const once = (d: Diagnostic) => {
    const key = `${d.code}:${d.opId ?? ''}`;
    if (flagged.has(key)) return;
    flagged.add(key);
    diagnostics.push(d);
  };
  if (lathe && job.machine.chuckDiameter === undefined && program.segments.length)
    once({ severity: 'warning', code: 'CHUCK_UNKNOWN', message: `The chuck's size is not set, so the chuck check guesses it as Ø${(chuckR * 2).toFixed(0)} (2.5 × the bar): set the chuck Ø in the machine settings.` });
  if (lathe && job.machine.chuckMaxRpm !== undefined)
    for (const s of program.segments)
      if (s.rpm > job.machine.chuckMaxRpm) once({ severity: 'error', code: 'CHUCK_RPM', message: `${s.label} runs the spindle at ${s.rpm} rpm, above the chuck's rated ${job.machine.chuckMaxRpm} rpm.`, opId: s.opId });
  const step = lathe ? 0.1 : Math.max(0.1, (material as MillMaterial | RotaryMaterial).cell * 0.5);
  /**
   * Mill: what stands above the cutter and is wider than it, as cylinders from a height over the
   * tip up: the holder from the typed stick-out, else from the end of the flutes (fluteLength; 0
   * when not set, the short and safe guess), the spindle nose from the holder's top. None when
   * neither is given.
   */
  const above = (tool: Tool): { dz: number; r: number; what: string }[] => {
    if (lathe || !tool) return [];
    const out: { dz: number; r: number; what: string }[] = [];
    const base = tool.stickOut ?? tool.fluteLength ?? 0;
    if (tool.holder) out.push({ dz: base, r: tool.holder.diameter / 2, what: `T${tool.id}'s holder` });
    if (job.machine.spindleNose) out.push({ dz: base + (tool.holder?.length ?? 0), r: job.machine.spindleNose.diameter / 2, what: 'The spindle nose' });
    return out.filter((s) => s.r > (tool.diameter ?? 0) / 2);
  };
  const up = (q: Vec3, dz: number): Vec3 => ({ ...q, z: q.z + dz });
  /** The holder or nose going into metal still there (the cutter's own column taken as cut): a warning, it rubs or crashes. */
  const rubs = (tool: Tool, pts: Vec3[], a: number, opId: string, index: number) => {
    if (material instanceof LatheMaterial) return;
    const top = material instanceof MillMaterial ? material.top : material.r;
    for (const s of above(tool)) {
      const wide = { ...tool, type: 'endmill' as const, diameter: s.r * 2, cornerRadius: 0 };
      const p = pts.find((q) => q.z + s.dz < top && material.hit(up(q, s.dz), wide, a));
      if (p) {
        once({ severity: 'warning', code: 'HOLDER_CLEARANCE', message: `${s.what} (Ø${s.r * 2}, from ${s.dz} mm above the tip) goes into the material near ${fmt(p, false)}: use a longer tool or a slimmer holder, or check the holder's sizes.`, opId, move: index });
        return;
      }
    }
  };
  // where the machine goes: the clamps and the travel (in work coordinates, where they really are)
  const reach = (tool: Tool, from: Vec3, pts: Vec3[], move: Move, index: number, opId: string, report = once) => {
    // obstacles (mill): the tool is a cylinder from its tip up; any move, rapids too, must keep it clear
    if (!lathe && job.obstacles.length && tool) {
      const r = (tool.diameter ?? 0) / 2;
      // ...and so must the holder and the spindle nose above it (once the cutter itself is clear)
      held: for (const s of above(tool))
        for (const o of job.obstacles) {
          const p = [from, ...pts].find((q) => q.z + s.dz < o.top - 1e-6 && offBox(q, o) < s.r - 1e-6 && !intoObstacle(q, r, o));
          if (p) {
            report({ severity: 'error', code: 'HOLDER_OBSTACLE', message: `${s.what} (Ø${s.r * 2}, from ${s.dz} mm above the tip) runs into ${o.name} (up to Z${o.top.toFixed(1)}) with the tip near ${fmt(p, false)}: keep this operation further from it, or use a longer tool.`, opId, move: index });
            break held;
          }
        }
      for (const o of job.obstacles) {
        const p = [from, ...pts].find((q) => intoObstacle(q, r, o));
        if (p) {
          report({
            severity: 'error',
            code: 'OBSTACLE',
            message: `T${tool.id} runs into ${o.name} (X${o.x0.toFixed(0)}…${o.x1.toFixed(0)} Y${o.y0.toFixed(0)}…${o.y1.toFixed(0)}, up to Z${o.top.toFixed(1)}) near ${fmt(p, false)}${move.type === 'rapid' ? ' on a rapid: raise the clearance in the machine settings above it' : ': keep this operation clear of it'}.`,
            opId,
            move: index,
          });
          break;
        }
      }
    }

    for (const p of pts) {
      const out = p.x < env.min.x - 1e-6 || p.x > env.max.x + 1e-6 || p.z < env.min.z - 1e-6 || p.z > env.max.z + 1e-6 || (!lathe && (p.y < env.min.y - 1e-6 || p.y > env.max.y + 1e-6));
      if (out) {
        report({ severity: 'error', code: 'OUT_OF_RANGE', message: `Move to ${fmt(move.to, lathe)} leaves the machine's travel.`, opId, move: index });
        break;
      }
    }
  };
  let prevType: string | null = null;

  for (const { seg, index, from, a, move } of walk(program)) {
    if (index >= upTo) break;
    const segment = program.segments[seg]!;
    const opId = segment.opId;
    const tool = toolOf(job, segment.tool) as Tool;
    const pts = samplePath(from, move, step);
    reach(tool, from, pts, move, index, opId);
    if ('a' in move && move.a !== undefined && move.a !== a) {
      const moved = move.type !== 'rapid' || Math.hypot(move.to.x - from.x, move.to.y - from.y, move.to.z - from.z) > 1e-9;
      // indexed work: A turns alone, on a rapid, with the tool where it is
      if (moved) once({ severity: 'error', code: 'INDEX_MOVES', message: `A turn to ${move.a}° is made together with a move of the tool: A must turn alone, on a rapid.`, opId, move: index });
      // ...and clear of all that turns with it
      else if (!rot || inRound(from, (tool?.diameter ?? 0) / 2, rot.bar, job.machine.clearance) || inRound(from, (tool?.diameter ?? 0) / 2, rot.chuck, job.machine.clearance))
        once({ severity: 'error', code: 'INDEX_LOW', message: `A turns to ${move.a}° with T${tool?.id} at ${fmt(from, false)}, ${rot ? `inside what turns with it: rise to Z${rot.clear} first` : 'but this job has no rotary'}.`, opId, move: index });
    }
    // the angle as the machine is told it (negated for top-to-front), within the rotary's travel
    const travel = job.machine.rotary?.travel;
    const said = 'a' in move && move.a !== undefined ? (job.machine.rotary?.positive === 'top-to-front' ? -move.a : move.a) : undefined;
    if (said !== undefined && travel && travel !== 'continuous' && (said < travel.min - 1e-9 || said > travel.max + 1e-9))
      once({ severity: 'error', code: 'A_RANGE', message: `A turns to ${said}°, outside the rotary's travel ${travel.min}…${travel.max}°.`, opId, move: index });
    if (rot && tool) {
      const r = (tool.diameter ?? 0) / 2;
      const p = [from, ...pts].find((q) => inRound(q, r, rot.chuck));
      const t = rot.tail && [from, ...pts].find((q) => inRound(q, r, rot.tail!));
      for (const [c, what] of [[rot.chuck, "the rotary's chuck"], [rot.tail, 'the tailstock']] as const)
        for (const s of c ? above(tool) : []) {
          const q = [from, ...pts].find((q) => inRound(up(q, s.dz), s.r, c!));
          if (q && !p && !t) once({ severity: 'error', code: 'HOLDER_OBSTACLE', message: `${s.what} (Ø${s.r * 2}, from ${s.dz} mm above the tip) runs into ${what} with the tip near ${fmt(q, false)}: keep it clear of ${c === rot.chuck ? 'the jaws' : 'it'}, or use a longer tool.`, opId, move: index });
        }
      // the holder's size unknown: a cut whose cutter edge comes within a nut's radius of the jaws, with
      // the nut (from the typed stick-out over the tip, else from the tip) below the chuck's top
      const jaw = rot.chuck.x0 > 0 ? rot.chuck.x0 : rot.chuck.x1;
      const nut = tool.stickOut ?? 0;
      const near = !p && move.type !== 'rapid' && !above(tool).length && pts.find((q) => q.z + nut < rot.chuck.r && Math.abs(q.x - jaw) - r < NUT_R);
      if (near) once({ severity: 'warning', code: 'ROTARY_NEAR_CHUCK', message: `T${tool.id} cuts ${(Math.abs(near.x - jaw) - r).toFixed(1)} mm from the rotary's jaws, below the chuck's top, near ${fmt(near, false)}: its collet nut${nut ? ` (from ${nut} mm above the tip)` : ''} may meet the chuck. Keep the cut further from the jaws, or give the tool's holder Ø and length (or the spindle nose) so the exact check runs.`, opId, move: index });
      if (p) once({ severity: 'error', code: 'ROTARY_CHUCK', message: `T${tool.id} runs into the rotary's chuck (Ø${rot.chuck.r * 2}, X${rot.chuck.x0} to X${rot.chuck.x1}) near ${fmt(p, false)}: keep it clear of the jaws.`, opId, move: index });
      if (t) once({ severity: 'error', code: 'TAILSTOCK', message: `T${tool.id} runs into the tailstock (its centre and barrel, Ø${rot.tail!.r * 2}, X${rot.tail!.x0} to X${rot.tail!.x1}) near ${fmt(t, false)}: keep the cuts on the bar, clear of its free end.`, opId, move: index });
    }
    if (lathe) {
      const lm = material as LatheMaterial;
      const [lo] = LatheMaterial.footprint(tool);
      const nearChuck = pts.find((p) => p.z + lo < lm.chuckZ + 0.5 && p.x < chuckR + 1);
      if (nearChuck) once({ severity: 'error', code: 'CHUCK', message: `Tool reaches the chuck at ${fmt(nearChuck, true)} (jaws at Z${lm.chuckZ.toFixed(1)}).`, opId, move: index });
    }

    // below the block is what it sits on: the table, a vise bed, parallels
    if (!lathe && job.stock.kind === 'block' && move.to.z < job.stock.top - job.stock.z - 1e-6) {
      const bottom = job.stock.top - job.stock.z;
      once({
        severity: 'warning',
        code: 'BELOW_STOCK',
        message: `T${tool.id} goes to Z${move.to.z.toFixed(2)}, ${(bottom - move.to.z).toFixed(2)} mm below the block's bottom (Z${bottom.toFixed(2)}): into whatever it sits on. Put a sacrificial plate under it, or parallels clear of this spot.`,
        opId,
        move: index,
      });
    }

    if (move.type === 'rapid') {
      // pulling out of the thread groove just cut: the model has no helix to know it is clear
      const fromThread = prevType === 'thread';
      prevType = move.type;
      if (fromThread) continue;
      rubs(tool, pts, a, opId, index);
      for (const p of pts) {
        const h = material.hit(p, tool, a);
        if (h) {
          once({ severity: 'error', code: 'RAPID_IN_MATERIAL', message: `Rapid move runs ${h.depth.toFixed(2)} mm into material near ${fmt(p, lathe)}.`, opId, move: index });
          break;
        }
      }
      continue;
    }

    prevType = move.type;
    // a thread is a groove too shallow to change the stock outline the model keeps
    if (move.type === 'thread') continue;

    if (material instanceof LatheMaterial) {
      // an internal tool cuts outwards from the bore: more than a pass deep means there was no hole
      // (a mostly radial move faces a bottom shoulder: its depth is axial, not judged here)
      if (tool.internal && Math.abs(move.to.z - from.z) >= Math.abs(move.to.x - from.x)) {
        const limit = docOf(tool) * 2 + 0.1;
        // judged 0.5 mm behind the tip, where the previous pass has certainly been
        const bore = (z: number) => material.boreAt(z + 0.5);
        const deep = pts.find((p) => p.x - bore(p.z) > limit && material.radiusAt(p.z + 0.5) > bore(p.z) + 0.02);
        if (deep) once({ severity: 'error', code: 'BORE_SOLID', message: `T${tool.id} cuts ${(deep.x - bore(deep.z)).toFixed(2)} mm into solid material near ${fmt(deep, true)}: drill or bore the hole first (or check its diameter).`, opId, move: index });
      }
      let prev = from;
      for (const p of pts) {
        material.cut(prev, p, tool);
        prev = p;
      }
    } else {
      // plunging straight down into material needs a centre-cutting tool
      const plunge = move.type === 'feed' && Math.abs(move.to.x - from.x) < 1e-6 && Math.abs(move.to.y - from.y) < 1e-6 && move.to.z < from.z;
      if (plunge && tool.type === 'endmill' && tool.centerCutting === false && material.hit(move.to, tool, a)) {
        once({ severity: 'error', code: 'PLUNGE', message: `T${tool.id} is not centre-cutting but plunges into material at ${fmt(move.to, false)}.`, opId, move: index });
      }
      // a thread mill goes down a hole that is already there
      if (plunge && tool.type === 'threadmill' && material.hit(move.to, tool, a)) {
        once({ severity: 'error', code: 'THREAD_NO_HOLE', message: `T${tool.id} goes down into solid material at ${fmt(move.to, false)}: drill the core hole first (for an internal thread, its diameter less the pitch).`, opId, move: index });
      }
      const depth = material.cutPath(pts, tool, a);
      // the paths are for the tip: a corner radius stays where a floor meets a wall
      const cr = tool.type === 'endmill' ? (tool.cornerRadius ?? 0) : 0;
      if (cr > 0 && depth > 0.02)
        once({ severity: 'note', code: 'CORNER_RADIUS', message: `T${tool.id} has R${+cr.toFixed(3)} corners and its paths are for the tip: floors keep R${+cr.toFixed(3)} where they meet a wall${cr >= (tool.diameter ?? 0) / 2 ? ', and are rounded between passes' : ''}.`, opId, move: index });
      rubs(tool, [from, ...pts], a, opId, index);
      const limit = tool.fluteLength ?? Infinity;
      if (depth > limit + 0.05) once({ severity: 'error', code: 'TOO_DEEP', message: `Cut is ${depth.toFixed(2)} mm deep; T${tool.id}'s flutes are ${limit} mm.`, opId, move: index });
      else if (tool.type === 'chamfer') {
        // a pointed cutter buried more than half its cone while it travels: it is cutting a groove,
        // not an edge (straight down is a spot: that is what its cone is for)
        if (plunge) continue;
        const { height } = cone(tool);
        if (depth > height / 2 + 0.05) once({ severity: 'warning', code: 'DOC_HIGH', message: `T${tool.id} is ${depth.toFixed(2)} mm deep in material, more than half its cone (${(height / 2).toFixed(2)} mm): for a chamfer, cut the wall beside the edge first; for engraving, go shallower.`, opId, move: index });
      } else if (tool.type === 'threadmill') {
        // its depth of cut is the thread's, set by the passes
      } else if (lightOps.has(opId)) {
        // a small bite beside the cutter over the depth of its flutes: the depth is the point (TOO_DEEP still holds)
      } else if (!plunge && depth > docOf(tool) * 1.5 + 0.05)
        once({ severity: 'warning', code: 'DOC_HIGH', message: `Side cut is ${depth.toFixed(2)} mm deep; T${tool.id} in ${MATERIALS[job.workMaterial].name.toLowerCase()} should take about ${docOf(tool)} mm per pass.`, opId, move: index });
    }
  }
  if (o.aligned && o.aligned.program !== program) {
    // its moves told by the drawn move they came from (followed cuts went out in pieces)
    const drawnOf = o.aligned.pieces?.flatMap((n, i) => Array<number>(n).fill(i));
    const turned = (d: Diagnostic) => once({ ...d, message: `${d.message.slice(0, -1)}, with the block as measured.` });
    for (const { seg, index, from, move } of walk(o.aligned.program)) {
      const segment = o.aligned.program.segments[seg]!;
      reach(toolOf(job, segment.tool) as Tool, from, samplePath(from, move, step), move, drawnOf?.[index] ?? index, segment.opId, turned);
    }
  }
  return { material, diagnostics };
}

/**
 * Mill: per tool, the lowest its tip goes and the least stick-out that keeps the holder above the
 * highest thing it passes (the block's top or the clamps; round stock: the bar, the rotary's chuck,
 * a tailstock), rounded up to 0.5 mm plus 2 mm. The setup sheet's "at least N mm out of the holder".
 */
export function stickOutNeeded(job: Job, program: Program): Map<number, { zMin: number; need: number }> {
  const out = new Map<number, { zMin: number; need: number }>();
  if (job.machine.kind === 'lathe') return out;
  const st = job.stock;
  const rot = rotaryOf(job);
  const round = st.kind === 'round' ? Math.max(st.diameter / 2, rot?.chuck.r ?? 0, rot?.tail?.r ?? 0) : 0;
  const highest = Math.max(st.kind === 'block' ? st.top : round, ...job.obstacles.map((o) => o.top));
  segmentStats(program, job.machine).forEach((g, i) => {
    const tool = program.segments[i]!.tool;
    const zMin = Math.min(g.zMin, out.get(tool)?.zMin ?? Infinity);
    if (Number.isFinite(zMin)) out.set(tool, { zMin, need: Math.max(0, Math.ceil((highest - zMin) * 2) / 2) + 2 });
  });
  return out;
}

/** A typed stick-out shorter than the program needs (STICKOUT_SHORT): the holder comes down onto the work. */
function stickOutChecks(job: Job, program: Program): Diagnostic[] {
  return [...stickOutNeeded(job, program)].flatMap(([id, { need }]) => {
    const t = toolOf(job, id);
    return t?.stickOut !== undefined && t.stickOut < need
      ? [{ severity: 'warning' as const, code: 'STICKOUT_SHORT', message: `T${id} is set to stand ${t.stickOut} mm out of its holder, but the program needs at least ${need} mm to keep the holder above the work: set it out further, or correct the stick-out.` }]
      : [];
  });
}

/** The last few analyses, by the whole job (its only input), so an equal job is not worked out again. Shared: read them, never change them. */
const recent = new Map<string, Analysis>();
// (NaN and Infinity would both write as null)
const jobKey = (job: Job) => JSON.stringify(job, (_, v) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : v));

/** Generate + simulate: everything the UI and the agent need to judge a job (`part`: see generate). */
export function analyze(job: Job, part: 1 | 2 = 1): Analysis {
  const key = `${part}:${jobKey(job)}`;
  const hit = recent.get(key);
  recent.delete(key);
  const a = hit ?? work(job, part);
  recent.set(key, a);
  if (recent.size > 4) recent.delete(recent.keys().next().value!);
  return a;
}

/** analyze without the cache of recent jobs (a search tries many, each once). */
export function work(job: Job, part: 1 | 2): Analysis {
  const gen = generate(job, part);
  const aligned = alignPieces(job, gen.program);
  const sim = simulate(job, gen.program, Infinity, { aligned, part });
  let moves = 0;
  for (const s of gen.program.segments) moves += s.moves.length;
  return {
    program: gen.program,
    aligned,
    // (program 1 of a measured finish does not make the finished part: the contract is program 2's)
    diagnostics: [...gen.diagnostics, ...sim.diagnostics, ...stickOutChecks(job, gen.program), ...alignmentChecks(job, gen.program), ...outputChecks(job, gen.program), ...(gen.measure && part === 1 ? [] : intentChecks(job, sim))],
    material: sim.material,
    seconds: plannedSeconds(gen.program, job.machine),
    moves,
    part,
    ...(gen.measure && { measure: gen.measure }),
  };
}

/** The diagnostics (or sheet problems) that block: the program must not run with any of them. */
export const errorsOf = <T extends { severity: string }>(d: T[]): T[] => d.filter((x) => x.severity === 'error');
export const hasErrors = (d: { severity: string }[]) => errorsOf(d).length > 0;

/**
 * Starting again at segment `seg` (after a stop, a broken tool): the program as it will then run,
 * and what the checks say about it. Everything before `seg` is taken as done (its material gone);
 * the tool comes to `seg` from the home position, not from where the segment before ended, so
 * that way is put into the program (the segment before now ends at home) and checked like any
 * other. Emit the result (its `aligned`) with `fromSegment: seg`. `firstMove`: the index of `seg`'s first move.
 * `part`: the program's part (see generate).
 */
export function resumeFrom(job: Job, program: Program, seg: number, part: 1 | 2 = 1): { program: Program; aligned: Aligned; diagnostics: Diagnostic[]; firstMove: number; added: number } {
  if (seg <= 0 || seg >= program.segments.length) {
    const aligned = alignPieces(job, program);
    return { program, aligned, diagnostics: simulate(job, program, Infinity, { aligned, part }).diagnostics, firstMove: 0, added: 0 };
  }
  const before = program.segments[seg - 1]!;
  let end = program.home;
  for (let i = seg - 1; i >= 0; i--) {
    const last = program.segments[i]!.moves.at(-1);
    if (last) {
      end = last.to;
      break;
    }
  }
  const way = retract(end, program.home);
  const segments = program.segments.map((s, i) => (i === seg - 1 ? { ...before, moves: [...before.moves, ...way] } : s));
  const joined: Program = { ...program, segments };
  let firstMove = 0;
  for (let i = 0; i < seg; i++) firstMove += segments[i]!.moves.length;
  // what matters is what will be run: the way from home into the segment, and everything after
  const aligned = alignPieces(job, joined);
  const diagnostics = simulate(job, joined, Infinity, { aligned, part }).diagnostics.filter((d) => d.move === undefined || d.move >= firstMove - way.length);
  return { program: joined, aligned, diagnostics, firstMove, added: way.length };
}
