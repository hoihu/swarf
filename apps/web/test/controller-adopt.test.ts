/**
 * Adopting controller values (MT4b) changes the profile only: after the read ($I, $$) nothing
 * more goes to the controller, ticked rows or not.
 */
import { describe, expect, it } from 'vitest';
import { adoptController, millWithRotary } from '@swarf/cam';
import { SimGrbl, Streamer, readController } from '@swarf/grbl';

describe('adopting controller values', () => {
  it('sends nothing to the controller: only the $I and $$ of the read', async () => {
    const sim = new SimGrbl({ axes: 4 });
    const sent: string[] = [];
    const write = sim.write.bind(sim);
    sim.write = (d: string) => {
      sent.push(d);
      return write(d);
    };
    const s = new Streamer(sim, {}, { pollMs: 5 });
    const r = await readController(s);
    const keys = [...r.settings.keys()].map((id) => `$${id}`);
    expect(keys.length).toBeGreaterThan(0);
    expect(adoptController(millWithRotary(70, 40), r, keys).ok).toBe(true);
    await new Promise((done) => setTimeout(done, 20));
    await s.close();
    const lines = sent.join('').split(/[\r\n]+/).map((l) => l.replace(/\?/g, '').trim()).filter(Boolean);
    expect(lines).toEqual(['$I', '$$']);
  });
});
