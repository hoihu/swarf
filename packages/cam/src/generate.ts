/**
 * Job → Program: one segment per operation, in order. Problems that make an operation
 * impossible become error diagnostics (that operation is then left out); the rest of the job
 * still generates, so the user and the agent see all issues at once.
 */
import type { Diagnostic } from './diagnostic.ts';
import { cutting } from './feeds.ts';
import { fitArcs } from './arcfit.ts';
import { generateLathe, latheSpeedDiameter } from './ops/lathe.ts';
import { generateMill } from './ops/mill.ts';
import { latheSafe, millSafeZ, rotaryOf } from './ops/context.ts';
import { CamError, v, type Move, type Program, type Segment } from './program.ts';
import { fillThread } from './standards.ts';
import { simulate } from './check.ts';
import { restMoves } from './rest.ts';
import { OP_MACHINE, OP_TOOLS, cone, toolOf, type Job, type Operation, type Tool, type Vec3 } from './schema.ts';

export interface Generated {
  program: Program;
  diagnostics: Diagnostic[];
  /** A job with a measured finish: the operation, and the Ø it should measure after program 1. */
  measure?: { opId: string; expected: number };
}

/** How far (± mm on the diameter) a reading may say the tool is off before it is an error. */
const MEASURE_BOUND = 0.3;

/** Ids for operations that have none ("op1", "op2", …, never reusing one). */
export function withIds(ops: Operation[]): Operation[] {
  const used = new Set(ops.map((o) => o.id).filter(Boolean));
  let n = 1;
  return ops.map((o) => {
    if (o.id) return o;
    while (used.has(`op${n}`)) n++;
    used.add(`op${n}`);
    return { ...o, id: `op${n}` };
  });
}

function homeOf(job: Job): Vec3 {
  if (job.machine.kind === 'lathe') {
    const s = latheSafe(job);
    return v(s.x + 5, 0, s.z + 20);
  }
  // above the rapids' height, and above everything known to stand on the table
  const over = Math.max(-Infinity, ...job.obstacles.map((o) => o.top)) + job.machine.clearance;
  // a rotary job: over the middle of the bar on the axis, above all that turns with A
  const rot = rotaryOf(job);
  if (rot) return v(rot.bar.x1 / 2, 0, Math.max(millSafeZ(job) + 10, over, rot.clear));
  return v(0, 0, Math.max(millSafeZ(job) + 10, over));
}

/**
 * From where an operation ends to the home position, as moves like any other (so the checks and
 * the preview see them): along Z first (the mill straight up; the lathe away from the chuck, which
 * also draws a boring bar out of its bore), then across.
 */
export function retract(from: Vec3, home: Vec3): Move[] {
  const out: Move[] = [];
  if (Math.abs(from.z - home.z) > 1e-9) out.push({ type: 'rapid', to: v(from.x, from.y, home.z) });
  if (Math.abs(from.x - home.x) > 1e-9 || Math.abs(from.y - home.y) > 1e-9) out.push({ type: 'rapid', to: home });
  return out;
}

type CircleRef = { circles?: { shape: string; diameter: number } | undefined; pattern?: Extract<Operation, { type: 'mill_drill' }>['pattern'] };
const patternLabel = (p: NonNullable<CircleRef['pattern']>) => (p.kind === 'circle' ? `${p.count} × on Ø${p.diameter}` : `${p.nx} × ${p.ny} grid`);
const atCircles = (o: CircleRef) => (o.pattern ? `, ${patternLabel(o.pattern)}` : o.circles ? ` at the Ø${o.circles.diameter} circles of ${o.circles.shape}` : '');
/** An angle taken round to 0 ≤ a < 360, three decimals. */
const wrap = (a: number) => {
  const r = Math.round((((a % 360) + 360) % 360) * 1000) / 1000;
  return r === 360 ? 0 : r;
};
type Turned = { a?: number | undefined; around?: { count: number; start: number } | undefined };
/** The angles an operation is done at on round stock, rising from 0 (none given: 0). */
const anglesOf = (o: Turned) => (o.around ? Array.from({ length: o.around.count }, (_, i) => wrap(o.around!.start + (360 * i) / o.around!.count)).sort((p, q) => p - q) : [wrap(o.a ?? 0)]);
const atAngles = (o: Turned) => (o.a !== undefined || o.around ? `, at ${anglesOf(o).map((a) => `${a}°`).join(', ')}` : '');
const holeCount = (o: CircleRef & { points?: unknown[] | undefined }) => (o.pattern ? patternLabel(o.pattern) : o.circles ? `the Ø${o.circles.diameter} holes of ${o.circles.shape}` : `${o.points?.length ?? 0} hole(s)`);

export function opLabel(op: Operation): string {
  if (op.label) return op.label;
  switch (op.type) {
    case 'lathe_face':
      return `Face to Z${op.z}`;
    case 'lathe_turn':
      return `Turn Ø${op.diameter} to Z${op.zEnd}`;
    case 'lathe_profile': {
      if (!op.points) return `Profile from ${op.shape ?? 'a drawing'}`;
      const ds = op.points.map((p) => p.d).filter((d) => d > 0);
      return `Profile Ø${Math.min(...ds)}–Ø${Math.max(...ds)} to Z${op.points.at(-1)!.z}`;
    }
    case 'lathe_chamfer':
      return `Chamfer ${op.size}×45° at Ø${op.diameter}`;
    case 'lathe_groove':
      return `Groove Ø${op.diameter} × ${op.width} at Z${op.z}`;
    case 'lathe_partoff':
      return `Part off at Z${op.z}`;
    case 'lathe_thread': {
      const t = fillThread(op).op;
      const starts = t.starts > 1 ? `, ${t.starts} starts` : '';
      const size = op.standard ? `${op.standard} (pitch ${t.pitch}${starts})` : `M${t.diameter}×${t.starts > 1 ? `Ph${t.pitch * t.starts}P${t.pitch}${starts}` : t.pitch}`;
      return `${op.side === 'internal' ? 'Internal thread' : 'Thread'} ${size} to Z${op.zEnd}`;
    }
    case 'lathe_bore':
      return `Bore Ø${op.diameter} to Z${op.zEnd}`;
    case 'lathe_drill':
      return `Drill ${op.depth} deep on centre`;
    case 'mill_face': {
      if (op.x0 === undefined && op.x1 === undefined && op.a === undefined && !op.around) return `Face to Z${op.z}`;
      // flats on round stock: an even number of them is said by the size across two opposite ones
      const n = op.around?.count ?? 1;
      const size = n === 1 ? `Flat at Z${op.z}` : n % 2 ? `${n} flats at Z${op.z}` : `${n} flats, ${Math.round(op.z * 2000) / 1000} across`;
      return `${size}, X${op.x0} to X${op.x1}${atAngles(op)}`;
    }
    case 'mill_pocket_rect':
      return `Pocket ${op.w}×${op.h} to Z${op.zBottom}${atAngles(op)}`;
    case 'mill_pocket_circle':
      return `Circular pocket Ø${op.diameter}${atCircles(op)} to Z${op.zBottom}${atAngles(op)}`;
    case 'mill_contour_rect':
      return `Contour ${op.side} ${op.w}×${op.h} to Z${op.zBottom}`;
    case 'mill_contour':
      return `Contour ${op.side} ${op.shape} to Z${op.zBottom}${atAngles(op)}`;
    case 'mill_pocket':
      return `Pocket ${op.shape} to Z${op.zBottom}${atAngles(op)}`;
    case 'mill_drill':
      return `Drill ${holeCount(op)} to Z${op.zBottom}${atAngles(op)}`;
    case 'mill_slot':
      return `Slot ${op.width ?? 'tool'} wide, X${op.x0} Y${op.y0} to X${op.x1} Y${op.y1}, to Z${op.zBottom}${atAngles(op)}`;
    case 'mill_spot':
      return `Spot ${holeCount(op)} Ø${op.diameter}${atAngles(op)}`;
    case 'mill_chamfer':
      return `Chamfer ${op.size} mm, ${op.side === 'inside' ? 'inside ' : ''}${op.shape ?? (op.diameter !== undefined ? `Ø${op.diameter}` : `${op.w}×${op.h}`)}${atAngles(op)}`;
    case 'mill_engrave':
      return `Engrave "${op.text.length > 24 ? `${op.text.slice(0, 23)}…` : op.text}"${atAngles(op)}`;
    case 'mill_thread':
      return `Thread mill ${op.side === 'external' ? 'external ' : ''}M${op.diameter}×${op.pitch}${op.hand === 'left' ? ' LH' : ''}${atCircles(op)} to Z${op.zBottom}${atAngles(op)}`;
  }
}

/**
 * What sets the surface speed on the mill: the cutter's diameter; for a pointed cutter the
 * diameter it cuts at (a V-bit engraving 0.2 mm deep cuts at well under a millimetre).
 */
function millSpeedDiameter(op: Operation, tool: Tool): number {
  const d = tool.diameter ?? 6;
  if (tool.type !== 'chamfer') return d;
  const { tan, tipR } = cone(tool);
  const at = (depth: number) => Math.min(d, Math.max(1, 2 * tipR + 2 * depth * tan));
  if (op.type === 'mill_engrave') return at(op.depth);
  if (op.type === 'mill_spot') return Math.min(d, Math.max(1, op.diameter));
  if (op.type === 'mill_chamfer') return at(op.size / tan + op.tipClear);
  return d;
}

/**
 * `part`: a job with a lathe_turn finished by measuring is two programs, split at that turn:
 * 1 everything up to its semi-finish pass, 2 its finish pass (corrected by the reading) and the
 * rest. A job without one is all program 1.
 */
export function generate(job: Job, part: 1 | 2 = 1): Generated {
  const diagnostics: Diagnostic[] = [];
  const kind = job.machine.kind;
  const round = kind === 'mill' && job.stock.kind === 'round';
  const stockOk = kind === 'lathe' ? job.stock.kind === 'bar' : job.stock.kind === 'block' || (round && !!job.machine.rotary);
  const program: Program = { kind, home: stockOk ? homeOf(job) : v(0, 0, 0), segments: [] };
  if (!stockOk) {
    if (round) diagnostics.push({ severity: 'error', code: 'ROTARY_NOT_SET', message: 'Round stock is held in a rotary: switch on the rotary (4th axis) in the machine settings and type in its chuck size.' });
    else diagnostics.push({ severity: 'error', code: 'STOCK_KIND', message: `A ${kind} needs ${kind === 'lathe' ? 'bar' : 'block'} stock.` });
    return { program, diagnostics };
  }
  if (kind === 'lathe' && job.machine.rotary) diagnostics.push({ severity: 'error', code: 'ROTARY_LATHE', message: 'A rotary (4th axis) belongs on a mill: switch it off in the machine settings of this lathe.' });
  if (round && job.setups?.others.length)
    diagnostics.push({ severity: 'error', code: 'ROTARY_SETUPS', message: 'A job in the rotary is one setup: the part turns with A instead of being clamped again. Remove the other setups.' });

  const ops = withIds(job.operations);
  const k = ops.findIndex((o) => o.type === 'lathe_turn' && o.finishBy === 'measured');
  const sneak = ops[k] as Extract<Operation, { type: 'lathe_turn' }> | undefined;
  const measure = sneak && { opId: sneak.id!, expected: Math.round((sneak.diameter + 2 * sneak.finish) * 1e4) / 1e4 };
  let dx = 0;
  if (!sneak && part === 2) {
    diagnostics.push({ severity: 'error', code: 'MEASURE_NONE', message: 'This job has no measured finish, so it has no program 2.' });
    return { program, diagnostics };
  }
  if (measure && part === 2) {
    const refuse = (code: string, message: string) => diagnostics.push({ severity: 'error', code, message, opId: measure.opId });
    if (sneak.measured === undefined) refuse('MEASURE_PENDING', `Run program 1, then measure the turned diameter (it should be Ø${measure.expected}) and type in the reading: program 2 is made from it.`);
    else if (Math.abs((dx = sneak.measured - measure.expected)) > MEASURE_BOUND + 1e-9)
      refuse('MEASURE_OUT_OF_RANGE', `The reading Ø${sneak.measured} is ${dx.toFixed(3)} mm off the Ø${measure.expected} program 1 should leave, more than ±${MEASURE_BOUND} mm: measure again, or check the tool and its offsets.`);
  }

  let at = program.home;
  // a rotary job: the angle the part is at (A0 at the start), and the turns of A that reach another
  const rot = rotaryOf(job);
  let angle = 0;
  const turn = (to: number): Move[] => {
    const out: Move[] = [];
    if (!rot || to === angle) return out;
    // straight up to where nothing that turns can reach the tool, then A alone
    if (at.z < rot.clear) out.push({ type: 'rapid', to: (at = v(at.x, at.y, rot.clear)) });
    const r = job.machine.rotary!;
    // the machine's positive way (written negated for top-to-front): arriving backwards, go 5° past and come on
    const s = r.positive === 'top-to-front' ? -1 : 1;
    if (r.approach === 'positive' && s * (to - angle) < 0) {
      let past = s * to - 5;
      if (r.travel !== 'continuous') past = Math.max(past, r.travel.min);
      if (past < s * to) out.push({ type: 'rapid', to: at, a: s * past + 0 });
    }
    out.push({ type: 'rapid', to: at, a: to });
    angle = to;
    return out;
  };
  // the job is one setup: a face earlier in it sets the top the operations after it start from
  let faced: number | undefined;
  for (const [i, raw] of ops.entries()) {
    const opId = raw.id!;
    const err = (code: string, message: string) => diagnostics.push({ severity: 'error', code, message, opId });
    if (sneak && i > k && raw.type === 'lathe_turn' && raw.finishBy === 'measured') err('OP_INVALID', `one measured finish per job: ${opLabel(sneak)} is measured already.`);
    if (sneak && (part === 1 ? i > k : i < k)) continue;
    // a thread named by its standard gets the table's diameter and pitch where none was typed
    const thread = raw.type === 'lathe_thread' ? fillThread(raw) : undefined;
    if (thread?.contradicts) diagnostics.push({ severity: 'note', code: 'THREAD_NOT_STANDARD', message: thread.contradicts, opId });
    const op = thread?.op ?? raw;
    if (OP_MACHINE[op.type] !== kind) {
      err('OP_MACHINE', `${op.type} is a ${OP_MACHINE[op.type]} operation; this job is for a ${kind}.`);
      continue;
    }
    const tool = toolOf(job, op.tool);
    if (!tool) {
      err('TOOL_MISSING', `T${op.tool} is not in the tool table.`);
      continue;
    }
    if (!OP_TOOLS[op.type].includes(tool.type)) {
      err('TOOL_TYPE', `T${tool.id} is a ${tool.type} tool; ${op.type} needs ${OP_TOOLS[op.type].join(' or ')}.`);
      continue;
    }
    const turned = 'a' in op || 'around' in op ? (op as Turned) : {};
    if (turned.a !== undefined || turned.around) {
      if (!rot) {
        err('OP_NEEDS_ROTARY', `${opLabel(op)}: an angle needs round stock in the rotary (4th axis); this job's stock is a ${job.stock.kind}.`);
        continue;
      }
      if (turned.a !== undefined && turned.around) {
        err('OP_INVALID', 'give either a (one angle) or around (n angles evenly round), not both.');
        continue;
      }
    }
    const speedD = kind === 'lathe' ? latheSpeedDiameter(op as never, job, tool.diameter) : millSpeedDiameter(op, tool);
    const cut = cutting(tool, job.machine, speedD, { rpm: op.rpm, feed: op.feed }, job.workMaterial);
    if (thread) {
      if (!job.machine.spindleSync) {
        err('THREAD_SYNC', 'Threading needs spindle-synchronised moves (G33): grblHAL in lathe mode with an index + pulse encoder. If your controller has that, turn on "spindle sync" in the machine settings.');
        continue;
      }
      // the carriage must keep up: lead × rpm within the machine's feed, with margin
      const lead = thread.op.pitch * thread.op.starts;
      const most = Math.floor((job.machine.maxFeed * 0.8) / lead);
      if (cut.rpm > most) {
        cut.notes.push(`spindle ${cut.rpm} rpm lowered to ${most} rpm so Z can follow the ${lead} mm lead`);
        cut.rpm = Math.max(job.machine.minRpm, most);
      }
    }
    for (const n of cut.notes) diagnostics.push({ severity: 'warning', code: 'SPEED_LIMIT', message: n, opId });
    // a tool change happens at home: the tool before goes there first
    const before = program.segments.at(-1);
    if (before && before.tool !== tool.id) {
      before.moves.push(...retract(at, program.home));
      at = program.home;
    }
    // (an operation that fails is left out whole: where the tool and the part were stays as it was)
    const before0 = { at, angle };
    // rest machining: the block as the operations before this one left it (round stock: the whole pocket)
    const rest = 'rest' in op && op.rest;
    if (rest && job.stock.kind !== 'block') diagnostics.push({ severity: 'note', code: 'REST_ROUND', message: `${opLabel(op)}: rest has no effect on round stock; the whole pocket is cut.`, opId });
    const material = rest && job.stock.kind === 'block' ? simulate(job, program, Infinity, { part }).material : null;
    try {
      const moves: Move[] = [];
      // the operation once at each of its angles (a job that does not turn: once, as it is)
      for (const to of rot ? anglesOf(turned) : [null]) {
        if (to !== null) moves.push(...turn(to));
        const ctx = { job, tool, cut, from: at, c: job.machine.clearance, faced, measure: i === k ? { part, dx } : undefined };
        let m = kind === 'lathe' ? generateLathe(op as never, ctx) : generateMill(op as never, ctx);
        if (material && job.stock.kind === 'block' && 'zTop' in op)
          m = restMoves(m, at, material, job, op, { r: (tool.diameter ?? 0) / 2, safeZ: millSafeZ(job), zTop: op.zTop ?? faced ?? job.stock.top, plunge: cut.plunge }) ?? m;
        if (job.machine.arcTolerance > 0) m = fitArcs(m, at, job.machine.arcTolerance, 2000, kind === 'lathe' ? 'zx' : 'xy');
        moves.push(...m);
        if (m.length) at = m.at(-1)!.to;
      }
      const label = i !== k ? opLabel(op) : part === 1 ? `${opLabel(op)}, to Ø${measure!.expected} for measuring` : `${opLabel(op)}, finish${dx ? ` (Ø ${dx > 0 ? '−' : '+'}${Math.abs(dx).toFixed(3)} as measured)` : ''}`;
      const seg: Segment = { opId, label, tool: tool.id, rpm: cut.rpm, moves };
      if (material && !moves.some((m) => m.type !== 'rapid'))
        diagnostics.push({ severity: 'note', code: 'REST_NOTHING_LEFT', message: `${opLabel(op)}: the operations before it left nothing this tool can reach, so it cuts nothing.`, opId });
      program.segments.push(seg);
      // (a flat on round stock is at its own angle: the top elsewhere stays the bar's)
      if (op.type === 'mill_face' && job.stock.kind === 'block') faced = op.z;
    } catch (e) {
      ({ at, angle } = before0);
      if (e instanceof CamError) err('OP_INVALID', e.message);
      else throw e;
    }
  }
  // and home at the end
  program.segments.at(-1)?.moves.push(...retract(at, program.home));
  return { program, diagnostics, ...(measure && { measure }) };
}
