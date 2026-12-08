/**
 * A first run on the simulated controller: the checked program, unchanged, stopped before the first
 * cut of every operation with the machine at rest, rapids at 25 % throughout and 100 % after.
 */
import { describe, expect, it } from 'vitest';
import { EXAMPLES, analyze, firstRunStops, runnable, type Runnable } from '@swarf/cam';
import { RT, SimGrbl, Streamer, prepare } from '@swarf/grbl';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DONE = ['done', 'failed', 'stopped'];

function setup() {
  const job = EXAMPLES.mill();
  const a = analyze(job);
  const r = runnable(job, a);
  if (!r.ok) throw new Error('refused');
  return { job, a, r: r as Runnable, stops: firstRunStops(job, a.program, r) };
}

/** A simulated mill and a streamer on it; every program line written is kept. */
async function connect() {
  const sim = new SimGrbl({ wco: [-200, -120, -80], mpos: [-160, -95, -30], speed: 2000, rapid: 3000 });
  const sent: string[] = [];
  const write = sim.write.bind(sim);
  sim.write = (d: string) => {
    if (d.endsWith('\n')) sent.push(d);
    return write(d);
  };
  const messages: string[] = [];
  const s = new Streamer(sim, { job: (_st, m) => m && messages.push(m) }, { pollMs: 4 });
  await wait(20);
  return { sim, s, sent, messages };
}

describe('first run on the simulated controller', () => {
  it('stops at every operation with the machine idle, sends nothing until go(), the same bytes as without, rapids 25 % then 100 %', async () => {
    const { r, stops } = setup();
    expect(stops.length).toBeGreaterThan(1);
    const { sim, s, sent, messages } = await connect();
    await s.run(r.text, { skipLeadingPause: true, firstRun: stops });
    expect(sim.rapidOverride).toBe(25);
    const seen: number[] = [];
    for (let i = 0; i < 20000 && !DONE.includes(s.jobState); i++) {
      if (s.jobState === 'waiting') await s.resume();
      if (s.jobState === 'paused' && s.atStop) {
        const at = s.atStop;
        seen.push(at.line);
        expect(sim.state).toBe('Idle');
        expect(sim.rapidOverride).toBe(25);
        expect(messages.at(-1)).toBe(at.text);
        // the tool stands where the stop says (work = machine − offset)
        const stop = stops.find((x) => x.line === at.line)!;
        sim.pos.forEach((m, k) => expect(m - sim.wco[k]!).toBeCloseTo([stop.at.x, stop.at.y, stop.at.z][k]!, 3));
        // everything up to the stop line went, nothing after it
        const n = sent.length;
        expect(sent.at(-1)).toBe(`${prepare(r.text).filter((l) => l.source <= at.line).at(-1)!.text}\n`);
        await wait(40);
        expect(sent.length).toBe(n);
        expect(s.jobState).toBe('paused');
        await s.go();
      }
      await wait(2);
    }
    expect(s.jobState).toBe('done');
    expect(seen).toEqual(stops.map((x) => x.line));
    // the bytes sent are the checked program's lines, as a run without stops sends them
    const plain = await connect();
    await plain.s.run(r.text, { skipLeadingPause: true });
    for (let i = 0; i < 20000 && !DONE.includes(plain.s.jobState); i++) {
      if (plain.s.jobState === 'waiting') await plain.s.resume();
      await wait(2);
    }
    expect(plain.s.jobState).toBe('done');
    expect(sent.join('')).toBe(plain.sent.join(''));
    expect(sent.join('')).toBe(prepare(r.text).filter((l) => l.text !== 'M0').map((l) => `${l.text}\n`).join(''));
    expect(sim.rapidOverride).toBe(100);
    for (const x of [s, plain.s]) await x.close();
    await sim.close();
    await plain.sim.close();
  }, 30000);

  it('stopped at a stop: rapids back to 100 %', async () => {
    const { r, stops } = setup();
    const { sim, s } = await connect();
    const wrote: string[] = [];
    const write = sim.write;
    sim.write = (d: string) => (wrote.push(d), write(d));
    await s.run(r.text, { skipLeadingPause: true, firstRun: stops });
    for (let i = 0; i < 5000 && !s.atStop; i++) await wait(2);
    expect(s.atStop?.line).toBe(stops[0]!.line);
    await s.stop();
    expect(s.jobState).toBe('stopped');
    expect(wrote).toContain(RT.rapid100);
    await wait(20);
    expect(sim.rapidOverride).toBe(100);
    await s.close();
    await sim.close();
  });

  it('first run off: no stops and the rapid override left alone', async () => {
    const { r } = setup();
    const { sim, s } = await connect();
    await s.run(r.text, { skipLeadingPause: true });
    expect(sim.rapidOverride).toBe(100);
    expect(s.atStop).toBeNull();
    await s.stop();
    await s.close();
    await sim.close();
  });
});
