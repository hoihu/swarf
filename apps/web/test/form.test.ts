import { describe, expect, it } from 'vitest';
import { EXAMPLES, Job, Machine, analyze } from '@swarf/cam';
import { issuesByField, machineFields, machineFrom, machineValue } from '../src/lib/form.ts';

const outOfRange = (job: Job) => analyze(job).diagnostics.some((d) => d.code === 'OUT_OF_RANGE');

/** The machine settings form edited one field, as JobPanel takes it back. */
function edit(job: Job, key: string, v: number): Job {
  const m = Machine.parse(machineFrom({ ...machineValue(job.machine), [key]: v }, job.machine));
  return Job.parse({ ...job, machine: m });
}

describe('the travel envelope in Machine settings', () => {
  it('a mill travel limit edited in the form turns a passing job into OUT_OF_RANGE', () => {
    const job = EXAMPLES.mill();
    expect(outOfRange(job)).toBe(false);
    expect(machineFields('mill').map((f) => f.key)).toEqual(expect.arrayContaining(['minX', 'maxX', 'minY', 'maxY', 'minZ', 'maxZ']));
    expect(outOfRange(edit(job, 'maxX', 20))).toBe(true);
  });

  it('lathe X is typed as a diameter and stored as a radius; there is no Y', () => {
    const job = EXAMPLES.lathe();
    expect(outOfRange(job)).toBe(false);
    const keys = machineFields('lathe').map((f) => f.key);
    expect(keys).toEqual(expect.arrayContaining(['minX', 'maxX', 'minZ', 'maxZ']));
    expect(keys).not.toContain('minY');
    expect(machineFields('lathe').find((f) => f.key === 'maxX')!.label).toMatch(/Ø/);
    expect(machineValue(job.machine).maxX).toBe(job.machine.envelope.max.x * 2);
    const small = edit(job, 'maxX', 10);
    expect(small.machine.envelope.max.x).toBe(5);
    expect(small.machine.envelope.min.y).toBe(job.machine.envelope.min.y);
    expect(outOfRange(small)).toBe(true);
  });
});

describe('a cleared travel field', () => {
  it('is an error on that field, not the old value kept', () => {
    const job = EXAMPLES.mill();
    const { maxZ: _, ...value } = machineValue(job.machine);
    const r = Machine.safeParse(machineFrom(value, job.machine));
    expect(r.success).toBe(false);
    expect(Object.keys(issuesByField(r.error!))).toEqual(['maxZ']);
  });
});

describe('the rotary in Machine settings', () => {
  const keys = (kind: 'lathe' | 'mill', value?: Record<string, unknown>) => machineFields(kind, value).map((f) => f.key);

  it('shows on the mill only, its fields once it is switched on', () => {
    expect(keys('lathe').some((k) => k.startsWith('rotary'))).toBe(false);
    expect(keys('mill')).toContain('rotary');
    expect(keys('mill')).not.toContain('rotary.chuckDiameter');
    const on = keys('mill', { ...machineValue(EXAMPLES.mill().machine), rotary: true });
    expect(on).toEqual(expect.arrayContaining(['rotary.letter', 'rotary.chuckSide', 'rotary.positive', 'rotary.chuckDiameter', 'rotary.chuckLength']));
  });

  it('switched on, it needs a chuck size: none or 0 is refused on that field', () => {
    const job = EXAMPLES.mill();
    const on = { ...machineValue(job.machine), rotary: true, 'rotary.chuckLength': 40 };
    const none = Machine.safeParse(machineFrom(on, job.machine));
    expect(none.success).toBe(false);
    expect(Object.keys(issuesByField(none.error!))).toEqual(['rotary.chuckDiameter']);
    const zero = Machine.safeParse(machineFrom({ ...on, 'rotary.chuckDiameter': 0 }, job.machine));
    expect(Object.keys(issuesByField(zero.error!))).toEqual(['rotary.chuckDiameter']);
  });

  it('typed in, it is kept with the defaults, and comes back to the form as it was', () => {
    const job = EXAMPLES.mill();
    const m = Machine.parse(machineFrom({ ...machineValue(job.machine), rotary: true, 'rotary.chuckDiameter': 80, 'rotary.chuckLength': 40, 'rotary.travelMin': -90, 'rotary.travelMax': 90 }, job.machine));
    expect(m.rotary).toMatchObject({ letter: 'A', chuckSide: 'left', positive: 'top-to-back', chuckDiameter: 80, chuckLength: 40, travel: { min: -90, max: 90 } });
    expect(Machine.parse(machineFrom(machineValue(m), m))).toEqual(m);
    // switched off again: a 3-axis mill as before
    expect(Machine.parse(machineFrom({ ...machineValue(m), rotary: false }, m))).toEqual(job.machine);
  });
});
