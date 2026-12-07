/**
 * The machine profile against what the controller says (MT4a): one row per setting, a feed or rpm
 * the controller cannot reach is an error, everything else a warning or a note.
 */
import { describe, expect, it } from 'vitest';
import { Machine, MILL, compareController, listTemplates } from '../src/index.ts';

const bloq = () => Machine.parse(listTemplates().find((t) => t.id === 'richner-bloq53-steel')!.machine);

/** What a BLOQ 5³ controller might say: what the template says, rapids at 8000 mm/min. */
const agreeing = (): Map<number, number> =>
  new Map([
    [110, 8000], [111, 8000], [112, 8000],
    [120, 300], [121, 300], [122, 300],
    [130, 350], [131, 200], [132, 150],
    [30, 6000], [31, 500],
  ]);

const row = (rows: ReturnType<typeof compareController>, setting: string) => rows.find((r) => r.setting === setting)!;

describe('compareController', () => {
  it('a controller that agrees: every row matches', () => {
    const m = { ...bloq(), rapidRate: 8000 };
    const rows = compareController(m, { settings: agreeing(), axes: 'XYZ' });
    expect(rows.map((r) => r.setting)).toEqual(['$110', '$111', '$112', '$120', '$121', '$122', '$130', '$131', '$132', '$30', '$31', 'axes']);
    expect(rows.filter((r) => r.status !== 'match')).toEqual([]);
    expect(row(rows, '$110')).toMatchObject({ profile: '8000', controller: '8000', status: 'match' });
  });

  it('missing: a setting the controller did not list, or no axes said', () => {
    const s = agreeing();
    s.delete(31);
    const rows = compareController(bloq(), { settings: s, axes: null });
    expect(row(rows, '$31')).toMatchObject({ controller: '', status: 'missing', severity: 'info' });
    expect(row(rows, 'axes')).toMatchObject({ status: 'missing' });
  });

  it('a cutting feed above an axis max rate is an error; a rapid rate that differs is a warning', () => {
    const s = agreeing();
    s.set(112, 5000);
    const rows = compareController(bloq(), { settings: s, axes: 'XYZ' });
    expect(row(rows, '$112')).toMatchObject({ status: 'differs', severity: 'error', controller: '5000' });
    expect(row(rows, '$110')).toMatchObject({ status: 'differs', severity: 'warning' }); // rapid 3000 in the template, 8000 here
  });

  it('a max rpm above $30 is an error; a lower one is a note', () => {
    const s = agreeing();
    s.set(30, 4000);
    expect(row(compareController(bloq(), { settings: s, axes: 'XYZ' }), '$30')).toMatchObject({ status: 'differs', severity: 'error' });
    s.set(30, 24000);
    expect(row(compareController(bloq(), { settings: s, axes: 'XYZ' }), '$30')).toMatchObject({ status: 'differs', severity: 'info' });
  });

  it('acceleration that differs is a note; an envelope larger than the travel a warning', () => {
    const s = agreeing();
    s.set(120, 800);
    s.set(131, 150);
    const rows = compareController(bloq(), { settings: s, axes: 'XYZ' });
    expect(row(rows, '$120')).toMatchObject({ status: 'differs', severity: 'info' });
    expect(row(rows, '$131')).toMatchObject({ profile: '200', controller: '150', status: 'differs', severity: 'warning' });
  });

  it('a rotary in the profile needs an A axis in [AXS]', () => {
    const m = { ...bloq(), rotary: {} } as unknown as Machine;
    expect(row(compareController(m, { settings: agreeing(), axes: 'XYZ' }), 'axes')).toMatchObject({ profile: 'XYZA', controller: 'XYZ', status: 'differs', severity: 'warning' });
    expect(row(compareController(m, { settings: agreeing(), axes: 'XYZA' }), 'axes')).toMatchObject({ status: 'match' });
    expect(row(compareController(MILL, { settings: agreeing(), axes: 'XYZA' }), 'axes')).toMatchObject({ status: 'differs', severity: 'info' });
  });
});
