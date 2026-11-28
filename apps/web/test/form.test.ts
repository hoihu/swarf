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
