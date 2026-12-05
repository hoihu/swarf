/**
 * What the Machine tab switches by hand (docs/design/output-mapping.md, "Stop and reset", PR 5):
 * the outputs off after Stop, and the line laser through its own output, never M8 by default.
 */
import { describe, expect, it } from 'vitest';
import { EXAMPLES, millWithRotary } from '@swarf/cam';
import { SimGrbl, Streamer } from '@swarf/grbl';
import { laserAsk, stopLines, switchLaser } from '../src/lib/switches.ts';

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A simulated controller, and every line sent to it. */
async function open(o: ConstructorParameters<typeof SimGrbl>[0] = {}) {
  const sim = new SimGrbl({ speed: 300, ...o });
  const sent: string[] = [];
  const s = new Streamer(sim, { log: (dir, t) => dir === 'out' && sent.push(t) }, { pollMs: 5 });
  await wait(20);
  return { sim, s, sent, done: async () => (await s.close(), await sim.close()) };
}

describe('Stop', () => {
  it('sends M9 and M65 for each aux output the machine maps, nothing for unwired functions', () => {
    const m = EXAMPLES.mill().machine;
    expect(stopLines(m)).toEqual(['M9']);
    m.functions.find((f) => f.id === 'air')!.output = { kind: 'aux', p: 3, sync: false };
    m.functions.find((f) => f.id === 'laser')!.output = { kind: 'aux', p: 1, sync: true };
    m.functions.push({ id: 'dust', name: 'Dust shoe', output: { kind: 'aux', p: 3, sync: false }, wait: 0 });
    expect(stopLines(m)).toEqual(['M9', 'M65 P1', 'M65 P3']);
    // an output beyond the controller's known count cannot be on: not sent (it would be refused)
    m.controller.auxOutputs = 2;
    expect(stopLines(m)).toEqual(['M9', 'M65 P1']);
  });

  it('releases the rotary clamp, as the end of a program does', () => {
    const m = millWithRotary(100, 60);
    m.functions.push({ id: 'rotary_clamp', name: 'Rotary clamp', output: { kind: 'aux', p: 0, sync: false }, wait: 0.5 });
    expect(stopLines(m)).toEqual(['M9', 'M65 P0']);
  });

  it('on a build whose reset keeps aux, everything is off after Stop', async () => {
    const m = EXAMPLES.mill().machine;
    m.functions.find((f) => f.id === 'air')!.output = { kind: 'aux', p: 2, sync: false };
    const { sim, s, done } = await open({ resetClearsAux: false });
    await s.request('M8');
    await s.request('M64 P2');
    await s.stop(stopLines(m));
    await wait(50);
    expect(sim.flood).toBe(false);
    expect(sim.aux).toEqual([false, false, false, false]);
    await done();
  });
});

describe('the line laser', () => {
  it('on aux 2: M64 P2 and M65 P2, never M8, even with flood on M8', async () => {
    const m = EXAMPLES.mill().machine;
    m.functions.find((f) => f.id === 'laser')!.output = { kind: 'aux', p: 2, sync: true };
    expect(laserAsk(m)).toBeNull();
    const { sim, s, sent, done } = await open();
    const request = (l: string) => s.request(l);
    expect(await switchLaser(m, true, request)).toBeNull();
    expect(sim.aux[2]).toBe(true);
    expect(sim.flood).toBe(false);
    await switchLaser(m, false, request);
    expect(sim.aux[2]).toBe(false);
    expect(sent).toEqual(['M64 P2', 'M65 P2']);
    await done();
  });

  it('wired to M8 or M7: that, and M9 off; the status letter that shows it', async () => {
    const m = EXAMPLES.mill().machine;
    const { sim, s, sent, done } = await open();
    const request = (l: string) => s.request(l);
    for (const [kind, letter] of [['m8', 'F'], ['m7', 'M']] as const) {
      m.functions.find((f) => f.id === 'laser')!.output = { kind };
      expect(await switchLaser(m, true, request)).toBe(letter);
      expect(kind === 'm8' ? sim.flood : sim.mist).toBe(true);
      await switchLaser(m, false, request);
    }
    expect(sent).toEqual(['M8', 'M9', 'M7', 'M9']);
    await done();
  });

  it('unwired (as on a new machine): asks for an output and switches nothing', async () => {
    const m = EXAMPLES.mill().machine;
    expect(laserAsk(m)).toMatch(/Line laser has no output.*Machine settings → Outputs/);
    const { s, sent, done } = await open();
    await expect(switchLaser(m, true, (l) => s.request(l))).rejects.toThrow(/no output/);
    await expect(switchLaser(m, false, (l) => s.request(l))).rejects.toThrow(/no output/);
    expect(sent).toEqual([]);
    await done();
  });

  it('a refused line says so', async () => {
    const m = EXAMPLES.mill().machine;
    m.functions.find((f) => f.id === 'laser')!.output = { kind: 'aux', p: 9, sync: false };
    const { s, done } = await open();
    await expect(switchLaser(m, true, (l) => s.request(l))).rejects.toThrow();
    await done();
  });
});
