/**
 * Reading the controller's settings back (MT4a): `$$` and `$I` parsed, and the read path that
 * asks for them sends nothing else (no `$x=`, no `$RST`, nothing that changes the controller).
 */
import { describe, expect, it } from 'vitest';
import { SimGrbl, Streamer, parseBuildInfo, parseSettings, readController } from '../src/index.ts';

/** A grblHAL 1.1f `$$` answer, cut down (with the CRs it is sent with). */
const DOLLARS = [
  '$0=5.0', '$1=25', '$13=0', '$20=1', '$22=1', '$30=6000.000', '$31=0.000', '$32=0',
  '$100=800.000', '$101=800.000', '$102=800.000',
  '$110=8000.000', '$111=8000.000', '$112=5000.000',
  '$120=500.000', '$121=500.000', '$122=300.000',
  '$130=350.000', '$131=200.000', '$132=150.000',
  '$376=8', '$398=35', '$481=0', 'ok',
].join('\r\n');

/** A grblHAL `$I` answer. */
const BUILD = [
  '[VER:1.1f.20240928:]',
  '[OPT:VNMSL,35,1024,4,0]',
  '[AXS:4:XYZA]',
  '[NEWOPT:ENUMS,RT+,HOME,TC,SED,RTC,ETH,SD,YM]',
  '[FIRMWARE:grblHAL]',
  '[DRIVER:STM32F756]',
  '[BOARD:Nucleo-144 F756ZG]',
  'ok',
].join('\r\n');

describe('controller readback: parsing', () => {
  it('reads `$$` lines into numbers by setting', () => {
    const s = parseSettings(DOLLARS);
    expect(s.get(110)).toBe(8000);
    expect(s.get(112)).toBe(5000);
    expect(s.get(122)).toBe(300);
    expect(s.get(30)).toBe(6000);
    expect(s.get(31)).toBe(0);
    expect(s.get(376)).toBe(8);
    expect(s.size).toBe(23);
  });

  it('skips what is not a numeric setting', () => {
    const s = parseSettings('$0=5.0\n$ 1=2\n$341=\n$450=abc\n[MSG:hello]\nerror:9\n$2=-1.5');
    expect([...s]).toEqual([[0, 5], [2, -1.5]]);
  });

  it('reads `$I`: version, options and axes', () => {
    expect(parseBuildInfo(BUILD)).toEqual({ version: '1.1f.20240928:', options: ['VNMSL', '35', '1024', '4', '0'], axes: 'XYZA' });
    expect(parseBuildInfo('[VER:1.1h.20190825:]\n[OPT:V,15,128]\nok')).toEqual({ version: '1.1h.20190825:', options: ['V', '15', '128'] });
  });
});

describe('controller readback: the read path sends only $I and $$', () => {
  it('over a (simulated) controller: $I, then $$, nothing else but status polls', async () => {
    const sim = new SimGrbl({ axes: 4 });
    const sent: string[] = [];
    const write = sim.write.bind(sim);
    sim.write = (d: string) => {
      sent.push(d);
      return write(d);
    };
    const s = new Streamer(sim, {}, { pollMs: 5 });
    const r = await readController(s);
    await s.close();
    expect(r.axes).toBe('XYZA');
    expect(r.settings.get(376)).toBe(8);
    const lines = sent.join('').split(/[\r\n]+/).map((l) => l.replace(/\?/g, '').trim()).filter(Boolean);
    expect(lines).toEqual(['$I', '$$']);
  });
});
