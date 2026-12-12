import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RT, SimGrbl, Streamer, classify, parseStatus, prepare, type JobState, type Transport } from '../src/index.ts';

/**
 * A pretend grblHAL: lines go into its receive buffer and are "executed" one per tick, each
 * answered with ok (or the error/alarm a test asks for). It fails the test if the sender ever
 * overfills the buffer.
 */
class FakeGrbl implements Transport {
  rx: string[] = [];
  used = 0;
  maxUsed = 0;
  executed: string[] = [];
  realtime: string[] = [];
  state = 'Idle';
  errorOn: string | null = null;
  #cb: (t: string) => void = () => {};
  #timer: ReturnType<typeof setInterval>;
  readonly size: number;
  constructor(size = 128) {
    this.size = size;
    this.#timer = setInterval(() => this.#tick(), 1);
  }
  onData(cb: (t: string) => void) {
    this.#cb = cb;
  }
  emit(text: string) {
    this.#cb(text);
  }
  /** Does not hold (a move that cannot be interrupted). */
  ignoreHold = false;
  /** Answers nothing (cable pulled). */
  dead = false;
  async write(data: string) {
    if (this.dead) return;
    if (data.length === 1 && '?!~\x18\x90\x91\x92'.includes(data)) {
      this.realtime.push(data);
      if (data === RT.status) this.emit(`<${this.state}|MPos:1.000,2.000,3.000|FS:0,0|WCO:1.000,0.000,0.000>\r\n`);
      if (data === RT.hold && !this.ignoreHold) this.state = 'Hold:0';
      if (data === RT.resume) this.state = 'Run';
      if (data === RT.reset) {
        this.rx = [];
        this.used = 0;
        this.state = 'Idle';
        this.emit('\r\nGrblHAL 1.1f [\'$\' or \'$HELP\' for help]\r\n');
      }
      return;
    }
    for (const line of data.split('\n').filter(Boolean)) {
      this.rx.push(line);
      this.used += line.length + 1;
      this.maxUsed = Math.max(this.maxUsed, this.used);
      if (this.used > this.size) throw new Error(`buffer overflow: ${this.used} > ${this.size}`);
    }
  }
  async close() {
    clearInterval(this.#timer);
  }
  #tick() {
    if (this.dead || this.state.startsWith('Hold') || this.state === 'Alarm') return;
    const line = this.rx.shift();
    if (line === undefined) {
      if (this.state === 'Run') this.state = 'Idle';
      return;
    }
    this.state = 'Run';
    this.used -= line.length + 1;
    this.executed.push(line);
    if (line === this.errorOn) this.emit('error:20\r\n');
    else this.emit('ok\r\n');
    if (line === 'M0') this.state = 'Hold:0';
  }
}

const program = (n: number) => ['(test)', 'G21 G90 G94 G54', 'G17', ...Array.from({ length: n }, (_, i) => `G1 X${(i * 0.731).toFixed(3)} Y${(i * 1.17).toFixed(3)} F600`), 'M30'].join('\n');

function until(s: Streamer, states: JobState[], log: JobState[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout, states: ${log.join(',')}`)), 4000);
    const check = setInterval(() => {
      if (states.includes(s.jobState)) {
        clearTimeout(t);
        clearInterval(check);
        resolve();
      }
    }, 2);
  });
}

describe('parsing', () => {
  it('reads status reports and works out the work position', () => {
    const r = parseStatus('<Run|MPos:10.000,5.000,-2.000|FS:500,8000|WCO:2.000,1.000,-1.000|Ov:100,100,90>')!;
    expect(r.status).toMatchObject({ state: 'Run', mpos: [10, 5, -2], wpos: [8, 4, -1], feed: 500, spindle: 8000, ov: [100, 100, 90] });
    // a later report without WCO uses the one remembered
    expect(parseStatus('<Idle|MPos:3.000,1.000,0.000|FS:0,0>', r.wco)!.status.wpos).toEqual([1, 0, 1]);
    expect(parseStatus('<Hold:1|WPos:1.000,2.000,3.000>')!.status).toMatchObject({ state: 'Hold', sub: 1, wpos: [1, 2, 3] });
  });

  it('classifies messages', () => {
    expect(classify('ok').incoming).toEqual({ kind: 'ok' });
    expect(classify('error:22').incoming).toEqual({ kind: 'error', code: 22 });
    expect(classify('ALARM:1').incoming).toEqual({ kind: 'alarm', code: 1 });
    expect(classify('GrblHAL 1.1f [\'$\' for help]').incoming.kind).toBe('welcome');
    expect(classify('[MSG:Pgm End]').incoming).toEqual({ kind: 'msg', text: 'Pgm End' });
  });

  it('strips comments and blank lines but remembers source lines', () => {
    expect(prepare('(hi)\n\nG0 X1 (move)\n; note\n%\nM30')).toEqual([{ text: 'G0 X1', source: 2 }, { text: 'M30', source: 5 }]);
  });
});

describe('streaming', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps the receive buffer full but never overfills it', async () => {
    const g = new FakeGrbl(128);
    const states: JobState[] = [];
    let acked = 0;
    const s = new Streamer(g, { job: (st) => states.push(st), progress: (a) => (acked = a) }, { rxBuffer: 127, pollMs: 5 });
    await s.run(program(300));
    await until(s, ['done', 'failed'], states);
    await s.close();
    expect(states.at(-1)).toBe('done');
    expect(g.executed).toHaveLength(303);
    expect(acked).toBe(303);
    expect(g.maxUsed).toBeLessThanOrEqual(127);
    expect(g.maxUsed).toBeGreaterThan(90); // more than one line in flight
  });

  it('stops at the first error and says which line', async () => {
    const g = new FakeGrbl();
    g.errorOn = 'G1 X3.655 Y5.850 F600';
    const states: JobState[] = [];
    let message = '';
    const s = new Streamer(g, { job: (st, m) => { states.push(st); if (m) message = m; } }, { pollMs: 3 });
    await s.run(program(50));
    await until(s, ['failed', 'done'], states);
    await new Promise((r) => setTimeout(r, 30));
    await s.close();
    expect(states.at(-1)).toBe('failed');
    expect(message).toMatch(/error:20 on line 9 .*unsupported G-code/);
    // the controller would run on with the lines it has, past the one it skipped: held at once, then reset
    const hold = g.realtime.indexOf(RT.hold);
    expect(hold).toBeGreaterThanOrEqual(0);
    expect(g.realtime.indexOf(RT.reset)).toBeGreaterThan(hold);
    expect(g.executed.length).toBeLessThan(10);
    expect(s.bufferUsed).toBe(0);
  });

  it('refuses to start unless the controller is idle', async () => {
    const g = new FakeGrbl();
    const s = new Streamer(g, {}, { pollMs: 3 });
    g.state = 'Hold:0';
    await new Promise((r) => setTimeout(r, 15));
    await expect(s.run(program(3))).rejects.toThrow(/must be idle/);
    g.state = 'Alarm';
    await new Promise((r) => setTimeout(r, 15));
    await expect(s.run(program(3))).rejects.toThrow(/alarm/);
    await s.close();
    expect(g.executed).toEqual([]);
  });

  it('at M0 (a tool change) waits with the controller idle and free, and goes on at resume', async () => {
    const g = new FakeGrbl();
    const states: JobState[] = [];
    const s = new Streamer(g, { job: (st) => states.push(st) }, { pollMs: 3 });
    await s.run('G0 X1\nM0\nG0 X2\nM30');
    await until(s, ['waiting'], states);
    // M0 itself is not sent: a controller paused by it takes no jog and no zero setting
    expect(g.executed).toEqual(['G0 X1']);
    expect(s.state).toBe('Idle');
    // touching off: commands go through, and their answers come back
    expect(await s.request('G10 L20 P1 Z0')).toEqual({ ok: true });
    await expect(s.run('G0 X9')).rejects.toThrow(/already running/);
    await s.resume();
    await until(s, ['done'], states);
    await s.close();
    expect(g.executed).toEqual(['G0 X1', 'G10 L20 P1 Z0', 'G0 X2', 'M30']);
    expect(states).toEqual(['running', 'waiting', 'running', 'done']);
  });

  it('an alarm or a reset while waiting at a tool change ends the program (the position may be lost)', async () => {
    for (const [say, end] of [['ALARM:1\r\n', 'failed'], ["\r\nGrblHAL 1.1f ['$' or '$HELP' for help]\r\n", 'stopped']] as const) {
      const g = new FakeGrbl();
      const states: JobState[] = [];
      const s = new Streamer(g, { job: (st) => states.push(st) }, { pollMs: 3 });
      await s.run('G0 X1\nM0\nG0 X2\nM30');
      await until(s, ['waiting'], states);
      g.emit(say);
      expect(s.jobState).toBe(end);
      g.state = 'Idle';
      await s.resume();
      await new Promise((r) => setTimeout(r, 20));
      await s.close();
      expect(g.executed).toEqual(['G0 X1']);
    }
  });

  it('stop while nothing moves resets at once and drops the job', async () => {
    const g = new FakeGrbl();
    const states: JobState[] = [];
    const s = new Streamer(g, { job: (st) => states.push(st) }, { pollMs: 0 });
    await s.run(program(500));
    await s.stop();
    await s.close();
    expect(states).toEqual(['running', 'stopped']);
    expect(g.realtime).toContain(RT.reset);
    expect(s.bufferUsed).toBe(0);
  });

  it('stop while moving holds first (the position stays true) and resets once it stands', async () => {
    const g = new FakeGrbl();
    const states: JobState[] = [];
    const s = new Streamer(g, { job: (st) => states.push(st) }, { pollMs: 3 });
    await s.run(program(500));
    await new Promise((r) => setTimeout(r, 20));
    expect(s.state).toBe('Run');
    await s.stop();
    expect(g.realtime.at(-1)).toBe(RT.hold);
    await new Promise((r) => setTimeout(r, 20));
    await s.close();
    expect(states).toEqual(['running', 'stopped']);
    const rt = g.realtime.filter((c) => c !== RT.status);
    expect(rt).toEqual([RT.hold, RT.reset]);
  });

  it('a controller that will not stand still is reset anyway after a moment', async () => {
    vi.useFakeTimers();
    const g = new FakeGrbl();
    g.ignoreHold = true;
    const s = new Streamer(g, {}, { pollMs: 3 });
    await s.run(program(2000));
    await vi.advanceTimersByTimeAsync(20);
    await s.stop();
    expect(g.realtime).not.toContain(RT.reset);
    await vi.advanceTimersByTimeAsync(1600);
    await s.close();
    expect(g.realtime).toContain(RT.reset);
  }, 30000);

  it('notices a controller that stops answering: the job fails and says so', async () => {
    vi.useFakeTimers();
    const g = new FakeGrbl();
    const states: JobState[] = [];
    let message = '';
    const link: boolean[] = [];
    const s = new Streamer(g, { job: (st, m) => { states.push(st); if (m) message = m; }, link: (l) => link.push(l) }, { pollMs: 20 });
    await s.run(program(4000));
    await vi.advanceTimersByTimeAsync(60);
    g.dead = true;
    await vi.advanceTimersByTimeAsync(2300);
    expect(s.lost).toBe(true);
    expect(states.at(-1)).toBe('failed');
    expect(message).toMatch(/connection is lost.*emergency stop/);
    await expect(s.run(program(3))).rejects.toThrow(/does not answer/);
    // it comes back
    g.dead = false;
    await vi.advanceTimersByTimeAsync(60);
    expect(s.lost).toBe(false);
    expect(link).toEqual([true, false]);
    await s.close();
  }, 30000);

  it('learns the buffer size from $I', () => {
    const g = new FakeGrbl(1024);
    const s = new Streamer(g, {}, { pollMs: 0 });
    g.emit('[OPT:VNMHL,35,1024,3,0]\r\nok\r\n');
    void s.close();
    // one byte kept free, as grbl's own senders do
    expect(s.rxBuffer).toBe(1023);
  });
});

describe('simulated controller', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  it('streams a program, reports MPos and WCO, jogs in machine coordinates and waits at M0', async () => {
    const sim = new SimGrbl({ wco: [-100, -50, -20], speed: 200 });
    const states: string[] = [];
    const s = new Streamer(sim, { status: (st) => states.push(st.state) }, { pollMs: 5 });
    await s.send('$I');
    expect(s.rxBuffer).toBe(1023);
    await wait(20); // its welcome line first: a restart drops whatever runs
    await s.run('G21 G90 G54\nG0 X10 Y5 Z2\nM0\nG1 X20 F600\nM30\n');
    await wait(100);
    expect(s.last?.wpos).toEqual([10, 5, 2]);
    expect(s.last?.mpos).toEqual([-90, -45, -18]);
    // the tool change: everything before it done, the controller idle (not held: it can be jogged)
    expect(s.last?.state).toBe('Idle');
    expect(s.jobState).toBe('waiting');
    await s.resume();
    await wait(150);
    expect(s.last?.wpos?.[0]).toBeCloseTo(20, 3);
    await s.send('$J=G53 G90 X-50 Y-30 Z-10 F3000');
    await wait(150);
    expect(s.last?.mpos).toEqual([-50, -30, -10]);
    await s.close();
    await sim.close();
  });

  it('runs faster or slower when its speed is changed while it moves', async () => {
    const sim = new SimGrbl();
    const s = new Streamer(sim, {}, { pollMs: 5 });
    await wait(20);
    // 600 mm/min: 10 mm/s in real time, a long way to go
    await s.run('G21 G90 G54\nG1 X1000 F600\nM30\n');
    await wait(100);
    const a = s.last?.wpos?.[0] ?? 0;
    sim.speed = 20;
    expect(sim.speed).toBe(20);
    await wait(100);
    const b = s.last?.wpos?.[0] ?? 0;
    // a tenth of a second: about 1 mm in real time, about 20 mm at twenty times
    expect(a).toBeLessThan(3);
    expect(b - a).toBeGreaterThan(10);
    await s.close();
    await sim.close();
  });

  it('spindle speed override: ±10 and ±1 %, reported, cleared by a reset', async () => {
    const sim = new SimGrbl({ speed: 200 });
    const s = new Streamer(sim, {}, { pollMs: 5 });
    await wait(20);
    await s.send('M3 S6000');
    await wait(40);
    expect(s.last?.spindle).toBe(6000);
    expect(s.last?.ov).toEqual([100, 100, 100]);
    await s.override(RT.spindleMinus10);
    await s.override(RT.spindleMinus1);
    await s.override(RT.spindleMinus1);
    await wait(40);
    expect(s.last?.ov).toEqual([100, 100, 88]);
    expect(s.last?.spindle).toBe(5280);
    await s.override(RT.spindle100);
    await s.override(RT.spindlePlus10);
    await wait(40);
    expect(s.last?.spindle).toBe(6600);
    await s.stop();
    await wait(60);
    expect(sim.spindleOverride).toBe(100);
    await s.close();
    await sim.close();
  });

  it('feed and rapid overrides: reported, slow the moves, cleared by a reset', async () => {
    const sim = new SimGrbl({ rapid: 6000 });
    const s = new Streamer(sim, {}, { pollMs: 5 });
    await s.override(RT.feedMinus10);
    await s.override(RT.feedMinus10);
    await s.override(RT.rapid25);
    await wait(40);
    expect(s.last?.ov).toEqual([80, 25, 100]);
    // 6000 mm/min at 25 %: 25 mm/s, so a quarter of a second covers about 6 mm, not 25
    await s.send('G0 X100');
    await wait(250);
    const x = s.last!.mpos![0]!;
    expect(x).toBeGreaterThan(2);
    expect(x).toBeLessThan(12);
    await s.override(RT.rapid100);
    await s.override(RT.feed100);
    await s.override(RT.feedPlus10);
    await wait(40);
    expect(s.last?.ov).toEqual([110, 100, 100]);
    await s.stop();
    await wait(60);
    expect([sim.feedOverride, sim.rapidOverride]).toEqual([100, 100]);
    await s.close();
    await sim.close();
  });

  it('lathe: X as a diameter in words and reports', async () => {
    const sim = new SimGrbl({ lathe: true, wco: [-30, 0, -120], speed: 500 });
    const s = new Streamer(sim, {}, { pollMs: 5 });
    await s.send('G0 X20 Z-5');
    await wait(80);
    expect(sim.pos).toEqual([-20, 0, -125]);
    expect(s.last?.wpos).toEqual([20, 0, -5]);
    await s.close();
    await sim.close();
  });
});

describe('soft limits (simulated controller)', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  // homing on ($22=1), soft limits on ($20=1), 200 x 150 x 100 of travel in negative space
  const limited = { 22: 1, 20: 1, 130: 200, 131: 150, 132: 100 };
  const open = async (o: ConstructorParameters<typeof SimGrbl>[0]) => {
    const sim = new SimGrbl({ wco: [-150, -100, -50], mpos: [-100, -50, -10], speed: 300, ...o });
    const lines: string[] = [];
    sim.onData((t) => lines.push(...t.split(/\r?\n/).filter(Boolean)));
    await wait(20);
    lines.length = 0;
    const say = async (l: string) => {
      await sim.write(`${l}\n`);
      await wait(60);
    };
    return { sim, lines, say };
  };

  it('$20=1 and homed: a G0 beyond the X travel raises ALARM:2 without moving; reset, then $X unlocks', async () => {
    const { sim, lines, say } = await open({ settings: limited });
    await say('$H');
    await say('M3 S1000');
    lines.length = 0;
    // X60 in G54 is machine X-90: inside; X160 is machine X10, beyond the top of the travel (0)
    await say('G0 X160');
    expect(lines).toEqual(['ALARM:2', '[MSG:Reset to continue]']);
    expect(sim.pos).toEqual([-100, -50, -10]);
    expect(sim.state).toBe('Alarm');
    expect(sim.spindle).toBe(0);
    // everything but reset and the status is ignored until a reset
    lines.length = 0;
    await say('$X');
    expect(lines).toEqual([]);
    await sim.write(RT.reset);
    await wait(20);
    expect(sim.state).toBe('Alarm');
    lines.length = 0;
    await say('G0 X60');
    expect(lines).toEqual(['error:9']);
    await say('$X');
    expect(sim.state).toBe('Idle');
    await say('G0 X60');
    await wait(100);
    expect(sim.pos).toEqual([-90, -50, -10]);
    await sim.close();
  });

  it('$20=1 and homed: below the travel (machine X-200 and less) alarms too', async () => {
    const { sim, lines, say } = await open({ settings: limited, homed: true });
    await say('G53 G0 X-200.5');
    expect(lines[0]).toBe('ALARM:2');
    expect(sim.pos).toEqual([-100, -50, -10]);
    await sim.close();
  });

  it('$20=1 and homed: a jog beyond gives error:15 and does not move; one inside runs', async () => {
    const { sim, lines, say } = await open({ settings: limited, homed: true });
    await say('$J=G91 Y-120 F3000');
    expect(lines).toEqual(['error:15']);
    await wait(60);
    expect(sim.pos).toEqual([-100, -50, -10]);
    expect(sim.state).toBe('Idle');
    lines.length = 0;
    await say('$J=G91 Y-90 F6000');
    expect(lines).toEqual(['ok']);
    await wait(100);
    expect(sim.pos).toEqual([-100, -140, -10]);
    await sim.close();
  });

  it('$20=1 but not homed: no soft limits (grblHAL checks homed axes only)', async () => {
    const { sim, lines, say } = await open({ settings: limited });
    await say('G0 X160');
    expect(lines).toEqual(['ok']);
    await wait(100);
    expect(sim.pos[0]).toBeCloseTo(10, 3);
    await sim.close();
  });

  it('$20=0: the same out-of-travel move runs as before', async () => {
    const { sim, lines, say } = await open({ settings: { ...limited, 20: 0 }, homed: true });
    await say('G0 X160');
    expect(lines).toEqual(['ok']);
    await wait(100);
    expect(sim.pos[0]).toBeCloseTo(10, 3);
    await sim.close();
  });

  it('$20=1 is refused while homing is off ($22=0), as grblHAL does (error:10)', async () => {
    const { sim, lines, say } = await open({});
    await say('$20=1');
    expect(lines).toEqual(['error:10']);
    await sim.close();
  });
});

describe('probing (simulated controller)', () => {
  it('G38.2 stops on contact, reports [PRB], answers the line only then, and holds the next lines back', async () => {
    const sim = new SimGrbl({ mpos: [0, 0, -50], speed: 300 });
    sim.contact = (p) => p[2] <= -61.234;
    const probes: number[][] = [];
    const s = new Streamer(sim, { probe: (p) => probes.push([...p.mpos, p.ok ? 1 : 0]) }, { pollMs: 5 });
    const order: string[] = [];
    await new Promise((r) => setTimeout(r, 20)); // the welcome line first (it means: reset)
    const a = s.request('G91 G38.2 Z-20 F100').then((r) => order.push(`probe ${r.ok}`));
    const b = s.request('G90').then((r) => order.push(`g90 ${r.ok}`));
    await Promise.all([a, b]);
    expect(order).toEqual(['probe true', 'g90 true']);
    expect(probes).toHaveLength(1);
    expect(probes[0]![2]).toBeCloseTo(-61.234, 2);
    expect(s.lastProbe?.ok).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(s.last?.pins).toBe('P');
    await s.close();
    await sim.close();
  });

  it('no contact within the distance: ALARM:5, and the waiting request hears of it; $X unlocks', async () => {
    const sim = new SimGrbl({ mpos: [0, 0, -50], speed: 300 });
    sim.contact = (p) => p[2] <= -90;
    const s = new Streamer(sim, {}, { pollMs: 5 });
    await new Promise((r) => setTimeout(r, 20));
    const r = await s.request('G91 G38.2 Z-10 F200');
    expect(r).toMatchObject({ ok: false, alarm: 5 });
    expect((await s.request('G0 X1')).ok).toBe(false);
    await s.request('$X');
    expect((await s.request('G90 G0 X1')).ok).toBe(true);
    await s.close();
    await sim.close();
  });

  it('M8 switches the flood output, seen in the status', async () => {
    const sim = new SimGrbl({ speed: 300 });
    const s = new Streamer(sim, {}, { pollMs: 5 });
    await new Promise((r) => setTimeout(r, 20));
    await s.request('M8');
    await new Promise((r) => setTimeout(r, 30));
    expect(s.last?.acc).toBe('F');
    await s.request('M9');
    await new Promise((r) => setTimeout(r, 30));
    expect(s.last?.acc).toBeUndefined();
    await s.close();
    await sim.close();
  });
});

describe('aux outputs (simulated controller)', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const open = async (o: ConstructorParameters<typeof SimGrbl>[0] = {}) => {
    const sim = new SimGrbl({ speed: 300, ...o });
    const s = new Streamer(sim, {}, { pollMs: 5 });
    await wait(20);
    return { sim, s, done: async () => (await s.close(), await sim.close()) };
  };

  it('M64 P1 switches aux 1 on at once, M65 P1 off', async () => {
    const { sim, s, done } = await open();
    expect(sim.aux).toEqual([false, false, false, false]);
    expect((await s.request('M64 P1')).ok).toBe(true);
    expect(sim.aux).toEqual([false, true, false, false]);
    expect((await s.request('M65 P1')).ok).toBe(true);
    expect(sim.aux[1]).toBe(false);
    await done();
  });

  it('M62 P1 waits for the next move; M63 P1 too', async () => {
    const { sim, s, done } = await open({ speed: 1 });
    expect((await s.request('M62 P1')).ok).toBe(true);
    await wait(30);
    expect(sim.aux[1]).toBe(false);
    await s.request('G1 X1 F6000');
    await wait(30);
    expect(sim.aux[1]).toBe(true);
    await s.request('M63 P1');
    await wait(30);
    expect(sim.aux[1]).toBe(true);
    await s.request('G1 X2');
    await wait(30);
    expect(sim.aux[1]).toBe(false);
    await done();
  });

  it('G4 waits for the moves before it: an M65 after it switches when they are done, not at once', async () => {
    const { sim, done } = await open({ speed: 1 });
    await sim.write('M64 P1\nG1 X5 F3000\nG4 P0\nM65 P1\n');
    await wait(30);
    expect(sim.aux[1]).toBe(true);
    await wait(150);
    expect(sim.aux[1]).toBe(false);
    await sim.write('M64 P1\nG1 X0\nM65 P1\n');
    expect(sim.aux[1]).toBe(false);
    await done();
  });

  it('a P beyond the outputs, no P, or a P that is no whole number is refused, nothing switched', async () => {
    const { sim, s, done } = await open({ auxOutputs: 4 });
    expect((await s.request('M64 P9')).ok).toBe(false);
    expect((await s.request('M64 P4')).ok).toBe(false);
    expect((await s.request('M62 P4')).ok).toBe(false);
    expect((await s.request('M64')).ok).toBe(false);
    expect((await s.request('M64 P1.5')).ok).toBe(false);
    expect((await s.request('M64 P3')).ok).toBe(true);
    expect(sim.aux).toEqual([false, false, false, true]);
    await done();
  });

  it('M7 on a build without it is refused; M8 still works', async () => {
    const { sim, s, done } = await open({ m7: false });
    expect((await s.request('M7')).ok).toBe(false);
    expect(sim.mist).toBe(false);
    expect((await s.request('M8')).ok).toBe(true);
    expect(sim.flood).toBe(true);
    await done();
  });

  it('a reset clears aux by default, keeps it when the build does', async () => {
    for (const [o, after] of [[{}, false], [{ resetClearsAux: false }, true]] as const) {
      const { sim, s, done } = await open(o);
      await s.request('M64 P2');
      await s.request('M62 P0');
      await sim.write(RT.reset);
      expect(sim.aux[2]).toBe(after);
      await s.request('G1 X5 F6000');
      await wait(30);
      expect(sim.aux[0]).toBe(false); // the queued switch went with the reset
      await done();
    }
  });

  it('stop sends the lines it is given once the controller has restarted, so a build whose reset keeps aux ends with it off', async () => {
    const { sim, s, done } = await open({ resetClearsAux: false, speed: 1 });
    await s.request('M8');
    await s.request('M64 P1');
    await s.request('M64 P3');
    await s.run('G1 X50 F600\nG1 X0\n');
    await wait(30);
    await s.stop(['M9', 'M65 P1', 'M65 P3']);
    // not before the reset (it would drop them): the reset comes once the hold stands
    await wait(400);
    expect(sim.flood).toBe(false);
    expect(sim.aux).toEqual([false, false, false, false]);
    expect(s.jobState).toBe('stopped');
    // and only after that stop: a later restart sends nothing
    await s.request('M64 P1');
    await sim.write(RT.reset);
    await wait(30);
    expect(sim.aux[1]).toBe(true);
    await done();
  });
});

describe('work offsets (simulated controller)', () => {
  it('G10 L2 sets the offset in machine coordinates, L20 so the current position reads the value; neither moves', async () => {
    const sim = new SimGrbl({ wco: [-100, -50, -20], mpos: [-60, -30, -5], speed: 300 });
    const s = new Streamer(sim, {}, { pollMs: 5 });
    await new Promise((r) => setTimeout(r, 20));
    await s.request('G10 L2 P1 Z-30.5');
    expect(sim.wco).toEqual([-100, -50, -30.5]);
    await s.request('G10 L20 P1 X0 Y0');
    expect(sim.wco).toEqual([-60, -30, -30.5]);
    expect(sim.pos).toEqual([-60, -30, -5]);
    await s.close();
    await sim.close();
  });

  it('a number with two points is not a number: error 1, nothing set', async () => {
    const sim = new SimGrbl({ wco: [-100, -50, -20], speed: 300 });
    const s = new Streamer(sim, {}, { pollMs: 5 });
    await new Promise((r) => setTimeout(r, 20));
    expect((await s.request('G10 L2 P1 Z1.2.3')).error).toBe(1);
    expect(sim.wco).toEqual([-100, -50, -20]);
    expect((await s.request('G10 L2 P1 Z+1.5')).ok).toBe(true);
    expect(sim.wco).toEqual([-100, -50, 1.5]);
    await s.close();
    await sim.close();
  });
});

describe('a fourth axis A', () => {
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it('the three-axis simulator answers a line with an A word with an error, and does not move', async () => {
    const sim = new SimGrbl({ speed: 300 });
    const s = new Streamer(sim, {}, { pollMs: 5 });
    await wait(20);
    expect((await s.request('G0 A90')).ok).toBe(false);
    expect((await s.request('G0 X1 A90')).ok).toBe(false);
    expect((await s.request('G10 L20 P1 A0')).ok).toBe(false);
    expect((await s.request('$J=G91 A10 F1000')).ok).toBe(false);
    await wait(30);
    expect(sim.pos).toEqual([0, 0, 0]);
    await s.close();
    await sim.close();
  });

  it('a four-number status parses, A beside the three; a three-number one exactly as before', () => {
    const r = parseStatus('<Idle|MPos:10.000,5.000,-2.000,90.000|FS:0,0|WCO:2.000,1.000,-1.000,30.000>')!;
    expect(r.status).toMatchObject({ mpos: [10, 5, -2], wpos: [8, 4, -1], mposA: 90, wposA: 60 });
    expect(parseStatus('<Idle|MPos:3.000,1.000,0.000,45.000|FS:0,0>', r.wco)!.status).toMatchObject({ wpos: [1, 0, 1], wposA: 15 });
    expect(parseStatus('<Idle|WPos:1.000,2.000,3.000,-400.000>')!.status).toMatchObject({ wpos: [1, 2, 3], wposA: -400 });
    const three = parseStatus('<Run|MPos:10.000,5.000,-2.000|FS:500,8000|WCO:2.000,1.000,-1.000>')!;
    expect(three.status).toEqual({ state: 'Run', mpos: [10, 5, -2], wpos: [8, 4, -1], feed: 500, spindle: 8000 });
    expect(three.wco).toEqual([2, 1, -1]);
    expect(classify('[PRB:1.000,2.000,3.000:1]').incoming).toEqual({ kind: 'probe', probe: { mpos: [1, 2, 3], ok: true } });
    expect(classify('[PRB:1.000,2.000,3.000,45.000:1]').incoming).toEqual({ kind: 'probe', probe: { mpos: [1, 2, 3], a: 45, ok: true } });
  });

  it('reads the axes from [AXS:4:XYZA] in $I', () => {
    const g = new FakeGrbl(1024);
    const s = new Streamer(g, {}, { pollMs: 0 });
    expect(s.axes).toBeNull();
    g.emit('[AXS:4:XYZA]\r\nok\r\n');
    void s.close();
    expect(s.axes).toBe('XYZA');
  });

  it('the four-axis simulator turns A at its rate, reports it, sets its zero with G10 L20 and does not wrap at 360', async () => {
    const sim = new SimGrbl({ axes: 4, aRate: 36000, speed: 10 });
    const s = new Streamer(sim, {}, { pollMs: 5 });
    await s.send('$I');
    await wait(20);
    expect(s.axes).toBe('XYZA');
    // 360° at 36000°/min is 0.6 s, at ten times real time 60 ms: under way after 30 ms, there after 150
    await s.request('G0 A360');
    await wait(30);
    expect(sim.a).toBeGreaterThan(30);
    expect(sim.a).toBeLessThan(330);
    await wait(120);
    expect(sim.a).toBe(360);
    await wait(20);
    expect(s.last?.mposA).toBe(360);
    // zero here: the work A reads 0, the machine stays at 360, nothing moves
    await s.request('G10 L20 P1 A0');
    expect(sim.wcoA).toBe(360);
    expect(sim.a).toBe(360);
    await s.request('G0 A400');
    await wait(150);
    expect(sim.a).toBe(760);
    expect(s.last?.wposA).toBe(400);
    expect(s.last?.mposA).toBe(760);
    expect(s.last?.wpos).toEqual([0, 0, 0]);
    await s.request('G10 L2 P1 A10');
    expect(sim.wcoA).toBe(10);
    await s.close();
    await sim.close();
  });

  it.each([
    { part: 'cross-drilled-pin', last: 0 },
    { part: 'collar-set-screws', last: 240 },
    { part: 'pin-two-angles', last: 90 },
  ])("streams cam's $part (round stock in the rotary) to the end on the four-axis simulator", async ({ part, last }) => {
    const text = readFileSync(new URL(`../../cam/test/parts/mill/${part}.nc`, import.meta.url), 'utf8');
    const sim = new SimGrbl({ axes: 4, aRate: 36000, speed: 400, wco: [-200, -120, -80], mpos: [-160, -95, -30] });
    const states: JobState[] = [];
    const errors: string[] = [];
    const s = new Streamer(sim, { job: (st) => states.push(st), log: (dir, t) => { if (dir === 'in' && t.startsWith('error')) errors.push(t); } }, { pollMs: 4 });
    await wait(20);
    await s.run(text, { skipLeadingPause: true });
    for (let i = 0; i < 4000 && !['done', 'failed', 'stopped'].includes(s.jobState); i++) {
      if (s.jobState === 'waiting') await s.resume();
      await wait(5);
    }
    expect(s.jobState).toBe('done');
    expect(errors).toEqual([]);
    expect(sim.a - sim.wcoA).toBe(last);
    await s.close();
    await sim.close();
  });
});
