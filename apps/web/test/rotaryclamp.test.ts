/**
 * A clamp on the rotary (docs/4th-axis-plan.md, A14) on the simulated controller: the golden
 * collar with its rotary held by a clamp on aux output 2 runs to the end, A never turns while the
 * clamp is on, it is on for every cut, and every output is off at the end, also on a build whose
 * reset leaves aux on.
 */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { analyze, openJobFile, runnable } from '@swarf/cam';
import { SimGrbl, Streamer } from '@swarf/grbl';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

it('the collar with a rotary clamp: A turns only with the clamp released, cuts only with it on, all off at the end', async () => {
  const job = openJobFile(readFileSync(new URL('../../../packages/cam/test/parts/mill/collar-set-screws.json', import.meta.url), 'utf8'));
  job.machine.rotary = { ...job.machine.rotary!, holding: 'clamp' };
  job.machine.functions.push({ id: 'rotary_clamp', name: 'Rotary clamp', output: { kind: 'aux', p: 2, sync: false }, wait: 0.2 });
  const r = runnable(job, analyze(job));
  if (!r.ok) throw new Error(r.errors.map((e) => e.message).join('; '));
  const sim = new SimGrbl({ axes: 4, aRate: 36000, speed: 400, wco: [-200, -120, -80], mpos: [-160, -95, -30], resetClearsAux: false });
  let lastA = sim.a;
  let turnedClamped = 0;
  let turns = 0;
  let cutsFree = 0;
  sim.onStep = (p, m) => {
    if (sim.a !== lastA) {
      turns++;
      if (sim.aux[2]) turnedClamped++;
    }
    lastA = sim.a;
    if (!m.rapid && !m.jog && p.some((v, i) => v !== sim.pos[i]) && !sim.aux[2]) cutsFree++;
  };
  const s = new Streamer(sim, {}, { pollMs: 4 });
  await wait(20);
  await s.run(r.text, { skipLeadingPause: true });
  for (let i = 0; i < 6000 && !['done', 'failed', 'stopped'].includes(s.jobState); i++) {
    if (s.jobState === 'waiting') {
      // the tool change: the clamp is released with everything else
      expect(sim.aux.some(Boolean)).toBe(false);
      await s.resume();
    }
    await wait(5);
  }
  expect(s.jobState).toBe('done');
  expect(turns).toBeGreaterThan(0);
  expect(turnedClamped).toBe(0);
  expect(cutsFree).toBe(0);
  expect(sim.a - sim.wcoA).toBe(240);
  expect(sim.aux.some(Boolean) || sim.flood || sim.mist).toBe(false);
  await s.close();
  await sim.close();
}, 30000);
