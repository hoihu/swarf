/**
 * A simulated grblHAL controller as a Transport: it answers like the real one (ok, status reports
 * with MPos and WCO, $I with the receive buffer size), moves in real time at the programmed feed
 * (G0 at the rapid rate), jogs ($J=), holds and resumes, and pauses at M0. For trying the app
 * without a machine, and for the camera calibration, whose routine jogs the machine and watches it.
 *
 * Probing (G38.2–G38.5) stops where `contact` says the tool touches, reports [PRB:…] and answers
 * the line only then, as grbl does; no contact within the distance raises ALARM:5. M8/M9 switch
 * the flood output (A:F in the status), which the simulated camera reads as the line laser.
 *
 * Aux outputs (`aux`, as many as `auxOutputs`): M64/M65 P n switch output n on/off at once, M62/M63 P n
 * with the next move. G4 waits for the moves before it (as grbl's dwell does), so an M65 after it is in step. A P beyond the outputs, none, or not a whole number is refused (error 20, 28, 23),
 * and so is M7 on a build without it (`m7: false`). A reset clears aux unless `resetClearsAux: false`.
 * Which errors a real grblHAL gives for these is still to be read.
 *
 * Soft limits, as grblHAL does them: with $20=1 (refused, error:10, unless homing is on, $22 bit 0)
 * and the machine homed ($H, or `homed`), a motion whose target is outside the travel raises
 * ALARM:2 without moving: what was queued stops, spindle and coolant off, and nothing but a reset
 * and the status is answered until a reset; after it the alarm stays until $X. A jog ($J=) outside
 * gives error:15 and does not move. The travel is grblHAL's work envelope (limits_set_work_envelope
 * in its machine_limits.c): from -$130 to 0 (Y $131, Z $132), less the pull-off $27 at both ends
 * when hard limits are on ($21); with "set machine origin to 0" ($22 bit 3) and the homing direction
 * ($23) negative for the axis, from 0 to +travel instead. A travel of 0 leaves the axis unlimited,
 * as does A (no travel here: $133=0). G2/G3 are checked at their end point only.
 * $H marks the machine homed and does not move it; other $n=v lines are kept and change nothing.
 *
 * Not modelled: acceleration, arcs as arcs (G2/G3 go straight to their end point), hard limits.
 * Lathe mode: X in reports and words is a diameter (G7), as swarf assumes grblHAL reports it.
 *
 * Four axes (`axes: 4`): a rotary A in degrees, in G0/G1, $J=, G10 L2/L20, four numbers in MPos,
 * WCO, PRB and $#, [AXS:4:XYZA] in $I (three: [AXS:3:XYZ]), A rotary in $$ ($376=8); A turns at most at `aRate` and never wraps. With three
 * axes a line with an A word is refused (error 20).
 */
import { RT, type Transport } from './streamer.ts';

/** What each override byte adds to its override (in %); null: back to 100 %. */
const SPINDLE_STEP = new Map<string, number | null>([[RT.spindle100, null], [RT.spindlePlus10, 10], [RT.spindleMinus10, -10], [RT.spindlePlus1, 1], [RT.spindleMinus1, -1]]);
const FEED_STEP = new Map<string, number | null>([[RT.feed100, null], [RT.feedPlus10, 10], [RT.feedMinus10, -10], [RT.feedPlus1, 1], [RT.feedMinus1, -1]]);
const RAPID = new Map<string, number>([[RT.rapid100, 100], [RT.rapid50, 50], [RT.rapid25, 25]]);
const overridden = (now: number, step: number | null) => (step === null ? 100 : Math.max(10, Math.min(200, now + step)));

export interface SimOptions {
  lathe?: boolean;
  /** Work offset (G54), machine coordinates; X a radius on the lathe. */
  wco?: [number, number, number];
  /** Where the machine starts, machine coordinates. */
  mpos?: [number, number, number];
  rapid?: number;
  /** Speed-up factor for tests (1 = real time). */
  speed?: number;
  rxBuffer?: number;
  /** 4: a rotary axis A (degrees). Default 3. */
  axes?: 3 | 4;
  /** A's top rate, degrees/min (its rapid; a feed move of A alone goes at F up to this). */
  aRate?: number;
  /** How many aux outputs (M62–M65 P 0…n-1). Default 4. */
  auxOutputs?: number;
  /** Is M7 (mist) compiled in? Default true. */
  m7?: boolean;
  /** Does a reset switch the aux outputs off? Default true. */
  resetClearsAux?: boolean;
  /** Settings ($n=v) to start with, e.g. { 22: 1, 20: 1, 130: 200 } for soft limits. Default: soft limits off. */
  settings?: Record<number, number>;
  /** Start homed (as after $H). */
  homed?: boolean;
}

type V3 = [number, number, number];
interface Motion {
  to: V3;
  /** Where A ends, degrees (machine). */
  a: number;
  /** mm/min */
  f: number;
  jog: boolean;
  /** G0. */
  rapid?: boolean;
  /** Done when the motion queued before it is over (the spindle switches in step with the moves). */
  then?: () => void;
  /** G4: lines after it wait until the moves before it are done (the dwell itself takes no time here). */
  dwell?: boolean;
  /** G38.2/.3: stop on contact; .4/.5: stop when contact is lost. `fail`: alarm when it never happens. */
  probe?: { towards: boolean; fail: boolean };
}

const fmt = (n: number) => n.toFixed(3);

/** A word as G-code writes it: a letter and a number (the pattern of cam's lint-gcode.ts). */
const NUMBER = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)`;
const WORD = new RegExp(String.raw`([A-Z])\s*(${NUMBER})`, 'g');
const LINE = new RegExp(String.raw`^(?:\s*[A-Z]\s*${NUMBER})*\s*$`);

export class SimGrbl implements Transport {
  readonly lathe: boolean;
  /** Machine position; X is a radius on the lathe. */
  pos: V3;
  wco: V3;
  readonly axes: 3 | 4;
  /** A's machine position and work offset, degrees (four axes only). */
  a = 0;
  wcoA = 0;
  #aRate: number;
  #cb: (t: string) => void = () => {};
  #queue: (Motion | 'M0')[] = [];
  #hold = false;
  #m0 = false;
  #absolute = true;
  #motion = 0;
  #feed = 600;
  #rapid: number;
  #speed: number;
  #rx: number;
  #timer: ReturnType<typeof setInterval>;
  #last = Date.now();
  #closed = false;
  /** Lines held back while a probing move or a dwell runs (grbl parses nothing else meanwhile). */
  #held: string[] = [];
  #alarm = false;
  /** ALARM:2 (a critical event): nothing but a reset and the status until a reset. */
  #blocked = false;
  /** Settings by number ($20 soft limits, $21 hard limits, $22 homing, $23 homing direction, $27 pull-off, $130–$132 travel). */
  #settings = new Map<number, number>([[20, 0], [21, 0], [22, 0], [23, 0], [27, 1], [130, 200], [131, 200], [132, 200]]);
  #homed: boolean;
  /** Flood (M8) and mist (M7) outputs. */
  flood = false;
  mist = false;
  /** Aux outputs (M62–M65 P n). */
  aux: boolean[];
  #m7: boolean;
  #resetClearsAux: boolean;
  /** M62/M63 switches waiting for the next move. */
  #pendingAux: [number, boolean][] = [];
  /** Does the tool touch something at this machine position? (the probe input) */
  contact: (mpos: V3) => boolean = () => false;
  /** Spindle speed as commanded (0: off). */
  spindle = 0;
  #s = 0;
  /** Called as the machine moves (every step of every move), for whoever watches for collisions. */
  onStep: ((mpos: V3, move: { jog: boolean; probe: boolean; rapid: boolean }) => void) | null = null;

  constructor(o: SimOptions = {}) {
    this.lathe = o.lathe ?? false;
    this.pos = [...(o.mpos ?? [0, 0, 0])] as V3;
    this.wco = [...(o.wco ?? [0, 0, 0])] as V3;
    this.#rapid = o.rapid ?? 3000;
    this.axes = o.axes ?? 3;
    this.#aRate = o.aRate ?? 3600;
    this.#speed = o.speed ?? 1;
    this.#rx = o.rxBuffer ?? 1024;
    this.aux = Array<boolean>(o.auxOutputs ?? 4).fill(false);
    this.#m7 = o.m7 ?? true;
    this.#resetClearsAux = o.resetClearsAux ?? true;
    for (const [k, v] of Object.entries(o.settings ?? {})) this.#settings.set(Number(k), v);
    this.#homed = o.homed ?? false;
    this.#timer = setInterval(() => this.#tick(), 10);
    setTimeout(() => this.#emit('\r\nGrblHAL 1.1f [\'$\' or \'$HELP\' for help]\r\n'), 0);
  }

  /** How fast it runs against real time (1: real time); may be changed while it moves. */
  get speed(): number {
    return this.#speed;
  }
  set speed(v: number) {
    if (Number.isFinite(v) && v > 0) this.#speed = v;
  }

  get label(): string {
    return `Simulated ${this.lathe ? 'lathe' : 'mill'}`;
  }

  get state(): string {
    if (this.#alarm) return 'Alarm';
    if (this.#hold || this.#m0) return 'Hold:0';
    const head = this.#queue[0];
    if (!head) return 'Idle';
    return head !== 'M0' && head.jog ? 'Jog' : 'Run';
  }

  onData(cb: (t: string) => void): void {
    this.#cb = cb;
  }

  #emit(t: string): void {
    if (!this.#closed) this.#cb(t);
  }

  async write(data: string): Promise<void> {
    if (data === RT.jogCancel) {
      // jog cancel: drop the jogs, stop where it is
      this.#queue = this.#queue.filter((m) => m === 'M0' || !m.jog);
      return;
    }
    if (SPINDLE_STEP.has(data)) {
      // spindle speed override
      this.spindleOverride = overridden(this.spindleOverride, SPINDLE_STEP.get(data) ?? null);
      return;
    }
    if (FEED_STEP.has(data)) {
      // feed override: 100 %, ±10 %, ±1 % (10 to 200 %); it acts on the move under way too
      this.feedOverride = overridden(this.feedOverride, FEED_STEP.get(data) ?? null);
      return;
    }
    if (RAPID.has(data)) {
      // rapid override: 100, 50 or 25 %
      this.rapidOverride = RAPID.get(data)!;
      return;
    }
    if (data.length === 1 && data.charCodeAt(0) >= 0x80) return; // other real-time commands: ignored
    if (data === RT.status) return this.#emit(`${this.#report()}\r\n`);
    if (data === RT.hold) {
      this.#hold = true;
      return;
    }
    if (data === RT.resume) {
      this.#hold = false;
      if (this.#m0) {
        this.#m0 = false;
        if (this.#queue[0] === 'M0') this.#queue.shift();
      }
      return;
    }
    if (data === RT.reset) {
      this.#blocked = false;
      this.spindleOverride = this.feedOverride = this.rapidOverride = 100;
      this.#queue = [];
      this.#held = [];
      this.#hold = this.#m0 = false;
      // a reset stops the spindle and the coolant, and goes back to the power-on modes
      this.spindle = 0;
      this.flood = this.mist = false;
      this.#pendingAux = [];
      if (this.#resetClearsAux) this.aux.fill(false);
      this.#absolute = true;
      return this.#emit('\r\nGrblHAL 1.1f [\'$\' or \'$HELP\' for help]\r\n');
    }
    if (this.#blocked) return; // grblHAL drops what comes until the reset
    for (const raw of data.split('\n')) {
      const line = raw.trim();
      if (line) this.#held.push(line);
    }
    this.#release();
  }

  async close(): Promise<void> {
    this.#closed = true;
    clearInterval(this.#timer);
  }

  #answer(line: string): void {
    const r = this.#line(line);
    if (r !== null) this.#emit(`${r}\r\n`);
  }

  /** A probe under way, or a G4 waiting for the moves before it: the lines that come meanwhile wait. */
  #holding(): boolean {
    const m = this.#queue[0];
    return (!!m && m !== 'M0' && !!m.probe) || this.#queue.some((q) => q !== 'M0' && q.dwell);
  }

  /** Spindle speed override, percent. */
  spindleOverride = 100;
  /** Feed override, percent (feed moves and probing; jogs are not overridden). */
  feedOverride = 100;
  /** Rapid override, percent: 100, 50 or 25. */
  rapidOverride = 100;

  /** How fast this move goes now, mm/min: its rate with the overrides in force. */
  #rate(m: Motion): number {
    if (m.jog) return m.f;
    return (m.f * (m.rapid ? this.rapidOverride : this.feedOverride)) / 100;
  }

  #report(): string {
    const x = (v: V3, a: number): string => this.#nums(v, a);
    const pins = this.contact(this.pos) ? '|Pn:P' : '';
    const acc = this.flood || this.mist ? `|A:${this.flood ? 'F' : ''}${this.mist ? 'M' : ''}` : '';
    return `<${this.state}|MPos:${x(this.pos, this.a)}|FS:${this.#moving()},${Math.round((this.spindle * this.spindleOverride) / 100)}|WCO:${x(this.wco, this.wcoA)}|Ov:${this.feedOverride},${this.rapidOverride},${this.spindleOverride}${pins}${acc}>`;
  }

  /** A position as grbl writes it: X (a diameter on the lathe) Y Z, and A with four axes. */
  #nums(v: V3, a: number): string {
    return [this.lathe ? v[0] * 2 : v[0], v[1], v[2], ...(this.axes === 4 ? [a] : [])].map(fmt).join(',');
  }

  /** One line: the reply ('ok', 'error:n' or the answer of a $ command); null while a probe runs (answered when it ends). */
  #line(line: string): string | null {
    if (line === '$X') {
      this.#alarm = false;
      return '[MSG:Caution: Unlocked]\r\nok';
    }
    if (this.#alarm && !line.startsWith('$')) return 'error:9';
    if (line === '$I') return '[VER:1.1f.20260101:simulated]\r\n[OPT:VNL,35,' + this.#rx + ']\r\n' + (this.axes === 4 ? '[AXS:4:XYZA]' : '[AXS:3:XYZ]') + '\r\nok';
    // $$: of the settings, those the Run gate reads: A rotary ($376, a mask of axes), and its travel ($133, 0: no limit)
    if (line === '$$') return (this.axes === 4 ? '$133=0\r\n$376=8' : '$376=0') + '\r\nok';
    if (line === '$#') return `[G54:${this.#nums(this.wco, this.wcoA)}]\r\nok`;
    if (line.startsWith('$J=')) return this.#gcode(line.slice(3), true);
    if (line === '$H') {
      // homing marks the machine homed; it does not move (the sim has no switches)
      if (this.#homing) this.#homed = true;
      return 'ok';
    }
    const set = /^\$(\d+)=(-?\d+(?:\.\d*)?)$/.exec(line);
    if (set) {
      const [n, v] = [Number(set[1]), Number(set[2])];
      if (n === 20 && v && !this.#homing) return 'error:10';
      this.#settings.set(n, v);
      return 'ok';
    }
    if (line.startsWith('$')) return 'ok';
    return this.#gcode(line, false);
  }

  #gcode(text: string, jog: boolean): string | null {
    const code = text.replace(/\(.*?\)|;.*$/g, '').toUpperCase();
    // grbl stops at anything that is not a word, such as the second point of X1.2.3: error 1 (expected a letter)
    if (!LINE.test(code)) return 'error:1';
    const words = [...code.matchAll(WORD)].map((m) => ({ l: m[1]!, v: Number(m[2]) }));
    let machineCoords = false;
    let absolute = this.#absolute;
    let motion: number | null = null;
    let g10 = false;
    let L = 0;
    const axes: Partial<Record<'X' | 'Y' | 'Z', number>> = {};
    let a: number | null = null;
    let f: number | null = null;
    let m0 = false;
    let probe: Motion['probe'] | null = null;
    let spin: boolean | null = null;
    let auxM: number | null = null;
    let P: number | null = null;
    let dwell = false;
    for (const w of words) {
      if (w.l === 'G' && Math.abs(w.v - Math.round(w.v)) > 1e-6) {
        if (Math.abs(w.v - 38.2) < 1e-6) probe = { towards: true, fail: true };
        else if (Math.abs(w.v - 38.3) < 1e-6) probe = { towards: true, fail: false };
        else if (Math.abs(w.v - 38.4) < 1e-6) probe = { towards: false, fail: true };
        else if (Math.abs(w.v - 38.5) < 1e-6) probe = { towards: false, fail: false };
        else return 'error:20';
      } else if (w.l === 'M' && w.v === 8) this.flood = true;
      else if (w.l === 'M' && w.v === 7) {
        if (!this.#m7) return 'error:20';
        this.mist = true;
      } else if (w.l === 'M' && w.v >= 62 && w.v <= 65) auxM = w.v;
      else if (w.l === 'P') P = w.v;
      else if (w.l === 'M' && w.v === 9) this.flood = this.mist = false;
      else if (w.l === 'S') this.#s = w.v;
      else if (w.l === 'M' && (w.v === 3 || w.v === 4)) spin = true;
      else if (w.l === 'M' && (w.v === 5 || w.v === 30 || w.v === 2)) spin = false;
      else if (w.l === 'G') {
        if (w.v === 53) machineCoords = true;
        else if (w.v === 90) absolute = true;
        else if (w.v === 91) absolute = false;
        else if ([0, 1, 2, 3, 33].includes(w.v)) motion = w.v;
        else if (w.v === 10) g10 = true;
        else if (w.v === 4) dwell = true;
      } else if (w.l === 'L') L = w.v;
      else if (w.l === 'X' || w.l === 'Y' || w.l === 'Z') axes[w.l] = w.l === 'X' && this.lathe ? w.v / 2 : w.v;
      else if (w.l === 'A') {
        // a three-axis grbl has no A: unsupported (the exact code a real one gives is still to be read)
        if (this.axes === 3) return 'error:20';
        a = w.v;
      } else if (w.l === 'F') f = w.v;
      else if (w.l === 'M' && (w.v === 0 || w.v === 1)) m0 = true;
    }
    if (jog && spin !== null) return 'error:16';
    if (auxM !== null) {
      if (P === null) return 'error:28';
      if (!Number.isInteger(P)) return 'error:23';
      if (P < 0 || P >= this.aux.length) return 'error:20';
      if (auxM >= 64) this.aux[P] = auxM === 64;
      else this.#pendingAux.push([P, auxM === 62]);
    }
    if (spin !== null) {
      // in step with the moves: when those queued before it are done
      const rpm = spin ? this.#s : 0;
      this.#queue.push({ to: this.#end(), a: this.#endA(), f: 1, jog: false, then: () => (this.spindle = rpm) });
    }
    if (g10) {
      // G10 L2 P1: the work offset itself (machine coordinates); L20 P1: so that here reads the given values
      if (L !== 2 && L !== 20) return 'error:20';
      const end = this.#end();
      (['X', 'Y', 'Z'] as const).forEach((l, i) => {
        if (axes[l] !== undefined) this.wco[i] = L === 2 ? axes[l]! : end[i]! - axes[l]!;
      });
      if (a !== null) this.wcoA = L === 2 ? a : this.#endA() - a;
      return 'ok';
    }
    if (!jog) {
      this.#absolute = absolute;
      if (motion !== null && motion !== 33) this.#motion = motion;
    }
    if (f !== null && !jog) this.#feed = f;
    if (m0) {
      this.#queue.push('M0');
      return 'ok';
    }
    if (dwell && !jog && this.#queue.length) {
      // a dwell waits for the planner to empty, as grbl's does: answered, and the next line read, once the moves before it are done
      this.#queue.push({ to: this.#end(), a: this.#endA(), f: 1, jog: false, dwell: true, then: () => (this.#emit('ok\r\n'), this.#release()) });
      return null;
    }
    if (!Object.keys(axes).length && a === null) return probe ? 'error:26' : 'ok';
    if ((jog || probe) && f === null && !this.#feed) return 'error:22';
    if (jog && f === null) return 'error:22';
    const from = this.#end();
    const to = [...from] as V3;
    (['X', 'Y', 'Z'] as const).forEach((a, i) => {
      const v = axes[a];
      if (v === undefined) return;
      to[i] = !absolute ? from[i]! + v : machineCoords ? v : v + this.wco[i]!;
    });
    const fromA = this.#endA();
    const toA = a === null ? fromA : !absolute ? fromA + a : machineCoords ? a : a + this.wcoA;
    const outside = this.#outside(to);
    if (outside && jog) return 'error:15';
    if (probe) {
      // already touching (or not, for .4/.5) before moving: an alarm for every variant, as grbl does
      if (this.contact(this.#end()) === probe.towards) {
        this.#alarm = true;
        return 'ALARM:4';
      }
      if (outside) return this.#softLimit();
      this.#auxWithMove();
      this.#queue.push({ to, a: fromA, f: f ?? this.#feed, jog: false, probe });
      return null;
    }
    if (outside) return this.#softLimit();
    const rapid = !jog && (motion ?? this.#motion) === 0;
    const speed = jog ? f! : rapid ? this.#rapid : this.#feed;
    if (!jog) this.#auxWithMove();
    this.#queue.push({ to, a: toA, f: speed, jog, rapid });
    return 'ok';
  }

  get #homing(): boolean {
    return ((this.#settings.get(22) ?? 0) & 1) === 1;
  }

  /** Is this machine position outside the soft limits? (never with $20=0 or before homing) */
  #outside(to: V3): boolean {
    if (!this.#settings.get(20) || !this.#homed) return false;
    const s = (n: number) => this.#settings.get(n) ?? 0;
    return to.some((v, i) => {
      const travel = s(130 + i);
      if (!(travel > 0)) return false;
      const pull = s(21) ? s(27) : 0;
      const [min, max] = s(22) & 8 && s(23) & (1 << i) ? [0, travel - pull] : [-travel + pull, s(22) & 8 ? 0 : -pull];
      return v < min - 1e-9 || v > max + 1e-9;
    });
  }

  /** A motion target outside the soft limits: stop where it is, spindle and coolant off, ALARM:2 until a reset and $X. */
  #softLimit(): string {
    this.#queue = [];
    this.#held = [];
    this.#pendingAux = [];
    this.spindle = 0;
    this.flood = this.mist = false;
    this.#alarm = this.#blocked = true;
    return 'ALARM:2\r\n[MSG:Reset to continue]';
  }

  /** M62/M63 waiting: switch as the next move starts (once those before it are done). */
  #auxWithMove(): void {
    const pending = this.#pendingAux;
    if (!pending.length) return;
    this.#pendingAux = [];
    this.#queue.push({ to: this.#end(), a: this.#endA(), f: 1, jog: false, then: () => pending.forEach(([p, on]) => (this.aux[p] = on)) });
  }

  #prb(ok: boolean): string {
    const p = this.pos;
    return `[PRB:${this.#nums(p, this.a)}:${ok ? 1 : 0}]`;
  }

  /** A probing move ended (touched, or reached its end): report, answer the line, go on with the held ones. */
  #probeDone(ok: boolean, fail: boolean): void {
    this.#queue.shift();
    if (ok || !fail) this.#emit(`${this.#prb(ok)}\r\nok\r\n`);
    else {
      this.#alarm = true;
      this.#queue = [];
      this.#held = [];
      this.#emit('ALARM:5\r\n');
      return;
    }
    this.#release();
  }

  #releasing = false;
  /** Answer the lines that came, in order, until a probe or a dwell has to wait (a line written while answering joins the end). */
  #release(): void {
    if (this.#releasing) return;
    this.#releasing = true;
    while (this.#held.length && !this.#holding()) this.#answer(this.#held.shift()!);
    this.#releasing = false;
  }

  /** The feed rate of the move under way as the report gives it (0 when nothing moves). */
  #moving(): number {
    const m = this.#queue[0];
    if (!m || m === 'M0' || this.#hold) return 0;
    return Math.round(this.#rate(m));
  }

  /** Where the queued motion ends (machine coordinates). */
  #end(): V3 {
    for (let i = this.#queue.length - 1; i >= 0; i--) {
      const m = this.#queue[i]!;
      if (m !== 'M0') return [...m.to] as V3;
    }
    return [...this.pos] as V3;
  }

  /** Where A ends after the queued motion (machine, degrees). */
  #endA(): number {
    for (let i = this.#queue.length - 1; i >= 0; i--) {
      const m = this.#queue[i]!;
      if (m !== 'M0') return m.a;
    }
    return this.a;
  }

  #tick(): void {
    const now = Date.now();
    let dt = ((now - this.#last) / 60000) * this.#speed; // minutes
    this.#last = now;
    if (this.#hold) return;
    while (dt > 0 && this.#queue.length) {
      const m = this.#queue[0]!;
      if (m === 'M0') {
        this.#m0 = true;
        return;
      }
      const d = m.to.map((v, i) => v - this.pos[i]!) as V3;
      const len = Math.hypot(...d);
      const f = this.#rate(m);
      // no more than half a millimetre at a time where someone watches the way
      const step = this.onStep ? Math.min(f * dt, 0.5) : f * dt;
      if (m.probe) {
        // move, and find where along this step the input changed (to a micrometre)
        const from = this.pos;
        const go = Math.min(step, len);
        const at = (t: number) => from.map((v, i) => v + (d[i]! * t) / Math.max(len, 1e-12)) as V3;
        const hit = (t: number) => this.contact(at(t)) === m.probe!.towards;
        if (hit(go)) {
          let lo = 0;
          let hi = go;
          while (hi - lo > 0.0005) {
            const mid = (lo + hi) / 2;
            if (hit(mid)) hi = mid;
            else lo = mid;
          }
          this.pos = at(hi);
          this.#probeDone(true, m.probe.fail);
          return;
        }
        this.pos = at(go);
        if (go >= len - 1e-12) {
          this.#probeDone(false, m.probe.fail);
          return;
        }
        dt = 0;
        continue;
      }
      // the move takes as long as its slower part: X Y Z at the rate, or A at its own (a feed or jog of A at F up to it)
      const da = m.a - this.a;
      const time = Math.max(len / f, Math.abs(da) / (m.rapid ? this.#aRate : Math.min(f, this.#aRate)));
      const go = time > 0 ? Math.min(1, (len > 0 ? step / len : Infinity), dt / time) : 1;
      if (this.onStep) this.onStep(this.pos.map((v, i) => v + d[i]! * go) as V3, { jog: m.jog, probe: false, rapid: !!m.rapid });
      if (go >= 1) {
        this.pos = [...m.to] as V3;
        this.a = m.a;
        this.#queue.shift();
        m.then?.();
        dt -= time;
      } else {
        this.pos = this.pos.map((v, i) => v + d[i]! * go) as V3;
        this.a += da * go;
        dt -= go * time;
      }
    }
  }
}
