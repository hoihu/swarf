/**
 * The Run gate's part only the connected controller can answer (docs/4th-axis-plan.md, section
 * 5, "At connect"): a program that turns A runs only where $I said the axis and $$ marks it
 * rotary. On a three-axis simulator the golden collar is refused with the reason; on a four-axis
 * one it runs to the end and A reads the last angle.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES, analyze, openJobFile, runnable } from '@swarf/cam';
import { SimGrbl, Streamer, type JobState } from '@swarf/grbl';
import { rotaryGate } from '../src/lib/rotarygate.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const collar = openJobFile(readFileSync(new URL('../../../packages/cam/test/parts/mill/collar-set-screws.json', import.meta.url), 'utf8'));

/** A simulated controller with a streamer, after connecting: $I and $$ asked for, as the Machine tab does. */
async function connect(axes: 3 | 4) {
  const sim = new SimGrbl({ axes, aRate: 36000, speed: 400, wco: [-200, -120, -80], mpos: [-160, -95, -30] });
  const states: JobState[] = [];
  const s = new Streamer(sim, { job: (st) => states.push(st) }, { pollMs: 4 });
  await wait(20);
  await s.request('$I');
  await s.request('$$');
  return { sim, s, states, close: async () => { await s.close(); await sim.close(); } };
}

describe('the Run gate and the controller\'s axes', () => {
  const a = analyze(collar);

  it('a three-axis controller: the rotary program is refused, saying why (ROTARY_NO_AXIS)', async () => {
    const c = await connect(3);
    expect(c.s.axes).toBe('XYZ');
    const p = rotaryGate(collar, a.program, { axes: c.s.axes, settings: c.s.settings });
    expect(p?.code).toBe('ROTARY_NO_AXIS');
    expect(p?.message).toMatch(/XYZ.*no A/);
    await c.close();
  });

  it('a four-axis controller with A rotary: the collar runs to the end and A reads 240°', async () => {
    const c = await connect(4);
    expect(c.s.settings.get(376)).toBe(8);
    expect(rotaryGate(collar, a.program, { axes: c.s.axes, settings: c.s.settings })).toBeNull();
    const r = runnable(collar, a);
    if (!r.ok) throw new Error('the golden collar must pass');
    await c.s.run(r.text, { skipLeadingPause: true });
    for (let i = 0; i < 4000 && !['done', 'failed', 'stopped'].includes(c.s.jobState); i++) {
      if (c.s.jobState === 'waiting') await c.s.resume();
      await wait(5);
    }
    expect(c.s.jobState).toBe('done');
    expect(c.sim.a - c.sim.wcoA).toBe(240);
    await c.close();
  });

  it('refuses what is not known or contradicts the job: no $I, another letter, $376 unread or without A, $133 too short, ncSender', () => {
    const settings = new Map([[376, 8], [133, 0]]);
    const gate = (c: Parameters<typeof rotaryGate>[2]) => rotaryGate(collar, a.program, c)?.code ?? null;
    expect(gate({ axes: 'XYZA', settings })).toBeNull();
    expect(gate({ axes: null, settings })).toBe('ROTARY_NO_AXIS');
    expect(gate({ axes: 'XYZB', settings })).toBe('ROTARY_NO_AXIS');
    expect(gate({ axes: 'XYZA', settings: new Map() })).toBe('ROTARY_SETTING');
    expect(gate({ axes: 'XYZA', settings: new Map([[376, 0]]) })).toBe('ROTARY_SETTING');
    expect(gate({ axes: 'XYZA', settings: new Map([[376, 8], [133, 180]]) })).toBe('ROTARY_SETTING');
    expect(gate({ axes: 'XYZA', settings: new Map([[376, 8], [133, 360]]) })).toBeNull();
    expect(rotaryGate(collar, a.program, { axes: 'XYZA', settings, ncsender: true })?.message).toMatch(/ncSender/);
  });

  it('a program without A runs on any controller, as before', () => {
    const mill = EXAMPLES.mill();
    expect(rotaryGate(mill, analyze(mill).program, { axes: null, settings: new Map(), ncsender: true })).toBeNull();
  });
});
