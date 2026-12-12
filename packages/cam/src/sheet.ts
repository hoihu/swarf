/**
 * The setup sheet: what to have ready at the machine before pressing start, on one page. Stock,
 * where the zero is, how the work is held, the tools in the order they are called for with how
 * far each must reach, the operations with speeds and times. All from the job and its analysis.
 */
import { alignmentLines } from './align.ts';
import { fixed, type Emitted } from './emit.ts';
import { opLabel, withIds } from './generate.ts';
import { TURNS } from './setups.ts';
import type { Analysis } from './check.ts';
import { MATERIALS } from './materials.ts';
import { segmentStats } from './planner.ts';
import { arcPoints, walk, type Program } from './program.ts';
import { toolOf, type Job, type Tool, type Vec3 } from './schema.ts';
import { rotaryOf } from './ops/context.ts';

interface SheetTool {
  id: number;
  name: string;
  /** What kind of tool, in a few words. */
  what: string;
  /** How far it must reach, in words ('' when it does not matter). */
  reach: string;
  /** Stored offset against the reference tool, as text ('' when none). */
  offset: string;
  /** Operations it does (their numbers). */
  ops: number[];
  seconds: number;
  /** Its functions and their outputs ("Flood M8"); '' when dry. */
  outputs: string;
}

interface SheetOp {
  n: number;
  label: string;
  tool: number;
  rpm: number;
  /** Fastest cutting feed, mm/min (0: no cut). */
  feed: number;
  /** Where it goes deepest, as text. */
  deepest: string;
  seconds: number;
  /** Its functions (its own, else its tool's) and their outputs; '' when dry. */
  outputs: string;
}

export interface Sheet {
  name: string;
  kind: 'lathe' | 'mill';
  machine: string;
  material: string;
  stock: string[];
  zero: string[];
  holding: string[];
  notes: string;
  /** In the order the program calls for them. */
  tools: SheetTool[];
  ops: SheetOp[];
  /** Cutting and moving, seconds (pauses not counted). */
  seconds: number;
  /** Times the program stops for a tool (the first one included). */
  stops: number;
  /** The corners of everything the program does, work coordinates (lathe x: radius). */
  travel: { min: Vec3; max: Vec3 } | null;
  problems: { severity: string; message: string }[];
  /** Which setup of how many this is, and how the block is turned for it (null: the job is one setup). */
  setup: { n: number; of: number; name: string; how: string } | null;
  /**
   * Round stock in the rotary (null: any other job): the axis letter, which way it turns, the
   * angles the part is cut at, as the machine is told them, in the order the program visits
   * them, and the height at or above which it turns A.
   */
  rotary: { letter: string; direction: string; angles: number[]; clear: number } | null;
}

const z = (v: number) => `Z${v > 0 ? '+' : ''}${fixed(v, 2)}`;

/** A tool in a few words: "endmill Ø6, 2 flutes". */
export function toolSummary(t: Tool): string {
  const parts: string[] = [t.internal && t.type === 'threading' ? 'internal threading' : t.type === 'chamfer' ? `pointed cutter ${t.angle ?? 90}°` : t.type === 'threadmill' ? 'thread mill' : t.type];
  if (t.diameter) parts[0] += ` Ø${fixed(t.diameter, 2)}`;
  if (t.width) parts.push(`${fixed(t.width, 2)} mm wide`);
  if (t.flutes && (t.type === 'endmill' || t.type === 'threadmill')) parts.push(`${t.flutes} flute${t.flutes === 1 ? '' : 's'}`);
  if (t.noseRadius) parts.push(`nose R${fixed(t.noseRadius, 2)}`);
  if (t.fluteLength) parts.push(t.type === 'boring' || (t.type === 'threading' && t.internal) ? `reach ${fixed(t.fluteLength, 1)}` : `flutes ${fixed(t.fluteLength, 1)} long`);
  if (t.toolMaterial) parts.push(t.toolMaterial === 'hss' ? 'HSS' : 'carbide');
  return parts.join(', ');
}

/** Where a first run waits: after the 0-based line `line`, before the operation's first cut; `text` says what comes next. */
export interface FirstRunStop {
  line: number;
  opId: string;
  text: string;
  /** Where the checked text has the tool tip once `line` is done: work coordinates (lathe: x a radius), with the rotary's angle as the controller has it. */
  at: Vec3 & { a?: number };
}

const mm1 = (v: number) => `${fixed(Math.abs(v), 1)} mm`;
const near = (v: number) => Math.abs(v) < 0.05;
const against = (v: number, plus: string, minus: string, what: string, on: string) => (near(v) ? on : `${mm1(v)} ${v > 0 ? plus : minus} ${what}`);

/** Where the tool is, in the job's words against the stock (the block as drawn, before any measured turn). */
function whereWords(job: Job, at: Vec3): string {
  const s = job.stock;
  if (s.kind === 'bar') return `at Ø${fixed(2 * at.x, 1)} (bar Ø${fixed(s.diameter, 1)}), ${against(at.z - s.front, 'in front of', 'towards the chuck from', 'the raw face', 'level with the raw face')}`;
  if (s.kind === 'round') {
    const side = near(at.y) ? '' : `, ${mm1(at.y)} ${at.y > 0 ? 'behind' : 'in front of'} the axis`;
    return `${against(at.z - s.diameter / 2, 'above', 'below', 'the top of the bar', 'on the top of the bar')}, ${fixed(at.x, 1)} mm out from the jaw face${side}`;
  }
  // the G-code is turned by the measured angle about X0 Y0: back to the block as drawn
  const t = (-(job.measured?.angle ?? 0) * Math.PI) / 180;
  const x = at.x * Math.cos(t) - at.y * Math.sin(t);
  const y = at.x * Math.sin(t) + at.y * Math.cos(t);
  const along = [near(x) ? '' : `${mm1(x)} ${x > 0 ? 'right of' : 'left of'}`, near(y) ? '' : `${mm1(y)} ${y > 0 ? 'behind' : 'in front of'}`].filter(Boolean);
  return `${against(at.z - s.top, 'above', 'below', 'the top', 'on the top')}, ${along.length ? `${along.join(' and ')} the front-left corner` : 'over the front-left corner'}`;
}

/**
 * The stops of a first run of `emitted` (the G-code of `program`, e.g. a Runnable): for each
 * operation (and each change of tool within one), the line just before its first feed, with what
 * comes next in the job's own words: the generated label (never a typed one) and the tool as the
 * table has it, on a rotary the angle A stands at, as the controller shows it, and where the tool
 * should be against the stock. That place is read from the text itself (its modal moves, so after
 * a tool change's way to X0 Y0 and with a measured turn as it will be run).
 */
export function firstRunStops(job: Job, program: Program, emitted: Pick<Emitted, 'text' | 'lineOfMove'>): FirstRunStop[] {
  const lathe = job.machine.kind === 'lathe';
  const rot = rotaryOf(job) ? job.machine.rotary : undefined;
  // which lines feed (G1/G2/G3/G33, the motion word modal), and where each leaves the tool
  let motion = 0;
  let diameter = lathe;
  const p = { x: 0, y: 0, z: 0, a: 0 };
  const where: FirstRunStop['at'][] = [];
  const feeds = emitted.text.split('\n').map((raw) => {
    const words = raw.replace(/\([^)]*\)|;.*$/g, '').toUpperCase().split(/\s+/);
    for (const w of words) {
      const g = /^G0*(\d+)$/.exec(w);
      if (g && [0, 1, 2, 3, 33].includes(Number(g[1]))) motion = Number(g[1]);
      if (g && (g[1] === '7' || g[1] === '8')) diameter = g[1] === '7';
      const v = Number(w.slice(1));
      if (w.length < 2 || !Number.isFinite(v)) continue;
      if (w[0] === 'X') p.x = diameter ? v / 2 : v;
      else if (w[0] === 'Y') p.y = v;
      else if (w[0] === 'Z') p.z = v;
      else if (rot && w[0] === rot.letter) p.a = v;
    }
    where.push({ x: p.x, y: lathe ? 0 : p.y, z: p.z, ...(rot && { a: p.a }) });
    return motion !== 0 && words.some((w) => /^[XYZ]/.test(w));
  });
  const ops = withIds(job.operations);
  const out: FirstRunStop[] = [];
  let group = '';
  let pending = false;
  let before = -1;
  for (const { seg, index, a, move } of walk(program)) {
    const s = program.segments[seg]!;
    const line = emitted.lineOfMove[index] ?? -1;
    if (`${s.opId}|${s.tool}` !== group) {
      group = `${s.opId}|${s.tool}`;
      pending = true;
    }
    if (line < 0) continue;
    if (pending && move.type !== 'rapid') {
      pending = false;
      // (a cut that went out in pieces: its line is its last piece's)
      let first = before + 1;
      while (first < line && !feeds[first]) first++;
      const op = ops.find((o) => o.id === s.opId);
      const t = toolOf(job, s.tool);
      const A = rot ? `, ${rot.letter}${fixed(rot.positive === 'top-to-front' ? -a : a, 3)}°` : '';
      const at = where[first - 1] ?? { x: 0, y: 0, z: 0 };
      out.push({ line: first - 1, opId: s.opId, at, text: `Next: ${s.opId} ${op ? opLabel({ ...op, label: undefined }) : ''}, T${s.tool} ${t ? toolSummary(t) : ''}${A}. The tool should be ${whereWords(job, at)}.` });
    }
    before = line;
  }
  return out;
}

/** A moment of a run as the sender saw it (RunSample in @swarf/grbl): see `runReport`. */
export interface RunMoment {
  /** ms, any monotonic clock. */
  t: number;
  /** The last program line acknowledged (0-based; -1 none yet). */
  line: number;
  /** Feed override, % (null: not reported yet). */
  ov: number | null;
  /** The job's state from this moment on ('running', 'paused', 'waiting', 'done', 'stopped', 'failed'). */
  state: string;
}

interface DiaryRow {
  opId: string;
  label: string;
  tool: number;
  /** Seconds as planned (the setup sheet's estimate) and as they went, running only. */
  planned: number;
  actual: number;
  /** The feed override seen while it ran, min and max % (null: none reported). */
  ov: [number, number] | null;
  /** The run ended (stopped or failed) in this one. */
  stopped: boolean;
}

interface RunDiary {
  /** The operations (and changes of tool within one) the run got to, in order. */
  rows: DiaryRow[];
  planned: number;
  actual: number;
  /** How the run ended: 'done', 'stopped', 'failed' (or its state now, if it goes on). */
  ended: string;
}

/**
 * A run's diary: per operation (as `firstRunStops` groups them) the time planned for it against the
 * time it ran, and the feed override used. `emitted` is what was run (its lines are the ones the
 * moments name), `program` what it was emitted from. A line belongs to the operation of the next
 * move from it on (tool change and spindle start go with the operation that follows), the time
 * between two moments to the operation of the earlier one's line; held, waiting and stopped time is
 * not counted. The lines are those the controller has taken in, a little ahead of the tool: an
 * approximation of where the time went, never used to plan.
 */
export function runReport(job: Job, program: Program, emitted: Pick<Emitted, 'lineOfMove'>, moments: readonly RunMoment[]): RunDiary {
  const segs = segmentStats(program, job.machine);
  // the groups, each from the line after the previous one's last move
  const rows: (DiaryRow & { from: number })[] = [];
  let before = -1;
  let seg = -1;
  for (const m of walk(program)) {
    const line = emitted.lineOfMove[m.index] ?? -1;
    if (line < 0) continue;
    const s = program.segments[m.seg]!;
    let r = rows.at(-1);
    if (!r || r.opId !== s.opId || r.tool !== s.tool) {
      rows.push((r = { from: rows.length ? before + 1 : 0, opId: s.opId, label: s.label, tool: s.tool, planned: 0, actual: 0, ov: null, stopped: false }));
    }
    if (m.seg !== seg) r.planned += segs[m.seg]!.seconds;
    seg = m.seg;
    before = line;
  }
  const rowOf = (line: number) => Math.max(0, rows.findLastIndex((r) => r.from <= line));
  let reached = -1;
  moments.forEach((m, k) => {
    if (!rows.length) return;
    const i = rowOf(m.line);
    const r = rows[i]!;
    reached = Math.max(reached, i);
    const next = moments[k + 1];
    if (m.state !== 'running' || !next) return;
    r.actual += Math.max(0, next.t - m.t) / 1000;
    if (m.ov !== null) r.ov = r.ov ? [Math.min(r.ov[0], m.ov), Math.max(r.ov[1], m.ov)] : [m.ov, m.ov];
  });
  const ended = moments.at(-1)?.state ?? 'idle';
  const out = rows.slice(0, reached + 1).map(({ from: _, ...r }) => r);
  if (ended !== 'done' && out.length) out.at(-1)!.stopped = true;
  return { rows: out, planned: out.reduce((n, r) => n + r.planned, 0), actual: out.reduce((n, r) => n + r.actual, 0), ended };
}

/** The cutting moves as polylines (arcs as short lines), for a drawing of the job. */
export function cutLines(p: Program): Vec3[][] {
  const out: Vec3[][] = [];
  let line: Vec3[] | null = null;
  for (const { from, move } of walk(p)) {
    if (move.type === 'rapid') {
      line = null;
      continue;
    }
    if (!line) out.push((line = [from]));
    if (move.type === 'arc') line.push(...arcPoints(from, move, 0.5));
    else line.push(move.to);
  }
  return out;
}

/** Times the program stops for a tool (the first one included). */
export function toolStops(p: Program): number {
  let stops = 0;
  let last: number | null = null;
  for (const s of p.segments) {
    if (s.tool !== last) stops++;
    last = s.tool;
  }
  return stops;
}

export function setupSheet(job: Job, analysis: Analysis): Sheet {
  const lathe = job.machine.kind === 'lathe';
  const p = analysis.program;
  const st = job.stock;

  // per segment: time, the fastest feed, how deep
  const segs = segmentStats(p, job.machine);
  let min: Vec3 | null = null;
  let max: Vec3 | null = null;
  const grow = (q: Vec3) => {
    min = min ? { x: Math.min(min.x, q.x), y: Math.min(min.y, q.y), z: Math.min(min.z, q.z) } : { ...q };
    max = max ? { x: Math.max(max.x, q.x), y: Math.max(max.y, q.y), z: Math.max(max.z, q.z) } : { ...q };
  };
  for (const g of segs) if (g.box) [g.box.min, g.box.max].forEach(grow);
  if (p.segments.length) grow(p.home);

  // functions and outputs, as the reader of the G-code finds them (docs/design/output-mapping.md)
  const outputs = (ids: string[] = []) =>
    ids.map((id) => {
      const f = job.machine.functions.find((x) => x.id === id);
      const o = f?.output;
      return !f ? `${id} (not on this machine)` : `${f.name} ${!o ? '(not wired)' : o.kind === 'aux' ? `aux P${o.p}${o.sync ? ' sync' : ''}` : o.kind.toUpperCase()}`;
    }).join(' + ');

  // operations (an operation may be more than one segment)
  const ops: SheetOp[] = [];
  const opN = new Map<string, number>();
  job.operations.forEach((o, i) => opN.set(o.id ?? '', i + 1));
  p.segments.forEach((s, i) => {
    const g = segs[i]!;
    let op = ops.find((o) => o.n === (opN.get(s.opId) ?? -1) && o.tool === s.tool);
    const fns = withIds(job.operations).find((o) => o.id === s.opId)?.functions ?? toolOf(job, s.tool)?.functions;
    if (!op) ops.push((op = { n: opN.get(s.opId) ?? ops.length + 1, label: s.label, tool: s.tool, rpm: s.rpm, feed: 0, deepest: '', seconds: 0, outputs: outputs(fns) }));
    op.seconds += g.seconds;
    op.feed = Math.max(op.feed, g.feed);
    op.rpm = Math.max(op.rpm, s.rpm);
  });
  // deepest, per operation
  for (const op of ops) {
    let zMin = Infinity;
    let xMin = Infinity;
    p.segments.forEach((s, i) => {
      if ((opN.get(s.opId) ?? -1) !== op.n || s.tool !== op.tool) return;
      zMin = Math.min(zMin, segs[i]!.zMin);
      xMin = Math.min(xMin, segs[i]!.xMin);
    });
    op.deepest = !Number.isFinite(zMin) ? '' : lathe ? `to ${z(zMin)}, Ø${fixed(Math.max(0, xMin) * 2, 2)}` : `to ${z(zMin)}`;
  }

  // tools in the order they are called for
  const tools: SheetTool[] = [];
  // what the holder must clear. Round stock: the bar's top, the rotary's chuck and a tailstock, all
  // of them wherever the tool cuts (a simple, safe max, not per-move geometry near each).
  const rot = rotaryOf(job);
  const round = st.kind === 'round' ? Math.max(st.diameter / 2, rot?.chuck.r ?? 0, rot?.tail?.r ?? 0) : 0;
  const highest = lathe ? 0 : Math.max(st.kind === 'block' ? st.top : round, ...job.obstacles.map((o) => o.top));
  const stops = toolStops(p);
  p.segments.forEach((s, i) => {
    const t = toolOf(job, s.tool);
    let e = tools.find((x) => x.id === s.tool);
    if (!e) tools.push((e = { id: s.tool, name: t?.name ?? 'missing', what: t ? toolSummary(t) : '', reach: '', offset: '', ops: [], seconds: 0, outputs: outputs(t?.functions) }));
    const n = opN.get(s.opId);
    if (n && !e.ops.includes(n)) e.ops.push(n);
    e.seconds += segs[i]!.seconds;
  });
  for (const e of tools) {
    const t = toolOf(job, e.id);
    let zMin = Infinity;
    p.segments.forEach((s, i) => {
      if (s.tool === e.id) zMin = Math.min(zMin, segs[i]!.zMin);
    });
    if (Number.isFinite(zMin)) {
      if (!lathe) {
        const out = highest - zMin;
        e.reach = `goes to ${z(zMin)}: at least ${fixed(Math.max(0, Math.ceil(out * 2) / 2) + 2, 1)} mm out of the holder` + (t?.fluteLength && st.kind === 'block' && st.top - zMin > t.fluteLength + 1e-6 ? ` (deeper than its ${fixed(t.fluteLength, 1)} mm of flutes)` : '');
      } else if (t && (t.type === 'drill' || t.type === 'boring' || (t.type === 'threading' && t.internal)) && st.kind === 'bar') {
        e.reach = `goes ${fixed(st.front - zMin, 1)} mm into the bar (to ${z(zMin)})`;
      }
    }
    if (t?.offset) e.offset = lathe ? `X${fixed(t.offset.x * 2, 2)} (on the diameter) Z${fixed(t.offset.z, 2)}` : `Z${fixed(t.offset.z, 2)}`;
  }

  const stock: string[] = [];
  const zero: string[] = [];
  const holding: string[] = [];
  const mat = MATERIALS[job.workMaterial].name + (job.material ? ` (${job.material})` : '');
  if (st.kind === 'bar') {
    stock.push(`Bar Ø${fixed(st.diameter, 2)} mm, ${fixed(st.stickout, 1)} mm out of the chuck`);
    zero.push(`Z0: the finished front face${st.front > 0 ? `; the raw face is at ${z(st.front)} (${fixed(st.front, 2)} mm to face off)` : ''}`);
    zero.push('X0: the spindle axis (touch off on a known diameter)');
    const jaws = st.front - st.stickout;
    holding.push(`Chuck jaws at ${z(jaws)}`);
    const tr = min as Vec3 | null;
    if (tr) holding.push(`The tools come to ${z(tr.z)}: ${fixed(tr.z - jaws, 1)} mm from the jaws`);
  } else if (st.kind === 'round') {
    stock.push(`Round bar Ø${fixed(st.diameter, 2)} mm, ${fixed(st.length, 1)} mm out of the rotary's chuck`);
    const left = job.machine.rotary?.chuckSide !== 'right';
    zero.push(`X0: the bar's left end, ${left ? 'at the jaw face' : 'its free end'}`, 'Y0 Z0: on the axis of rotation (find it by touching the bar)', `${job.machine.rotary?.letter ?? 'A'}0: where you set it`);
    holding.push(`The tool waits at ${z(p.home.z)} before the program, at tool changes and after it`);
  } else {
    stock.push(`Block ${fixed(st.x, 1)} × ${fixed(st.y, 1)} × ${fixed(st.z, 1)} mm (X × Y × Z)`);
    zero.push('X0 Y0: the front-left corner of the block');
    zero.push(`Z0: the finished top${st.top > 0 ? `; the raw top is at ${z(st.top)} (${fixed(st.top, 2)} mm to face off)` : ''}`);
    zero.push(`The underside is at ${z(st.top - st.z)}`);
    for (const l of alignmentLines(job)) zero.push(`Measured: ${l}`);
    for (const o of job.obstacles) holding.push(`${o.name}: X${fixed(Math.min(o.x0, o.x1), 1)} to ${fixed(Math.max(o.x0, o.x1), 1)}, Y${fixed(Math.min(o.y0, o.y1), 1)} to ${fixed(Math.max(o.y0, o.y1), 1)}, top at ${z(o.top)}`);
    if (!job.obstacles.length) holding.push('No clamps or jaws entered: the checks do not know what holds the block');
    holding.push(`The tool waits at ${z(p.home.z)} before the program, at tool changes and after it`);
  }

  return {
    name: job.name,
    kind: job.machine.kind,
    machine: job.machine.name,
    material: mat,
    stock,
    zero,
    holding,
    notes: job.notes ?? '',
    tools,
    ops: ops.sort((a, b) => a.n - b.n),
    seconds: analysis.seconds,
    stops,
    travel: min && max ? { min, max } : null,
    problems: analysis.diagnostics.map((d) => ({ severity: d.severity, message: d.message })),
    rotary: rotaryPage(job, p),
    setup: job.setups ? { n: job.setups.at + 1, of: job.setups.others.length + 1, name: job.setups.name, how: job.setups.at > 0 ? (TURNS.find((t) => t.turn === job.setups!.turn)?.how ?? '') : '' } : null,
  };
}

function rotaryPage(job: Job, p: Program): Sheet['rotary'] {
  const rot = rotaryOf(job) && job.machine.rotary;
  if (!rot) return null;
  const back = rot.positive === 'top-to-back';
  const angles: number[] = [];
  // where it cuts (not the turns past an angle that take up the backlash)
  for (const { a, move } of walk(p)) if (move.type !== 'rapid' && a !== angles.at(-1)) angles.push(a);
  return {
    letter: rot.letter,
    direction: `+${rot.letter} turns the top of the part to the ${back ? 'back (away from you)' : 'front (towards you)'}`,
    angles: angles.map((a) => (back ? a : -a) + 0),
    clear: rotaryOf(job)!.clear,
  };
}
