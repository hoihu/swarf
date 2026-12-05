/**
 * An independent look at emitted G-code: reads only the text (no Program, no Job), so it catches
 * emitter bugs that share assumptions with check.ts. Program-level and modal-state rules: the
 * modes said before the first move, a feed before the first cut, the spindle on before any cut
 * (and off again after the M0 of a tool change), nothing outside the boring subset emit.ts
 * writes, and an end with M5 and M30 (or M2) and no motion after it. Geometric rules: arcs whose
 * end lies on the circle their start and centre give, G33 passes that move along Z only, and on
 * the mill no sideways rapid below a height the program already rapided up to since its last cut.
 * Given a rotary (indexed work), its letter is read too: alone on a G0, at the clear height, within
 * the travel, and said before the first cut and again after every M0. Without it, A stays outside.
 * Outputs: M7/M8/M9, and M62–M65 alone on their line with one whole-number P (below `auxOutputs`
 * when that is known); all of them off again at the end. Given the rotary's clamp (its aux output):
 * A turns only with it off, every cut with it on, and it is switched only after a G4 (M64/M65
 * act at once: the G4 waits for the moves before them).
 */
import type { Diagnostic } from './diagnostic.ts';
import type { MachineKind, Rotary } from './schema.ts';

/** What the lint is told about the rotary: its letter, the Z it turns at or above, its travel. */
type LintRotary = Pick<Rotary, 'letter' | 'travel'> & { clear: number };

export interface LintOptions {
  rotary?: LintRotary;
  /** The controller's aux outputs (M62–M65 P 0…n-1); absent: unknown, any whole P. */
  auxOutputs?: number;
  /** The aux output (P) that clamps the rotary (on: clamped); absent: no clamp. */
  clamp?: number;
}

type LintError = Diagnostic & { severity: 'error'; line: number };

const COMMON_G = ['0', '1', '2', '3', '4', '21', '54', '90', '94'];
const SUBSET_G: Record<MachineKind, Set<string>> = {
  lathe: new Set([...COMMON_G, '7', '8', '18', '33', '97']),
  mill: new Set([...COMMON_G, '17']),
};
const SUBSET_M = new Set(['0', '2', '3', '4', '5', '7', '8', '9', '30', '62', '63', '64', '65']);
const AUX_M = ['62', '63', '64', '65'];
/** Every G and M word the lint lets through on either machine (README's G-code row names the same). */
export const subsetWords = (): string[] => [...new Set([...SUBSET_G.lathe, ...SUBSET_G.mill].map((n) => `G${n}`)), ...[...SUBSET_M].map((n) => `M${n}`)];
const LETTERS: Record<MachineKind, string> = { lathe: 'GMXZIKFSP', mill: 'GMXYZIJFSP' };
/** The modes that must be in force before the first move: [needed one of, what to say]. */
const MODES: Record<MachineKind, [string[], string][]> = {
  lathe: [[['21'], 'G21 (mm)'], [['90'], 'G90 (absolute)'], [['94'], 'G94 (feed per minute)'], [['18'], 'G18 (ZX plane)'], [['7', '8'], 'G7 or G8 (diameter or radius X)'], [['97'], 'G97 (S is rpm)']],
  mill: [[['21'], 'G21 (mm)'], [['90'], 'G90 (absolute)'], [['94'], 'G94 (feed per minute)'], [['17'], 'G17 (XY plane)']],
};
const MOTION = new Set(['0', '1', '2', '3', '33']);
/**
 * How far the end of an arc may be off the circle through its start (mm). The arc fitter's circle
 * goes exactly through both ends (arcfit.ts) and the lathe's own arcs are exact, so only the printed
 * digits differ: start, I/J/K and end each rounded to 0.0005 per axis, at most ~3 µm together.
 * 5 µm (the default arc tolerance) on top of that leaves room without hiding a real mistake.
 */
const ARC_TOL = 0.005 + 0.003;

/** A number as G-code writes it: a sign, digits with at most one point (1, -2., .5, +0.25). */
const NUMBER = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)`;
const WORD = new RegExp(String.raw`([A-Z])\s*(${NUMBER})`, 'g');
const READABLE = new RegExp(`^(?:[A-Z]${NUMBER})+$`);

/** A line of G-code without its comments, in upper case. */
const uncommented = (line: string) => line.replace(/\([^)]*\)/g, '').replace(/;.*$/, '').toUpperCase();

/**
 * The words of a line of G-code: letter and number as written (comments left out, a space allowed
 * between the two). What is not a word is skipped; lintGcode reports such lines.
 */
export function words(line: string): { l: string; v: string }[] {
  return [...uncommented(line).matchAll(WORD)].map((m) => ({ l: m[1]!, v: m[2]! }));
}

export function lintGcode(text: string, kind: MachineKind, opt: LintOptions = {}): LintError[] {
  const rot = opt.rotary;
  const letters = LETTERS[kind] + (rot?.letter ?? '');
  const out: LintError[] = [];
  const err = (line: number, code: string, message: string) => out.push({ severity: 'error', code, line, message });
  const seen = new Set<string>();
  let modesChecked = false;
  let motion = '';
  let feed = 0;
  let rpm = 0;
  let spindle = false;
  let ended = 0; // line of M30/M2
  let last = 0;
  let dia = false; // lathe X in G7 is a diameter
  // where the tool is (NaN: not known, as at the start and after the M0 of a tool change)
  const at = { X: NaN, Y: NaN, Z: NaN };
  let top = -Infinity; // mill: the highest Z rapided to since the last cut
  let aSaid = false; // the rotary's angle said since the start or the last M0
  let coolant = false; // M7 or M8 on, not yet M9
  const aux = new Set<number>(); // aux outputs on
  let dwelt = false; // a G4 since the last move

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const ln = i + 1;
    const code = uncommented(lines[i]!).replace(/\s+/g, '');
    if (!code) continue;
    last = ln;
    if (!READABLE.test(code)) {
      err(ln, 'UNREADABLE', `"${lines[i]!.trim()}" is not a list of words`);
      continue;
    }
    const val: Partial<Record<string, number>> = {};
    const g: string[] = [];
    const m: string[] = [];
    let ps = 0;
    for (const w of words(code)) {
      if (w.l === 'P') ps++;
      if (!letters.includes(w.l)) err(ln, 'UNSUPPORTED', `${w.l}${w.v} is outside the subset swarf writes for the ${kind}`);
      else if (w.l === 'G') {
        const c = String(Number(w.v));
        if (SUBSET_G[kind].has(c)) g.push(c);
        else err(ln, 'UNSUPPORTED', `G${c} is outside the subset swarf writes for the ${kind}`);
      } else if (w.l === 'M') {
        const c = String(Number(w.v));
        if (SUBSET_M.has(c)) m.push(c);
        else err(ln, 'UNSUPPORTED', `M${c} is outside the subset swarf writes`);
      } else val[w.l] = Number(w.v);
    }
    for (const c of g) seen.add(c);
    // an aux output: M62–M65 alone with one whole-number P (G4 would read the P as well)
    const am = m.filter((c) => AUX_M.includes(c));
    if (am.length) {
      const p = val.P!;
      if (am.length > 1 || ps !== 1 || g.includes('4') || !Number.isInteger(p) || p < 0) err(ln, 'AUX_P', `M${am[0]} wants one whole-number P (the output), alone on its line`);
      else if (opt.auxOutputs !== undefined && p >= opt.auxOutputs) err(ln, 'AUX_RANGE', `M${am[0]} P${p}: the controller has ${opt.auxOutputs} aux outputs (P0 to P${opt.auxOutputs - 1})`);
      else {
        if (p === opt.clamp && (!dwelt || !['64', '65'].includes(am[0]!))) err(ln, 'CLAMP_NOT_IN_STEP', `M${am[0]} P${p} switches the rotary clamp: M64/M65, after a G4 that waits for the moves before it`);
        if (am[0] === '62' || am[0] === '64') aux.add(p);
        else aux.delete(p);
      }
    }
    if (m.includes('7') || m.includes('8')) coolant = true;
    if (m.includes('9')) coolant = false;
    if (g.includes('7')) dia = true;
    if (g.includes('8')) dia = false;
    if (val.F !== undefined) feed = val.F;
    if (val.S !== undefined) rpm = val.S;
    // the motion mode of this line (modal: axis words alone repeat the last one)
    const mg = g.filter((c) => MOTION.has(c)).at(-1);
    if (mg !== undefined) motion = mg;
    const turns = rot !== undefined && rot.letter in val;
    const moves = mg !== undefined || 'X' in val || 'Y' in val || 'Z' in val || turns;
    if (g.includes('4')) dwelt = true;
    else if (moves) dwelt = false;
    const clamped = opt.clamp !== undefined && aux.has(opt.clamp);
    if (turns && clamped) err(ln, 'A_CLAMPED', `${rot.letter} turns with the rotary clamp on (M64 P${opt.clamp}): release it first (M65 P${opt.clamp})`);
    if (opt.clamp !== undefined && moves && motion !== '0' && !clamped) err(ln, 'A_UNCLAMPED', `G${motion} cuts with the rotary clamp released (no M64 P${opt.clamp} since the last turn)`);

    if (ended && moves) err(ln, 'MOTION_AFTER_END', `motion after the program end on line ${ended}`);
    if (moves && !modesChecked) {
      modesChecked = true;
      for (const [need, say] of MODES[kind]) if (!need.some((c) => seen.has(c))) err(ln, 'MODE_NOT_SET', `first move before ${say} is set`);
    }
    // M3/M4 with the S in force (on this line or before) turns it on; M5 and the M0 of a tool change off
    if (m.includes('5') || m.includes('0')) spindle = false;
    if (m.includes('3') || m.includes('4')) spindle = rpm > 0;
    if (moves && !motion) err(ln, 'NO_MOTION_MODE', 'a move before any G0/G1/G2/G3 is said');
    else if (moves && motion !== '0') {
      const what = `G${motion}`;
      if (!spindle) err(ln, 'SPINDLE_OFF', `${what} cuts with the spindle not known to be on (M3/M4 with S > 0)`);
      if (motion === '33') {
        if (!(Number(val.K) > 0)) err(ln, 'NO_PITCH', 'G33 without a pitch K > 0 on the line');
      } else if (!(feed > 0)) err(ln, 'NO_FEED', `${what} with no feed F > 0 set`);
    }
    if (turns) {
      const a = val[rot.letter]!;
      const axes = 'X' in val || 'Y' in val || 'Z' in val;
      if (motion !== '0' || axes) err(ln, 'A_WITH_AXES', `${rot.letter}${a} must be alone on a G0 (indexed work)`);
      else if (!(at.Z >= rot.clear)) err(ln, 'A_LOW', `${rot.letter} turns with Z ${Number.isNaN(at.Z) ? 'not known' : `at ${at.Z}`}, below the clear height Z${rot.clear}`);
      if (rot.travel !== 'continuous' && !(a >= rot.travel.min && a <= rot.travel.max)) err(ln, 'A_RANGE', `${rot.letter}${a} is outside the travel ${rot.travel.min}…${rot.travel.max}`);
      aSaid = true;
    } else if (rot && moves && ['1', '2', '3'].includes(motion) && !aSaid) err(ln, 'A_UNKNOWN', `G${motion} cuts before ${rot.letter} is said (at the start or since the last M0)`);
    // the target, X as a radius on the lathe
    const to = { ...at };
    for (const a of ['X', 'Y', 'Z'] as const) if (val[a] !== undefined) to[a] = val[a] / (a === 'X' && dia ? 2 : 1);
    const b = kind === 'lathe' ? 'Z' : ('Y' as const); // the arc plane is X and b
    if (moves && (motion === '2' || motion === '3')) {
      if (Number.isNaN(at.X) || Number.isNaN(at[b])) err(ln, 'ARC_NO_START', `G${motion} before the start point (X and ${b}) is known`);
      else {
        // I is a radius even in G7 (grblHAL halves only the X target)
        const cx = at.X + (val.I ?? 0);
        const cb = at[b] + (val[kind === 'lathe' ? 'K' : 'J'] ?? 0);
        const r0 = Math.hypot(at.X - cx, at[b] - cb);
        const r1 = Math.hypot(to.X - cx, to[b] - cb);
        if (Math.abs(r1 - r0) > ARC_TOL) err(ln, 'ARC_RADIUS', `G${motion} ends ${(r1 - r0).toFixed(3)} mm off the circle (radius ${r0.toFixed(3)} at the start, ${r1.toFixed(3)} at the end)`);
      }
    }
    if (moves && motion === '33') {
      if (val.Z === undefined || to.Z === at.Z) err(ln, 'G33_NO_Z', 'G33 with no Z travel (a thread pass runs along Z)');
      if (val.X !== undefined && to.X !== at.X) err(ln, 'G33_MOVES_X', 'G33 also moves X (swarf has no thread pull-out yet)');
    }
    if (kind === 'mill' && moves && motion === '0') {
      const sideways = (val.X !== undefined && to.X !== at.X) || (val.Y !== undefined && to.Y !== at.Y);
      if (sideways && Math.min(at.Z, to.Z) < Math.min(top, 0)) err(ln, 'RAPID_LOW', `G0 sideways at Z${Math.min(at.Z, to.Z)}, below Z${top} rapided to since the last cut`);
      if (!Number.isNaN(to.Z)) top = Math.max(top, to.Z);
    } else if (moves) top = -Infinity;
    if (moves) Object.assign(at, to);
    if (m.includes('0')) {
      at.X = at.Y = at.Z = NaN;
      top = -Infinity;
      aSaid = false;
    }
    if (!ended && (m.includes('30') || m.includes('2'))) {
      ended = ln;
      if (spindle) err(ln, 'SPINDLE_ON_AT_END', 'program ends with the spindle on (no M5 before it)');
      if (coolant || aux.size) err(ln, 'OUTPUT_ON_AT_END', `program ends with ${[...(coolant ? ['M7/M8 (no M9 before it)'] : []), ...[...aux].map((p) => `aux output P${p}`)].join(' and ')} still on`);
    }
  }
  if (!ended) err(last, 'NO_END', 'program does not end with M30 or M2');
  return out;
}
