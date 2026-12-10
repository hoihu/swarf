import { describe, expect, it } from 'vitest';
import { EXAMPLES, Job, Machine, Tool, analyze, applyTemplate } from '@swarf/cam';
import { issuesByField, machineChanges, machineFields, machineFrom, machineValue, PRESELECTED_TEMPLATE, templatesFor, toolFieldsFor, toolFrom, toolValue } from '../src/lib/form.ts';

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

describe('the holder and the spindle nose in the forms', () => {
  it('a holder typed in the tool form comes back as the tool\'s holder; a half one is refused on its field', () => {
    const t = EXAMPLES.mill().tools[0]!;
    expect(toolFieldsFor(toolValue(t), EXAMPLES.mill().machine).map((f) => f.key)).toEqual(expect.arrayContaining(['holderDiameter', 'holderLength']));
    expect(Tool.parse(toolFrom({ ...toolValue(t), holderDiameter: 20, holderLength: 30 })).holder).toEqual({ diameter: 20, length: 30 });
    expect(toolValue({ ...t, holder: { diameter: 20, length: 30 } })).toMatchObject({ holderDiameter: 20, holderLength: 30 });
    expect(Tool.parse(toolFrom(toolValue(t))).holder).toBeUndefined();
    const half = Tool.safeParse(toolFrom({ ...toolValue(t), holderDiameter: 20 }));
    expect(half.success || Object.keys(issuesByField(half.error))).toEqual(['holderLength']);
    // a lathe tool has none
    expect(toolFieldsFor(toolValue(EXAMPLES.lathe().tools[0]!), EXAMPLES.lathe().machine).map((f) => f.key)).not.toContain('holderDiameter');
  });

  it('an end mill has a corner radius field, other tools do not', () => {
    const [endmill, , drill, chamfer] = EXAMPLES.mill().tools;
    const keys = (t: Tool) => toolFieldsFor(toolValue(t), EXAMPLES.mill().machine).map((f) => f.key);
    expect(keys(endmill!)).toContain('cornerRadius');
    for (const t of [drill!, chamfer!, EXAMPLES.lathe().tools[0]!]) expect(keys(t)).not.toContain('cornerRadius');
  });

  it('the spindle nose in the mill\'s settings, empty is none', () => {
    const job = EXAMPLES.mill();
    expect(machineFields('mill').map((f) => f.key)).toContain('spindleNose');
    expect(machineFields('lathe').map((f) => f.key)).not.toContain('spindleNose');
    expect(edit(job, 'spindleNose', 40).machine.spindleNose).toEqual({ diameter: 40 });
    expect(Machine.parse(machineFrom(machineValue(job.machine), job.machine)).spindleNose).toBeUndefined();
  });
});

describe('the rigidity in Machine settings', () => {
  it('a choice on the mill only, beside the max feed; standard leaves the key out', () => {
    const job = EXAMPLES.mill();
    const keys = machineFields('mill').map((f) => f.key);
    expect(keys[keys.indexOf('maxFeed') + 1]).toBe('rigidity');
    expect(machineFields('lathe').map((f) => f.key)).not.toContain('rigidity');
    const f = (v: Record<string, unknown>) => machineFields('mill', v).find((x) => x.key === 'rigidity')!;
    expect(f(machineValue(job.machine)).choices![f(machineValue(job.machine)).chosen!]!.label).toBe('Standard');
    expect(f({ rigidity: 'rigid' }).chosen).toBe(2);
    expect(Machine.parse(machineFrom({ ...machineValue(job.machine), rigidity: 'light' }, job.machine)).rigidity).toBe('light');
    expect(Machine.parse(machineFrom(machineValue(job.machine), job.machine)).rigidity).toBeUndefined();
  });
});

describe('the spindle power in Machine settings', () => {
  it('kW, base rpm and constant torque on the mill only, after the rigidity; no kW is no power', () => {
    const job = EXAMPLES.mill();
    const keys = machineFields('mill').map((f) => f.key);
    expect(keys.slice(keys.indexOf('rigidity') + 1, keys.indexOf('rigidity') + 4)).toEqual(['spindlePower.kw', 'spindlePower.baseRpm', 'spindlePower.constantTorque']);
    expect(machineFields('lathe').map((f) => f.key).filter((k) => k.startsWith('spindlePower'))).toEqual([]);
    expect(edit(job, 'spindlePower.kw', 1).machine.spindlePower).toEqual({ kw: 1, constantTorque: false });
    const typed = Machine.parse(machineFrom({ ...machineValue(job.machine), 'spindlePower.kw': 1, 'spindlePower.baseRpm': 3000, 'spindlePower.constantTorque': true }, job.machine));
    expect(typed.spindlePower).toEqual({ kw: 1, baseRpm: 3000, constantTorque: true });
    expect(Machine.parse(machineFrom(machineValue(typed), typed)).spindlePower).toEqual(typed.spindlePower);
    expect(Machine.parse(machineFrom(machineValue(job.machine), job.machine)).spindlePower).toBeUndefined();
  });
});

describe('Machine settings: start from a template', () => {
  it('lists templates on a mill only', () => {
    expect(templatesFor('mill').map((t) => t.id)).toContain('generic-mill');
    expect(templatesFor('lathe')).toEqual([]);
    // the owner's BLOQ 5³ is offered first; a new job still starts on the generic mill
    expect(templatesFor('mill').map((t) => t.id)).toContain(PRESELECTED_TEMPLATE);
    expect(EXAMPLES.mill().machine.name).toBe('grblHAL mill');
  });

  it('says what applying it changed, in the form\'s words, and nothing when it changed nothing', () => {
    const job = EXAMPLES.mill();
    expect(machineChanges(job.machine, applyTemplate(job, 'generic-mill').machine)).toEqual([]);
    const mine = edit(edit(job, 'maxRpm', 9000), 'maxX', 250);
    expect(machineChanges(mine.machine, applyTemplate(mine, 'generic-mill').machine)).toEqual([
      'Spindle max: 9000 → 6000',
      'Travel X max: 250 → 300',
    ]);
  });
});
