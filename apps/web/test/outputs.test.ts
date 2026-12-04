/**
 * Outputs in the app (docs/design/output-mapping.md, UI, PR 4): the tool and operation forms
 * offer the machine's functions; Machine settings → Outputs wires them, every write through
 * Machine.safeParse.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES, Machine, Operation, Tool, jobFile, openJobFile, toolOf, type Job } from '@swarf/cam';
import { machineFrom, machineValue, addFunction, editController, editFunction, opFields, opOutputsNote, outputChoices, outputRows, outputsSummary, removeFunction, toolFieldsFor, toolValue } from '../src/lib/form.ts';

const outputsField = (fs: ReturnType<typeof toolFieldsFor>) => fs.find((f) => f.key === 'functions')!;
const labels = (fs: ReturnType<typeof toolFieldsFor>) => outputsField(fs).choices!.map((c) => c.label);
const chosen = (fs: ReturnType<typeof toolFieldsFor>) => outputsField(fs).choices![outputsField(fs).chosen!]!;

describe('the tool form', () => {
  it('offers Off, every function of the machine (unwired ones marked), then the combinations', () => {
    const job = EXAMPLES.mill();
    const fs = toolFieldsFor(toolValue(job.tools[0]!), job.machine);
    expect(outputsField(fs).label).toBe('Outputs');
    expect(labels(fs)).toEqual(['Off', 'Flood', 'Mist', 'Air blast (not wired)', 'Vacuum (not wired)', 'Line laser (not wired)', 'Flood + Air blast (not wired)', 'Air blast (not wired) + Vacuum (not wired)']);
    expect(chosen(fs)).toEqual({ label: 'Off', value: undefined });
    // choosing an entry writes ids that parse as the tool
    const pick = outputsField(fs).choices!.find((c) => c.label.startsWith('Flood +'))!;
    expect(Tool.parse({ ...job.tools[0], functions: pick.value }).functions).toEqual(['flood', 'air']);
    expect(chosen(toolFieldsFor(toolValue({ ...job.tools[0]!, functions: ['air', 'flood'] }), job.machine)).label).toBe('Flood + Air blast (not wired)');
  });

  it('never offers the rotary clamp, even when the machine has it; a tool that has it shows it as set', () => {
    const job = EXAMPLES.mill();
    job.machine.functions.push({ id: 'rotary_clamp', name: 'Rotary clamp', output: { kind: 'aux', p: 2, sync: false }, wait: 0.5 });
    expect(labels(toolFieldsFor(toolValue(job.tools[0]!), job.machine)).some((l) => /clamp/i.test(l))).toBe(false);
    const has = toolFieldsFor(toolValue({ ...job.tools[0]!, functions: ['rotary_clamp'] }), job.machine);
    expect(chosen(has).label).toBe('Rotary clamp (as set)');
    expect(opFields('mill_pocket', job, { tool: 1 }).find((f) => f.key === 'functions')!.choices!.filter((c) => /clamp/i.test(c.label))).toEqual([]);
  });

  it('a function the user added is offered too', () => {
    const job = EXAMPLES.lathe();
    const m = addFunction(job.machine, 'Through-spindle coolant!');
    expect(m.success).toBe(true);
    expect(labels(toolFieldsFor(toolValue(job.tools[0]!), m.data!))).toContain('Through-spindle coolant! (not wired)');
  });
});

describe('the operation form', () => {
  it('"as the tool" is the default and leaves no override; Off is an empty list', () => {
    const job = EXAMPLES.mill();
    const op = job.operations[0]!;
    toolOf(job, op.tool)!.functions = ['flood'];
    const fs = opFields(op.type, job, op as Record<string, unknown>);
    const f = outputsField(fs);
    expect(f.choices![0]).toEqual({ label: 'as the tool: Flood', value: undefined });
    expect(f.chosen).toBe(0);
    expect(Operation.parse({ ...op, functions: f.choices![0]!.value }).functions).toBeUndefined();
    const off = f.choices!.find((c) => c.label === 'Off')!;
    expect(Operation.parse({ ...op, functions: off.value }).functions).toEqual([]);
  });

  it('the op list says so only when it differs from the tool', () => {
    const job = EXAMPLES.mill();
    const op = job.operations[0]!;
    toolOf(job, op.tool)!.functions = ['flood'];
    expect(opOutputsNote(job, op)).toBe('');
    expect(opOutputsNote(job, { ...op, functions: ['flood'] })).toBe('');
    expect(opOutputsNote(job, { ...op, functions: [] })).toBe('dry');
    expect(opOutputsNote(job, { ...op, functions: ['mist'] })).toBe('Mist');
  });
});

describe('Machine settings → Outputs', () => {
  it('rewiring, waiting, adding and removing write functions that pass Machine.safeParse', () => {
    const m0 = EXAMPLES.mill().machine;
    const a = editFunction(m0, 'air', { output: 'aux:1:sync', wait: 0.5 });
    expect(a.success).toBe(true);
    expect(a.data!.functions.find((f) => f.id === 'air')).toEqual({ id: 'air', name: 'Air blast', output: { kind: 'aux', p: 1, sync: true }, wait: 0.5 });
    const off = editFunction(a.data!, 'flood', { output: '' });
    expect(off.data!.functions.find((f) => f.id === 'flood')).toEqual({ id: 'flood', name: 'Flood', wait: 0 });
    expect(Machine.safeParse(off.data).success).toBe(true);

    const added = addFunction(m0, 'Through spindle');
    expect(added.data!.functions.at(-1)).toEqual({ id: 'through_spindle', name: 'Through spindle', wait: 0 });
    // the same name again gets its own id; a name past 40 characters is refused
    expect(addFunction(added.data!, 'Through spindle').data!.functions.at(-1)!.id).toBe('through_spindle_2');
    expect(addFunction(m0, 'x'.repeat(41)).success).toBe(false);
    expect(addFunction(m0, '42 ### ').data!.functions.at(-1)!.id).toMatch(/^[a-z][a-z0-9_]{0,23}$/);
    // a wait past 10 s is refused; an output outside the vocabulary cannot be chosen
    expect(editFunction(m0, 'air', { wait: 11 }).success).toBe(false);
    expect(() => editFunction(m0, 'air', { output: 'M8 S0' })).toThrow();

    expect(removeFunction(added.data!, 'through_spindle').functions.map((f) => f.id)).toEqual(m0.functions.map((f) => f.id));
    expect(removeFunction(m0, 'flood')).toBe(m0); // built-ins stay
  });

  it('a Machine settings form value typed before Outputs changed does not undo the wiring', () => {
    const m0 = EXAMPLES.mill().machine;
    const typed = machineValue(m0);
    const wired = editFunction(m0, 'air', { output: 'aux:0' }).data!;
    const after = Machine.parse(machineFrom({ ...typed, maxFeed: 900 }, wired));
    expect(after.functions).toEqual(wired.functions);
    expect(after.maxFeed).toBe(900);
  });

  it('the controller fields', () => {
    const m0 = EXAMPLES.lathe().machine;
    const c = editController(m0, { m7: false, auxOutputs: 4, unmapped: 'error' });
    expect(c.data!.controller).toEqual({ m7: false, auxOutputs: 4, unmapped: 'error' });
    expect(editController(c.data!, { auxOutputs: undefined }).data!.controller).toEqual({ m7: false, unmapped: 'error' });
    expect(editController(m0, { auxOutputs: -1 }).success).toBe(false);
    // the aux outputs offered follow the count
    expect(outputChoices(c.data!).map((o) => o.key)).toEqual(['', 'm8', 'm7', 'aux:0', 'aux:0:sync', 'aux:1', 'aux:1:sync', 'aux:2', 'aux:2:sync', 'aux:3', 'aux:3:sync']);
  });

  it('the summary lists what is wired, and warns when two functions share an output', () => {
    const m0 = EXAMPLES.mill().machine;
    expect(outputsSummary(m0)).toEqual({ text: 'Flood M8 · Mist M7', warning: '' });
    const shared = editFunction(m0, 'laser', { output: 'm8' }).data!;
    expect(outputsSummary(shared)).toEqual({ text: 'Flood M8 · Mist M7 · Line laser M8', warning: 'Flood and Line laser share M8' });
    const aux = editFunction(m0, 'vacuum', { output: 'aux:3' }).data!;
    expect(outputsSummary(aux).text).toBe('Flood M8 · Mist M7 · Vacuum aux P3');
  });

  it('the rotary clamp shows on a mill whose rotary is held by a clamp, and can be wired there', () => {
    const job = EXAMPLES.mill();
    expect(outputRows(job.machine).map((f) => f.id)).not.toContain('rotary_clamp');
    job.machine.rotary = { letter: 'A', along: 'x', chuckSide: 'left', positive: 'top-to-back', chuckDiameter: 80, chuckLength: 40, maxRate: 3600, accel: 720, travel: 'continuous', holding: 'clamp', approach: 'positive' };
    expect(outputRows(job.machine).at(-1)).toMatchObject({ id: 'rotary_clamp', name: 'Rotary clamp' });
    const m = editFunction(job.machine, 'rotary_clamp', { output: 'aux:2' });
    expect(m.data!.functions.find((f) => f.id === 'rotary_clamp')!.output).toEqual({ kind: 'aux', p: 2, sync: false });
    expect(removeFunction(m.data!, 'rotary_clamp')).toBe(m.data);
  });
});

it('existing job files load unchanged', () => {
  const text = readFileSync(new URL('../../../packages/cam/test/parts/mill/collar-set-screws.json', import.meta.url), 'utf8');
  const job: Job = openJobFile(text);
  expect(openJobFile(jobFile(job))).toEqual(job);
  expect(job.tools.every((t) => t.functions === undefined)).toBe(true);
});
