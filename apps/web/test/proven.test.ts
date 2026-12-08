/**
 * Proven on this setup: only a first run that went through every stop and ended cleanly marks the
 * program; a stopped, failed, plain or partial run does not, and an edited program is unproven.
 */
import { describe, expect, it } from 'vitest';
import { EXAMPLES, analyze, firstRunStops, provenKey, runnable, type Job, type Runnable } from '@swarf/cam';
import { SimGrbl, Streamer } from '@swarf/grbl';
import { FirstRunWatch, addProven, provenOf } from '../src/lib/proven.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DONE = ['done', 'failed', 'stopped'];

function setup(job: Job = EXAMPLES.mill()) {
  const a = analyze(job);
  const r = runnable(job, a);
  if (!r.ok) throw new Error('refused');
  return { r: r as Runnable, stops: firstRunStops(job, a.program, r), key: provenKey(job, a.program, r.text) };
}

/**
 * A run on the simulated mill, watched as the app watches it. `act` is asked at each pause: 'go' on,
 * 'stop', or 'error' (the controller answers the next line with an error).
 */
async function runWatched(o: { firstRun: boolean; lineMap?: number[]; act?: (stop: number) => 'go' | 'stop' | 'error' }) {
  const { r, stops, key } = setup();
  const sim = new SimGrbl({ wco: [-200, -120, -80], mpos: [-160, -95, -30], speed: 2000, rapid: 3000 });
  const w = new FirstRunWatch();
  let marked: string | null = null;
  const s = new Streamer(sim, {
    job: (st) => {
      const k = w.job(st, s.atStop?.line ?? null);
      if (k) marked = k;
    },
    log: (dir, text) => w.log(dir, text),
    link: (lost) => lost && w.spoil(),
  }, { pollMs: 4 });
  await wait(20);
  w.begin(key, { firstRun: o.firstRun ? stops : null, streamer: true, lineMap: o.lineMap ?? null });
  await s.run(r.text, { skipLeadingPause: true, ...(o.firstRun && { firstRun: stops }) });
  let n = 0;
  for (let i = 0; i < 20000 && !DONE.includes(s.jobState); i++) {
    if (s.jobState === 'waiting') await s.resume();
    if (s.jobState === 'paused' && s.atStop) {
      const act = o.act?.(n++) ?? 'go';
      if (act === 'stop') await s.stop();
      else {
        if (act === 'error') {
          // the next program line reaches the controller garbled: it answers error:1
          const write = sim.write.bind(sim);
          sim.write = (d: string) => (d.endsWith('\n') ? ((sim.write = write), write('%%\n')) : write(d));
        }
        await s.go();
      }
    }
    await wait(2);
  }
  await s.close();
  await sim.close();
  return { key, marked, state: s.jobState };
}

describe('proven on this setup', () => {
  it('a full first run through every stop marks the key', async () => {
    const { key, marked, state } = await runWatched({ firstRun: true });
    expect(state).toBe('done');
    expect(marked).toBe(key);
  }, 30000);

  it('stopped at a stop, a plain run, a failed run, a run started in the middle: not marked', async () => {
    const stopped = await runWatched({ firstRun: true, act: (n) => (n === 1 ? 'stop' : 'go') });
    expect(stopped.state).toBe('stopped');
    expect(stopped.marked).toBeNull();
    const plain = await runWatched({ firstRun: false });
    expect(plain.state).toBe('done');
    expect(plain.marked).toBeNull();
    const failed = await runWatched({ firstRun: true, act: (n) => (n === 1 ? 'error' : 'go') });
    expect(failed.state).toBe('failed');
    expect(failed.marked).toBeNull();
    const middle = await runWatched({ firstRun: true, lineMap: [0] });
    expect(middle.state).toBe('done');
    expect(middle.marked).toBeNull();
  }, 60000);

  it('a failed run, an error or alarm, a hold, a lost link, a stop not reached, ncSender: not marked', () => {
    const lines = [10, 20];
    const clean = (spoil: (w: FirstRunWatch) => void) => {
      const w = new FirstRunWatch();
      w.begin('k', { firstRun: lines.map((line) => ({ line })), streamer: true, lineMap: null });
      w.job('running', null);
      w.job('paused', 10);
      w.job('running', null);
      w.job('paused', 20);
      w.job('running', null);
      spoil(w);
      return w.job('done', null);
    };
    expect(clean(() => {})).toBe('k');
    expect(clean((w) => w.job('failed', null))).toBeNull();
    expect(clean((w) => w.log('in', 'error:20'))).toBeNull();
    expect(clean((w) => w.log('in', 'ALARM:1'))).toBeNull();
    expect(clean((w) => w.job('paused', null))).toBeNull();
    expect(clean((w) => w.spoil())).toBeNull();
    // a stop never reached; through ncSender
    const w = new FirstRunWatch();
    w.begin('k', { firstRun: lines.map((line) => ({ line })), streamer: true, lineMap: null });
    w.job('paused', 10);
    expect(w.job('done', null)).toBeNull();
    w.begin('k', { firstRun: [], streamer: false, lineMap: null });
    expect(w.job('done', null)).toBeNull();
  });

  it('kept with its date, at most 200; an edited program is unproven again', () => {
    const { key } = setup();
    let list = addProven([], key, '2026-12-01T10:00:00Z');
    list = addProven(list, key, '2026-12-05T10:00:00Z');
    expect(list).toHaveLength(1);
    expect(provenOf(list, key)?.at).toBe('2026-12-01T10:00:00Z');
    for (let i = 0; i < 250; i++) list = addProven(list, `x${i}`, '2026-12-02T00:00:00Z');
    expect(list).toHaveLength(200);
    expect(provenOf(list, 'x249')).toBeTruthy();
    const job = EXAMPLES.mill();
    // the pocket half a millimetre deeper, checked again
    const op = job.operations.find((o) => o.type === 'mill_pocket_rect')! as { zBottom: number };
    op.zBottom -= 0.5;
    const edited = setup(job);
    expect(edited.key).not.toBe(key);
    expect(provenOf(addProven([], key, '2026-12-01T10:00:00Z'), edited.key)).toBeUndefined();
  });
});
