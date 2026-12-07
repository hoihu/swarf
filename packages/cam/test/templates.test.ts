/**
 * Machine templates (MT1): a registry of machines a new job can start from, and applying one to
 * a job without losing its tools, operations, stock or the hardware the user typed in.
 */
import { describe, expect, it } from 'vitest';
import { EXAMPLES, Job, Machine, MILL, analyze, applyTemplate, emit, generate, listTemplates, millWithRotary, runnable } from '../src/index.ts';
import { STARTING_FUNCTIONS } from '../src/schema.ts';

/** Every number in a machine, by its path. */
function numbers(v: unknown, path = ''): Map<string, number> {
  const out = new Map<string, number>();
  if (typeof v === 'number') out.set(path, v);
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) for (const [p, n] of numbers(x, `${path}.${k}`)) out.set(p, n);
  return out;
}

const generic = () => listTemplates().find((t) => t.id === 'generic-mill')!;

describe('machine templates: the registry', () => {
  it('every template parses as a mill, with a name and a unique id', () => {
    const all = listTemplates();
    expect(all.length).toBeGreaterThan(0);
    expect(new Set(all.map((t) => t.id)).size).toBe(all.length);
    for (const t of all) {
      expect(t.name.trim()).not.toBe('');
      expect(t.summary.trim()).not.toBe('');
      expect(Machine.parse(t.machine).kind).toBe('mill');
    }
  });

  it('the generic hobby mill is the mill a new job always started from, field for field', () => {
    const today = {
      kind: 'mill', name: 'grblHAL mill', envelope: { min: { x: -30, y: -30, z: -80 }, max: { x: 300, y: 200, z: 60 } },
      minRpm: 500, maxRpm: 6000, maxFeed: 2000, rapidRate: 3000, xMode: 'diameter', spindleSync: false, clearance: 2,
      accel: 300, junctionDeviation: 0.01, arcTolerance: 0.005, functions: STARTING_FUNCTIONS(), controller: { m7: true, unmapped: 'warning' },
    };
    expect(generic().name).toBe('Generic hobby mill');
    expect(Machine.parse(generic().machine)).toStrictEqual(today);
    expect(MILL).toStrictEqual(today);
    expect(EXAMPLES.mill().machine).toStrictEqual(today);
  });

  it('never invents: a template with a number the generic mill does not have carries a source and says what to verify', () => {
    const base = numbers(Machine.parse(generic().machine));
    for (const t of listTemplates()) {
      const own = [...numbers(Machine.parse(t.machine))].some(([p, n]) => base.get(p) !== n);
      if (!own) continue;
      expect(t.sources.length, t.id).toBeGreaterThan(0);
      expect(t.verify.length, t.id).toBeGreaterThan(0);
      for (const s of t.sources) {
        expect(s.label.trim(), t.id).not.toBe('');
        expect(s.url, t.id).toMatch(/^https:\/\/\S+$/);
      }
    }
  });
});

describe('machine templates: applying one to a job', () => {
  /** A template of its own, so the tests do not depend on what MT2 adds. */
  const small = { kind: 'mill' as const, name: 'Tiny mill', envelope: { min: { x: 0, y: 0, z: -20 }, max: { x: 50, y: 40, z: 30 } }, maxRpm: 24000 };

  it('keeps the tools, operations, stock, setups and the rest of the job; takes the machine', () => {
    const job = { ...EXAMPLES.mill(), machine: { ...EXAMPLES.mill().machine, maxRpm: 9000, name: 'mine' } };
    const out = applyTemplate(job, 'generic-mill');
    expect(out.machine).toStrictEqual(MILL);
    expect(out.tools).toStrictEqual(job.tools);
    expect(out.operations).toStrictEqual(job.operations);
    expect(out.stock).toStrictEqual(job.stock);
    expect({ ...out, machine: null }).toStrictEqual({ ...job, machine: null });
    expect(Job.parse(out)).toStrictEqual(out);
  });

  it('keeps the rotary, the outputs wiring, the controller and the spindle nose typed into the machine', () => {
    const typed = Machine.parse({
      ...millWithRotary(100, 60), spindleNose: { diameter: 42 }, maxRpm: 9000,
      functions: [{ id: 'flood', name: 'Pump', output: { kind: 'aux', p: 3 } }], controller: { m7: false, auxOutputs: 4, unmapped: 'error' },
    });
    const out = applyTemplate({ ...EXAMPLES.mill(), machine: typed }, 'generic-mill');
    expect(out.machine.rotary).toStrictEqual(typed.rotary);
    expect(out.machine.functions).toStrictEqual(typed.functions);
    expect(out.machine.controller).toStrictEqual(typed.controller);
    expect(out.machine.spindleNose).toStrictEqual({ diameter: 42 });
    expect(out.machine.maxRpm).toBe(MILL.maxRpm);
    expect(out.machine.envelope).toStrictEqual(MILL.envelope);
  });

  it('a template the job does not fit: the existing travel check says so', () => {
    const job = EXAMPLES.mill();
    expect(analyze(job).diagnostics.some((d) => d.code === 'OUT_OF_RANGE')).toBe(false);
    const out = applyTemplate(job, 'tiny', [{ id: 'tiny', machine: { ...MILL, ...small } }]);
    expect(out.machine.maxRpm).toBe(24000);
    expect(analyze(out).diagnostics.filter((d) => d.code === 'OUT_OF_RANGE' && d.severity === 'error').length).toBeGreaterThan(0);
  });

  it('refuses loudly: an unknown id, a lathe job, a template the schema rejects', () => {
    expect(() => applyTemplate(EXAMPLES.mill(), 'nope')).toThrow(/nope/);
    expect(() => applyTemplate(EXAMPLES.lathe(), 'generic-mill')).toThrow(/mill/);
    expect(() => applyTemplate(EXAMPLES.mill(), 'bad', [{ id: 'bad', machine: { ...MILL, kind: 'mill' as const, maxRpm: -1 } }])).toThrow();
  });

  it('the generic template on the example job writes the same G-code as before', () => {
    const job = EXAMPLES.mill();
    const out = applyTemplate(job, 'generic-mill');
    expect(emit(out, generate(out).program).text).toBe(emit(job, generate(job).program).text);
  });
});

describe('machine templates: the Richner BLOQ mills (MT2)', () => {
  const travel: Record<string, [number, number, number]> = { bloq53: [350, 200, 150], bloq43: [250, 162, 150] };
  const ids = ['richner-bloq53-steel', 'richner-bloq53-standard', 'richner-bloq43-steel', 'richner-bloq43-standard'];

  it('the owner\'s BLOQ 5³ with the steel spindle comes right after the generic mill', () => {
    expect(listTemplates().map((t) => t.id).slice(0, 5)).toStrictEqual(['generic-mill', ...ids]);
  });

  it.each(ids)('%s: the published spindle rpm, 8 m/min feed, an envelope within the travel, its source and what to verify', (id) => {
    const t = listTemplates().find((x) => x.id === id)!;
    const m = Machine.parse(t.machine);
    expect(m.maxRpm).toBe(id.endsWith('steel') ? 6000 : 18000);
    expect(m.maxFeed).toBe(8000);
    const [tx, ty, tz] = travel[id.split('-')[1]!]!;
    expect(m.envelope.max.x - m.envelope.min.x).toBeLessThanOrEqual(tx);
    expect(m.envelope.max.y - m.envelope.min.y).toBeLessThanOrEqual(ty);
    expect(m.envelope.max.z - m.envelope.min.z).toBeLessThanOrEqual(tz);
    expect(t.sources.some((s) => s.url.startsWith('https://') && s.url.includes('richner-precision.ch/BLOQ-Mills/'))).toBe(true);
    expect(t.verify.length).toBeGreaterThan(0);
    expect(t.verify.join(' ')).toMatch(/\$110/);
    // standard until it has cut: rigid is the user's to choose, and the verify list says why
    expect(m.rigidity).toBeUndefined();
    expect(t.verify.join(' ')).toMatch(/Rigidity stays Standard/);
    // the published power; the base rpm is not published, so it is left out and to verify
    expect(m.spindlePower).toEqual(id.endsWith('steel') ? { kw: 1, constantTorque: true } : { kw: 1.5, constantTorque: false });
    expect(t.verify.join(' ')).toMatch(/base rpm/i);
    // not published: stays the generic mill's
    for (const k of ['minRpm', 'rapidRate', 'accel', 'clearance', 'junctionDeviation'] as const) expect(m[k], k).toBe(MILL[k]);
  });

  it('BLOQ 5³ steel on the mill example keeps tools, operations and the rotary, and its G-code is runnable', () => {
    const typed = { ...EXAMPLES.mill(), machine: Machine.parse({ ...millWithRotary(100, 60) }) };
    const out = applyTemplate(typed, 'richner-bloq53-steel');
    expect(out.machine.rotary).toStrictEqual(typed.machine.rotary);
    expect(out.tools).toStrictEqual(typed.tools);
    expect(out.operations).toStrictEqual(typed.operations);

    const job = applyTemplate(EXAMPLES.mill(), 'richner-bloq53-steel');
    const program = generate(job).program;
    expect(Math.max(...program.segments.map((s) => s.rpm))).toBeLessThanOrEqual(6000);
    const r = runnable(job, analyze(job));
    expect(r.ok, r.ok ? '' : JSON.stringify(r)).toBe(true);
  });
});
