/**
 * Whole programs on the simulated mill with real setups on its table: the streamer, the simulated
 * controller and the simulated world together. What the checks let through must run without the
 * tool touching what holds the block; what they flag does run into it (the simulator goes on where
 * a machine would not). And every mill part of the corpus (packages/cam/test/parts/mill/*.json)
 * on the bare controller, rotary parts on one with an A axis, whole and started again at each
 * operation: a new part in the corpus is covered without touching this file.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { EXAMPLES, Job, analyze, emit, errorsOf, firstRunStops, hasErrors, openJobFile, resumeFrom, runReport, runnable } from '@swarf/cam';
import { RT, SimGrbl, Streamer, type JobState, type SimOptions } from '@swarf/grbl';
import { simWorld } from '../src/lib/simworld.ts';
import type { SetupName } from '../src/lib/sim/setups.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Run the job's program at 400× on a simulated mill holding the block in `setup`; resume at every tool change. */
async function run(job: Job, setup: SetupName, o: SimOptions = {}, look: { change?: (sim: SimGrbl) => void; cut?: (sim: SimGrbl) => void } = {}): Promise<{ states: JobState[]; crashes: typeof simWorld.crashes; changes: number; sim: SimGrbl }> {
  const a = analyze(job);
  const sim = new SimGrbl({ wco: [-200, -120, -80], mpos: [-160, -95, -30], speed: 400, rapid: 3000, ...o });
  simWorld.origin = [...sim.wco] as [number, number, number];
  simWorld.setup = setup;
  simWorld.plate = null;
  simWorld.crashes = [];
  sim.onStep = (p, m) => {
    // (a feed that moves: the spindle's and the dwell's places in the queue move nothing)
    if (!m.rapid && !m.jog && p.some((v, i) => v !== sim.pos[i])) look.cut?.(sim);
    simWorld.watch(job, p, m.jog ? 'jog' : m.rapid ? 'rapid' : 'feed');
  };
  const states: JobState[] = [];
  const s = new Streamer(sim, { job: (st) => states.push(st) }, { pollMs: 4 });
  await wait(20);
  const tools = [...new Set(a.program.segments.map((g, i, all) => (i === 0 || all[i - 1]!.tool !== g.tool ? i : -1)).filter((i) => i >= 0))].map((i) => a.program.segments[i]!.tool);
  const dia = (id: number) => job.tools.find((t) => t.id === id)!.diameter!;
  let changes = 0;
  simWorld.toolDiameter = dia(tools[0]!);
  await s.run(emit(job, a.program).text, { skipLeadingPause: true });
  for (let i = 0; i < 6000 && !['done', 'failed', 'stopped'].includes(s.jobState); i++) {
    if (s.jobState === 'waiting') {
      // the tool change: the machine stands at the travel height, spindle off, and takes commands
      expect(sim.spindle).toBe(0);
      expect(sim.state).toBe('Idle');
      expect(sim.pos[2] - sim.wco[2]).toBeCloseTo(a.program.home.z, 6);
      look.change?.(sim);
      changes++;
      simWorld.toolDiameter = dia(tools[changes]!);
      expect((await s.request('G10 L20 P1 Z' + a.program.home.z)).ok).toBe(true);
      await s.resume();
    }
    await wait(5);
  }
  await s.close();
  await sim.close();
  return { states, crashes: [...simWorld.crashes], changes, sim };
}

describe('programs on the simulated mill', () => {
  afterEach(() => {
    simWorld.setup = 'side';
    simWorld.crashes = [];
    simWorld.origin = null;
  });

  it('low edge clamps: the example runs through, tool changes and all, touching nothing; spindle off at the end', async () => {
    const job = EXAMPLES.mill();
    expect(hasErrors(analyze(job).diagnostics)).toBe(false);
    const r = await run(job, 'toe');
    expect(r.states.at(-1)).toBe('done');
    expect(r.changes).toBe(new Set(analyze(job).program.segments.map((s) => s.tool)).size - 1);
    expect(r.crashes).toEqual([]);
    expect(r.sim.spindle).toBe(0);
    // back at the travel position
    expect(r.sim.pos.map((v, i) => v - r.sim.wco[i]!)).toEqual([0, 0, analyze(job).program.home.z]);
  }, 30000);

  it('with flood, mist and aux outputs: each tool change and the end leave every output off, also where a reset keeps aux on', async () => {
    const job = EXAMPLES.mill();
    job.machine.functions.find((f) => f.id === 'air')!.output = { kind: 'aux', p: 1, sync: true };
    job.machine.functions.push({ id: 'through_spindle', name: 'Through-spindle', output: { kind: 'aux', p: 3, sync: false }, wait: 0.1 });
    job.tools.find((t) => t.id === 2)!.functions = ['flood', 'air'];
    job.tools.find((t) => t.id === 1)!.functions = ['mist', 'through_spindle'];
    job.operations[2]!.functions = ['flood'];
    expect(hasErrors(analyze(job).diagnostics)).toBe(false);
    // what was on while cutting, by tool (T2, T1, T3 in that order)
    const seen = new Set<string>();
    let k = 0;
    const on = (sim: SimGrbl) => [sim.flood && 'flood', sim.mist && 'mist', ...sim.aux.map((a, p) => a && `aux ${p}`)].filter(Boolean).join(' ');
    const off = (sim: SimGrbl) => expect(on(sim)).toBe('');
    const r = await run(job, 'toe', { resetClearsAux: false }, { change: (sim) => (off(sim), k++), cut: (sim) => seen.add(`${k}: ${on(sim)}`) });
    expect(r.states.at(-1)).toBe('done');
    expect(r.changes).toBe(2);
    off(r.sim);
    expect([...seen]).toEqual(['0: flood aux 1', '1: mist aux 3', '2: flood']);
  }, 30000);

  it('in the vise without parallels: the through holes drill into the vise bed, as the check warns', async () => {
    const job = EXAMPLES.mill();
    expect(analyze(job).diagnostics.filter((d) => d.code === 'BELOW_STOCK').map((d) => d.opId)).toEqual(['op3']);
    const r = await run(job, 'vise');
    expect(r.crashes.map((c) => c.what)).toEqual(['vise bed']);
    // without the holes: clean
    const shallow = Job.parse({ ...job, operations: job.operations.filter((o) => o.type !== 'mill_drill') });
    expect(analyze(shallow).diagnostics.filter((d) => d.code === 'BELOW_STOCK')).toEqual([]);
    expect((await run(shallow, 'vise')).crashes).toEqual([]);
  }, 30000);

  it('straps over the top: unknown to the job, facing runs into them; known, the check refuses the job', async () => {
    const job = EXAMPLES.mill();
    const r = await run(job, 'straps');
    expect(r.crashes.map((c) => c.what).some((w) => w.endsWith('strap'))).toBe(true);
    const known = Job.parse({
      ...job,
      obstacles: simWorld.obstacles(job).map((s) => {
        const hx = s.kind === 'cyl' ? s.r : s.w / 2;
        const hy = s.kind === 'cyl' ? s.r : s.d / 2;
        return { name: s.name, x0: s.cx - hx, y0: s.cy - hy, x1: s.cx + hx, y1: s.cy + hy, top: s.z1 };
      }),
    });
    const a = analyze(known);
    expect(errorsOf(a.diagnostics).some((d) => d.code === 'OBSTACLE')).toBe(true);
    // and the travel height clears the bolts
    expect(a.program.home.z).toBeGreaterThan(36);
  }, 30000);
  it('stopped in the middle of the pocket, started again at the pocket: it comes back from above, finishes, and touches nothing', async () => {
    const job = EXAMPLES.mill();
    const a = analyze(job);
    const sim = new SimGrbl({ wco: [-200, -120, -80], mpos: [-160, -95, -30], speed: 300, rapid: 3000 });
    simWorld.origin = [...sim.wco] as [number, number, number];
    simWorld.setup = 'toe';
    simWorld.crashes = [];
    const dia = (id: number) => job.tools.find((t) => t.id === id)!.diameter!;
    sim.onStep = (p, m) => simWorld.watch(job, p, m.jog ? 'jog' : m.rapid ? 'rapid' : 'feed');
    const states: JobState[] = [];
    let line = -1;
    const s = new Streamer(sim, { job: (st) => states.push(st), progress: (_a, _t, src) => (line = src) }, { pollMs: 4 });
    await wait(20);
    const whole = emit(job, a.program);
    const seg = a.program.segments.findIndex((x) => x.opId === 'op2');
    let first = 0;
    for (let i = 0; i < seg; i++) first += a.program.segments[i]!.moves.length;
    const pocketLine = whole.lineOfMove[first + 12]!;
    simWorld.toolDiameter = dia(a.program.segments[0]!.tool);
    await s.run(whole.text, { skipLeadingPause: true });
    for (let i = 0; i < 4000 && line < pocketLine; i++) {
      if (s.jobState === 'waiting') {
        simWorld.toolDiameter = dia(a.program.segments[seg]!.tool);
        await s.resume();
      }
      await wait(5);
    }
    // (the lines acknowledged run ahead of the machine: wait until the cutter is down in the pocket)
    for (let i = 0; i < 2000 && sim.pos[2] - sim.wco[2] >= 0.5; i++) await wait(2);
    // well into the pocket, cutter down in it, spindle on: stop
    expect(sim.pos[2] - sim.wco[2]).toBeLessThan(0.5);
    expect(sim.spindle).toBeGreaterThan(0);
    await s.stop();
    await wait(80);
    expect(s.jobState).toBe('stopped');
    expect(sim.spindle).toBe(0);
    expect(sim.state).toBe('Idle');
    const stoodAt = [...sim.pos];
    // again from the pocket on
    const r = resumeFrom(job, a.program, seg);
    expect(hasErrors(r.diagnostics)).toBe(false);
    const part = emit(job, r.program, { fromSegment: seg });
    let lowestBeforeHome = Infinity;
    let reachedHome = false;
    const watch = sim.onStep;
    sim.onStep = (p, m) => {
      watch!(p, m);
      const w = p.map((v, k) => v - sim.wco[k]!);
      if (!reachedHome) {
        // until it is above home: straight up from where it stood, then across at the travel height
        if (Math.abs(w[0]!) < 1e-6 && Math.abs(w[1]!) < 1e-6) reachedHome = true;
        else if (Math.hypot(p[0]! - stoodAt[0]!, p[1]! - stoodAt[1]!) > 1e-6) lowestBeforeHome = Math.min(lowestBeforeHome, w[2]!);
      }
    };
    await s.run(part.text, { skipLeadingPause: true });
    for (let i = 0; i < 6000 && !['done', 'failed', 'stopped'].includes(s.jobState); i++) {
      if (s.jobState === 'waiting') {
        simWorld.toolDiameter = dia(a.program.segments.at(-1)!.tool);
        await s.resume();
      }
      await wait(5);
    }
    await s.close();
    await sim.close();
    expect(s.jobState).toBe('done');
    expect(reachedHome).toBe(true);
    expect(lowestBeforeHome).toBeCloseTo(a.program.home.z, 6);
    expect(simWorld.crashes).toEqual([]);
    expect(sim.spindle).toBe(0);
  }, 40000);
});

const dir = new URL('../../../packages/cam/test/parts/mill/', import.meta.url);
const NAMES = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -5)).sort();

/** Where the program leaves the machine, work coordinates: the last X, Y, Z (and A) it writes (all G90, G54). */
function endOf(text: string): Record<string, number> {
  const at: Record<string, number> = {};
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\(.*?\)|;.*$/g, '').toUpperCase();
    for (const m of line.matchAll(/([XYZA])\s*([-+]?(?:\d+\.?\d*|\.\d+))/g)) at[m[1]!] = Number(m[2]);
  }
  return at;
}

interface End {
  state: string;
  messages: string[];
  changes: number;
  pos: Record<string, number>;
  spindle: number;
  outputs: string[];
}

/** Stream `text` on a fresh simulated mill (A where the job has a rotary, standing at `a0` degrees); answer every pause. */
async function stream(job: Job, text: string, a0 = 0): Promise<End> {
  const rotary = !!job.machine.rotary;
  const sim = new SimGrbl({ wco: [-200, -120, -80], mpos: [-160, -95, -30], speed: 2000, rapid: 3000, ...(rotary ? { axes: 4 } : {}) });
  sim.a = a0;
  const messages: string[] = [];
  const states: string[] = [];
  const s = new Streamer(sim, { job: (st, msg) => (states.push(st), msg && messages.push(msg)), log: (d, t) => d === 'in' && /error:|ALARM/.test(t) && messages.push(t.trim()) }, { pollMs: 4 });
  await wait(20);
  let changes = 0;
  await s.run(text, { skipLeadingPause: true });
  for (let i = 0; i < 20000 && !['done', 'failed', 'stopped'].includes(s.jobState); i++) {
    if (s.jobState === 'waiting') {
      // the tool change: spindle off, the machine still; the operator answers and it goes on
      expect(sim.spindle).toBe(0);
      expect(sim.state).toBe('Idle');
      changes++;
      await s.resume();
    }
    await wait(2);
  }
  // (done once the last line is acknowledged: let the machine finish its moves)
  for (let i = 0; i < 2000 && sim.state !== 'Idle'; i++) await wait(2);
  await s.close();
  await sim.close();
  const w = sim.pos.map((v, i) => v - sim.wco[i]!);
  const pos: Record<string, number> = { X: w[0]!, Y: w[1]!, Z: w[2]! };
  if (rotary) pos.A = sim.a - sim.wcoA;
  const outputs = [sim.flood && 'flood', sim.mist && 'mist', ...sim.aux.map((a, p) => a && `aux ${p}`)].filter((o): o is string => !!o);
  return { state: s.jobState, messages, changes, pos, spindle: sim.spindle, outputs };
}

/** `end` stands where the program `text` ends, everything off, no error or alarm on the way. */
function endsWell(end: End, text: string): void {
  expect(end.messages).toEqual([]);
  expect(end.state).toBe('done');
  const want = endOf(text);
  expect(Object.keys(end.pos).sort()).toEqual(Object.keys(want).sort());
  for (const k of Object.keys(want)) expect(end.pos[k], k).toBeCloseTo(want[k]!, 3);
  expect(end.spindle).toBe(0);
  expect(end.outputs).toEqual([]);
}

/** Parts known to fail on the simulated controller, with what goes wrong: their tests are it.fails until fixed. (None now.) */
const KNOWN: Record<string, string> = {};

describe.each(NAMES)('corpus part %s on the simulated controller', (name) => {
  const job = openJobFile(readFileSync(new URL(`${name}.json`, dir), 'utf8'));
  const a = analyze(job);
  const whole = emit(job, a.program).text;
  const pauses = whole.split('\n').filter((l) => /^M0*[01]$/.test(l.trim())).length;
  const test = KNOWN[name] ? it.fails : it;

  test('runs through: every tool change answered, no error or alarm, ends where the program ends with everything off', async () => {
    expect(hasErrors(a.diagnostics)).toBe(false);
    const end = await stream(job, whole);
    endsWell(end, whole);
    // every pause but the leading one (passed over) is a tool change, answered
    expect(end.changes).toBe(pauses - 1);
  }, 30000);

  // the operation boundaries; started again there from a machine standing anywhere (A turned too)
  const bounds = a.program.segments.map((_, i) => i).filter((i) => i > 0);
  if (bounds.length) {
    test.each(bounds)('started again at operation %i: ends as the whole run does', async (seg) => {
      const r = resumeFrom(job, a.program, seg);
      expect(hasErrors(r.diagnostics)).toBe(false);
      const part = emit(job, r.program, { fromSegment: seg }).text;
      const end = await stream(job, part, 37);
      endsWell(end, whole);
    }, 30000);
  }
});

describe('the run diary on the simulated controller', () => {
  it('a rotary part: one row per operation in order, each with time, the override set in the last one seen there and 100 % elsewhere', async () => {
    const job = openJobFile(readFileSync(new URL('pin-two-angles.json', dir), 'utf8'));
    const a = analyze(job);
    const r = runnable(job, a);
    if (!r.ok) throw new Error('refused');
    // where the last operation cuts (its first-run stop line): the feed override is changed after it
    const last = firstRunStops(job, a.program, r).at(-1)!.line;
    const sim = new SimGrbl({ wco: [-200, -120, -80], mpos: [-160, -95, -30], speed: 200, rapid: 3000, axes: 4 });
    let acked = -1;
    const s = new Streamer(sim, { progress: (_a, _t, src) => (acked = src) }, { pollMs: 4 });
    await wait(20);
    await s.run(r.text, { skipLeadingPause: true });
    let step = 0;
    for (let i = 0; i < 20000 && !['done', 'failed', 'stopped'].includes(s.jobState); i++) {
      if (s.jobState === 'waiting') await s.resume();
      if (step === 0 && acked > last) {
        step = 1;
        for (const b of [RT.feedPlus10, RT.feedPlus10]) await s.override(b);
      }
      // once the controller has reported 120 %: down to 80 %
      if (step === 1 && s.last?.ov?.[0] === 120) {
        step = 2;
        for (let k = 0; k < 4; k++) await s.override(RT.feedMinus10);
      }
      await wait(2);
    }
    await s.close();
    await sim.close();
    expect(s.jobState).toBe('done');
    expect(step).toBe(2);
    const d = runReport(job, a.program, r, s.diary);
    expect(d.ended).toBe('done');
    expect(d.rows.map((x) => x.opId)).toEqual(job.operations.map((o) => o.id));
    for (const x of d.rows) expect(x.actual).toBeGreaterThan(0);
    expect(d.rows.slice(0, -1).map((x) => x.ov)).toEqual(d.rows.slice(0, -1).map(() => [100, 100]));
    const ov = d.rows.at(-1)!.ov!;
    expect(ov[0]).toBeLessThanOrEqual(80);
    expect(ov[1]).toBeGreaterThanOrEqual(120);
    expect(d.rows.some((x) => x.stopped)).toBe(false);
  }, 30000);
});
