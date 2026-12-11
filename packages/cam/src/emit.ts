/**
 * Program → G-code in a deliberately "boring" subset that grblHAL, LinuxCNC and most other
 * controllers run the same way: G0/G1/G2/G3 (XY arcs on the mill, ZX arcs on the lathe), G33 Z K for
 * threading (spindle sync), G17/G18, G21,
 * G90, G94, G54, G97, G4, G7/G8 (lathe diameter/radius mode), S/M3/M5, M0 for manual tool changes,
 * M7/M8/M9 and M62–M65 P n for the machine's outputs and the rotary's clamp (outputs.ts), M30 (the full list: README "What works", G-code). No cutter compensation, canned cycles, macros or tool length offsets: the generator does
 * all of that, so the preview shows exactly what the machine will do.
 */
import { alignPieces, alignmentLines, type Aligned } from './align.ts';
import { passingAngle, rotaryOf } from './ops/context.ts';
import { switcher } from './outputs.ts';
import { walk, type Program } from './program.ts';
import { toolOf, type Job } from './schema.ts';

export interface Emitted {
  text: string;
  /** For each move (in program.walk order), the 0-based line it was written on. */
  lineOfMove: number[];
}

/** `n` rounded to `digits` decimals (never -0). */
export function roundTo(n: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f + 0;
}

/** `n` rounded to `digits` decimals as text, no trailing zeros, never "-0". */
export const fixed = (n: number, digits: number): string => String(roundTo(n, digits));

/** 3 decimals, no trailing zeros, never "-0". */
function num(n: number): string {
  let s = n.toFixed(3).replace(/\.?0+$/, '');
  if (s === '-0') s = '0';
  return s;
}

function stockLine(job: Job): string {
  const s = job.stock;
  if (s.kind === 'round') return `stock: round bar Ø${num(s.diameter)}, ${num(s.length)} out of the rotary's chuck`;
  return s.kind === 'bar'
    ? `stock: bar Ø${num(s.diameter)}, ${num(s.stickout)} out of the chuck, raw face at Z${num(s.front)}`
    : `stock: block ${num(s.x)} x ${num(s.y)} x ${num(s.z)}, raw top at Z${num(s.top)}, X0 Y0 = front left corner`;
}

// (no brackets and no line breaks: a comment stays one comment on one line, whatever a name says)
const comment = (s: string) => `(${s.replace(/[()\x00-\x1f\x7f]/g, '')})`;

/**
 * `fromSegment`: write the program from that segment on only (starting again after a stop, see
 * `resumeFrom` in check.ts). It begins like any tool change: the tool is asked for, the modes
 * said, and the tool rises straight up before it goes anywhere. `lineOfMove` still counts every
 * move of the program; those left out have line -1. `aligned`: `drawn` as already aligned (the
 * one the checks looked at, Analysis.aligned).
 */
export function emit(job: Job, drawn: Program, o: { fromSegment?: number; aligned?: Aligned } = {}): Emitted {
  // the block as it was measured on the machine: turned, its top followed (align.ts)
  const { program, pieces } = o.aligned ?? alignPieces(job, drawn);
  const from = o.fromSegment ?? 0;
  const lathe = program.kind === 'lathe';
  const dia = lathe && job.machine.xMode === 'diameter';
  const X = (x: number) => (dia ? x * 2 : x);
  const lines: string[] = [];
  const lineOfMove: number[] = [];

  lines.push(comment(`swarf: ${job.name}`));
  if (job.setups) lines.push(comment(`setup ${job.setups.at + 1} of ${job.setups.others.length + 1}: ${job.setups.name}`));
  lines.push(comment(`${job.machine.name}, ${lathe ? 'lathe' : 'mill'}, mm`));
  lines.push(comment(stockLine(job)));
  if (lathe) lines.push(comment(`X is a ${dia ? 'diameter' : 'radius'}; Z0 = finished front face`));
  // a rotary job: the angle is said after rising at the start and at every tool change (it may have been jogged)
  const rot = rotaryOf(job) && job.machine.rotary;
  const L = job.machine.rotary?.letter ?? 'A';
  const A = (a: number) => `G0 ${L}${num(rot && rot.positive === 'top-to-front' ? -a : a)}`;
  if (rot) lines.push(comment(`rotary: ${L} along X, chuck on the ${rot.chuckSide}, +${L} turns the top to the ${rot.positive === 'top-to-back' ? 'back' : 'front'}; X0 = ${rot.chuckSide === 'left' ? 'jaw face' : 'free end'}, Y0 Z0 on the axis, ${L}0 as set`));
  for (const l of alignmentLines(job)) lines.push(comment(`measured: ${l}`));
  if (from > 0) lines.push(comment(`starting again at ${program.segments[from]?.opId ?? '?'}: everything before it is taken as done`));
  // the modes the program relies on: said at the start and again after every tool change (touching
  // off by hand may have left others); G97 so that S is rpm, not a surface speed left from before
  const modes = () => lines.push('G21 G90 G94 G54', lathe ? `G18 ${dia ? 'G7' : 'G8'} G97` : 'G17');
  modes();

  // modal state of what has been written
  let motion = '';
  let px: number | null = null;
  let py: number | null = null;
  let pz: number | null = null;
  let pf: number | null = null;
  let pa: number | null = null;

  const axes = (x: number, y: number, z: number, force = false) => {
    const w: string[] = [];
    const ox = num(X(x));
    const oy = num(y);
    const oz = num(z);
    if (force || ox !== (px === null ? null : num(X(px)))) w.push(`X${ox}`);
    if (!lathe && (force || oy !== (py === null ? null : num(py)))) w.push(`Y${oy}`);
    if (force || oz !== (pz === null ? null : num(pz))) w.push(`Z${oz}`);
    px = x;
    py = y;
    pz = z;
    return w;
  };

  const home = program.home;

  let tool: number | null = null;
  let rpm: number | null = null;
  let segIndex = -1;
  // the machine's outputs: on at the start of a segment, all off before a tool change and the end
  const sw = switcher(job, comment);
  for (const { seg, move, a } of walk(program)) {
    if (seg < from) {
      lineOfMove.push(-1);
      continue;
    }
    if (seg !== segIndex) {
      segIndex = seg;
      const s = program.segments[seg]!;
      const t = toolOf(job, s.tool);
      lines.push('');
      lines.push(comment(`${s.opId}: ${s.label}, T${s.tool} ${t?.name ?? ''}`.trim()));
      if (s.tool !== tool) {
        // the tool before is at home by now (the last moves of its operation)
        if (tool !== null) lines.push(...sw.allOff(false), 'M5');
        lines.push(comment(`${tool === null ? 'Load' : 'Change to'} T${s.tool}: ${t?.name ?? '?'}, touch off, then cycle start`));
        lines.push(comment(`from wherever it is then, the tool goes ${lathe ? `along Z to Z${num(home.z)}, then to X${num(X(home.x))}` : `straight to Z${num(home.z)} (up, or DOWN if it stands higher), then to X${num(home.x)} Y${num(home.y)}`}`));
        lines.push(`M0`);
        // nothing is known about where the tool is or what was typed meanwhile: say everything again
        modes();
        lines.push(`G0 Z${num(home.z)}`);
        if (rot) {
          // A may have been jogged meanwhile: after a tool change it comes on the positive way, as an index does
          const past = tool !== null && rot.approach === 'positive' ? passingAngle(rot, a) : undefined;
          lines.push(...sw.release(), ...(past === undefined ? [] : [A(past)]), A(a), ...sw.clamp());
          pa = a;
        }
        lines.push(lathe ? `G0 X${num(X(home.x))}` : `G0 X${num(home.x)} Y${num(home.y)}`);
        px = home.x;
        py = home.y;
        pz = home.z;
        pf = null;
        motion = 'G0';
        tool = s.tool;
        rpm = null;
      }
      const dwell = s.rpm !== rpm;
      if (dwell) {
        lines.push(`S${s.rpm} M3`);
        // let the spindle get to speed (threading starts on the index pulse at speed)
        lines.push(rpm === null ? 'G4 P2' : 'G4 P1');
        rpm = s.rpm;
      }
      lines.push(...sw.to(s, dwell));
    }
    const w: string[] = [];
    if (move.type === 'thread') {
      // G33 is written whole every time: Z and the pitch per revolution (K)
      w.push('G33', `Z${num(move.to.z)}`, `K${num(move.pitch)}`);
      axes(move.to.x, move.to.y, move.to.z);
      motion = 'G33';
      lineOfMove.push(lines.length);
      lines.push(w.join(' '));
      continue;
    }
    const code = move.type === 'rapid' ? 'G0' : move.type === 'feed' ? 'G1' : move.cw ? 'G2' : 'G3';
    if (move.type === 'arc') {
      const sx = px ?? 0;
      const sy = py ?? 0;
      const pz0 = pz;
      lines.push(...sw.clamp());
      w.push(code);
      w.push(...axes(move.to.x, move.to.y, move.to.z, true));
      // the lathe's ZX arcs: I is a radius even in diameter mode (grblHAL halves only the X target)
      if (move.plane === 'zx') w.push(`I${num(move.center.x - sx)}`, `K${num(move.center.z - (pz0 ?? 0))}`);
      else w.push(`I${num(move.center.x - sx)}`, `J${num(move.center.y - sy)}`);
    } else {
      const xyz = axes(move.to.x, move.to.y, move.to.z);
      // a turn of A: on a G0 of its own (a move of the tool with it is the checks' INDEX_MOVES and the lint's A_WITH_AXES)
      const to = move.type === 'rapid' ? move.a : undefined;
      const turn = to !== undefined && to !== pa ? A(to).slice(3) : null;
      if (!xyz.length && !turn) {
        lineOfMove.push(lines.length - 1);
        continue;
      }
      if (code !== motion || turn) w.push(code);
      w.push(...xyz);
      if (turn) {
        w.push(turn);
        pa = to!;
      }
      // a rotary clamp: released before a turn, on again before the next move that is not one
      lines.push(...(turn ? sw.release() : sw.clamp()));
    }
    if (move.type !== 'rapid' && move.f !== pf) {
      w.push(`F${num(move.f)}`);
      pf = move.f;
    }
    motion = code;
    lineOfMove.push(lines.length);
    lines.push(w.join(' '));
  }

  lines.push('');
  lines.push(...sw.allOff(true));
  lines.push('M5');
  lines.push('M30');
  // a drawn move that went out in pieces: the line of its last piece
  let byMove = lineOfMove;
  if (pieces) {
    byMove = [];
    let k = 0;
    for (const n of pieces) {
      k += n;
      byMove.push(lineOfMove[k - 1] ?? -1);
    }
  }
  return { text: lines.join('\n') + '\n', lineOfMove: byMove };
}
