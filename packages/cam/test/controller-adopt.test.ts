/**
 * Adopting the controller's values into the machine profile (MT4b): only the rows ticked, and
 * never a profile less safe than it was (max feed, max rpm and the envelope only go down).
 */
import { describe, expect, it } from 'vitest';
import { Machine, adoptController, compareController, emptyJob, listTemplates } from '../src/index.ts';

const bloq = () => Machine.parse(listTemplates().find((t) => t.id === 'richner-bloq53-steel')!.machine);
const read = (s: [number, number][], axes: string | null = 'XYZ') => ({ settings: new Map(s), axes });
const adopted = (m: Machine, s: [number, number][], keys: string[]) => {
  const r = adoptController(m, read(s), keys);
  if (!r.ok) throw new Error(r.reason);
  return r;
};

describe('adoptController', () => {
  it('$110–$112: the rapid rate is the slowest axis ticked (rapids move the axes together)', () => {
    const r = adopted(bloq(), [[110, 9000], [111, 8500], [112, 6000]], ['$110', '$111', '$112']);
    expect(r.machine.rapidRate).toBe(6000);
    expect(r.changes).toContainEqual({ setting: '$110 $111 $112', label: 'Rapid rate, mm/min', from: '3000', to: '6000' });
    expect(adopted(bloq(), [[110, 9000], [111, 8500], [112, 6000]], ['$110', '$111']).machine.rapidRate).toBe(8500);
  });

  it('max feed is lowered to an axis max rate below it, never raised', () => {
    const m = bloq(); // max feed 8000
    expect(adopted(m, [[110, 9000], [111, 9000], [112, 5000]], ['$110', '$111', '$112']).machine.maxFeed).toBe(5000);
    expect(adopted(m, [[110, 20000], [111, 20000], [112, 20000]], ['$110', '$111', '$112']).machine.maxFeed).toBe(8000);
  });

  it('$120–$122: acceleration is the lowest ticked', () => {
    expect(adopted(bloq(), [[120, 800], [121, 500], [122, 400]], ['$120', '$121', '$122']).machine.accel).toBe(400);
  });

  it('$130–$132: the envelope keeps its min (work zero) and is never made larger than it was', () => {
    const m = bloq();
    const r = adopted(m, [[130, 300], [131, 400], [132, 120]], ['$130', '$131', '$132']).machine;
    expect(r.envelope.min).toEqual(m.envelope.min);
    expect(r.envelope.max.x).toBe(m.envelope.min.x + 300);
    expect(r.envelope.max.y).toBe(m.envelope.max.y); // 400 is more than the profile's 200: kept
    expect(r.envelope.max.z).toBe(m.envelope.min.z + 120);
  });

  it('$30 lowers max rpm, never raises it; $31 raises min rpm, never lowers it', () => {
    const m = bloq(); // 500–6000
    expect(adopted(m, [[30, 4000], [31, 800]], ['$30', '$31']).machine).toMatchObject({ maxRpm: 4000, minRpm: 800 });
    const up = adopted(m, [[30, 24000], [31, 0.5]], ['$30', '$31']);
    expect(up.machine).toMatchObject({ maxRpm: 6000, minRpm: 500 });
    expect(up.changes).toEqual([]);
  });

  it('unticked rows are left as they are', () => {
    const m = bloq();
    const s: [number, number][] = [[110, 9000], [120, 800], [130, 100], [30, 4000], [31, 800]];
    const r = adopted(m, s, ['$120']).machine;
    expect(r).toEqual({ ...m, accel: 800 });
    expect(adopted(m, s, []).machine).toEqual(m);
  });

  it('a result that is not a valid machine adopts nothing and says why', () => {
    const r = adoptController(bloq(), read([[30, 0]]), ['$30']);
    expect(r).toMatchObject({ ok: false });
    expect(!r.ok && r.reason).toMatch(/maxRpm/);
    const minAboveMax = adoptController(bloq(), read([[31, 9000]]), ['$31']);
    expect(!minAboveMax.ok && minAboveMax.reason).toMatch(/min rpm/);
  });

  it('a rotary: $113 is its max rate, compared and adopted; nothing for a rotary that is not there', () => {
    const m = Machine.parse({ ...bloq(), rotary: { chuckDiameter: 70, chuckLength: 40 } });
    const s: [number, number][] = [[113, 7200], [133, 360]];
    expect(compareController(m, read(s, 'XYZA')).find((r) => r.setting === '$113')).toMatchObject({ profile: '3600', controller: '7200', status: 'differs' });
    expect(compareController(m, read(s, 'XYZA')).find((r) => r.setting === '$133')).toBeUndefined();
    expect(adopted(m, s, ['$113', '$133']).machine.rotary!.maxRate).toBe(7200);
    expect(compareController(bloq(), read(s, 'XYZA')).find((r) => r.setting === '$113')).toBeUndefined();
    expect(adopted(bloq(), s, ['$113']).machine).toEqual(bloq());
  });

  it('a lathe: nothing to adopt', () => {
    expect(adoptController(emptyJob('lathe').machine, read([[30, 100]]), ['$30'])).toMatchObject({ ok: false });
  });
});
