/**
 * Output mapping (docs/design/output-mapping.md): functions on the machine, the tool and the
 * operation (M8a), and how the emitter switches them and the checks judge them (M8c).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES, Job, Library, Machine, MILL, Operation, Tool, analyze, coolantOn, emit, emptyJob, jobFile, millWithRotary, openJobFile, runnable } from '../src/index.ts';
import { FunctionId, Output } from '../src/schema.ts';

const partsDir = new URL('parts/', import.meta.url);
const millDir = new URL('parts/mill/', import.meta.url);
const corpus = [
  ...readdirSync(partsDir).filter((f) => f.endsWith('.json')).map((f) => new URL(f, partsDir)),
  ...readdirSync(millDir).filter((f) => f.endsWith('.json')).map((f) => new URL(f, millDir)),
];

const wired = (m: Machine) => Object.fromEntries(m.functions.map((f) => [f.id, f.output?.kind ?? 'not wired']));
const STARTING = { flood: 'm8', mist: 'm7', air: 'not wired', vacuum: 'not wired', laser: 'not wired' };

describe('outputs: the schema (M8a)', () => {
  it('a new machine from each preset has flood on M8, mist on M7, the rest not wired', () => {
    for (const m of [emptyJob('lathe').machine, emptyJob('mill').machine, MILL, millWithRotary(100, 60)]) {
      expect(wired(m)).toEqual(STARTING);
      expect(m.functions.every((f) => f.wait === 0)).toBe(true);
      expect(m.controller).toEqual({ m7: true, unmapped: 'warning' });
    }
  });

  it('old job files parse with the defaults: the starting functions, a controller nobody has seen, every tool and operation dry', () => {
    for (const url of corpus) {
      const raw = JSON.parse(readFileSync(url, 'utf8'));
      expect(raw.job.machine.functions, url.pathname).toBeUndefined();
      const job = openJobFile(readFileSync(url, 'utf8'));
      expect(wired(job.machine)).toEqual(STARTING);
      expect(job.machine.controller).toEqual({ m7: true, unmapped: 'warning' });
      expect(job.machine.controller.auxOutputs).toBeUndefined();
      expect(job.tools.every((t) => t.functions === undefined)).toBe(true);
      expect(job.operations.every((o) => o.functions === undefined)).toBe(true);
    }
  });

  it('every machine gets its own list: changing one does not change the next', () => {
    const a = Machine.parse({ ...MILL, functions: undefined });
    a.functions[0]!.name = 'changed';
    expect(Machine.parse({ ...MILL, functions: undefined }).functions[0]!.name).toBe('Flood');
    expect(emptyJob('mill').machine.functions[0]!.name).toBe('Flood');
  });

  it('a user function on an aux output, and function overrides on a tool and an operation, come back from the job file', () => {
    const job = EXAMPLES.mill();
    job.machine.functions.push({ id: 'through_spindle', name: 'Through-spindle coolant', output: { kind: 'aux', p: 3, sync: true }, wait: 0.5 });
    job.machine.controller = { m7: false, auxOutputs: 4, unmapped: 'error' };
    job.tools[0]!.functions = ['flood', 'air'];
    job.operations[1]!.functions = [];
    job.operations[2]!.functions = ['through_spindle'];
    const back = openJobFile(jobFile(job));
    expect(back).toEqual(job);
    expect(back.operations[0]!.functions).toBeUndefined(); // as the tool
    expect(back.operations[1]!.functions).toEqual([]); // dry
  });

  it('aux defaults to M64/M65 (not synchronised); a wait defaults to 0', () => {
    expect(Output.parse({ kind: 'aux', p: 0 })).toEqual({ kind: 'aux', p: 0, sync: false });
    const m = Machine.parse({ ...MILL, functions: [{ id: 'air', name: 'Air blast', output: { kind: 'aux', p: 1 } }] });
    expect(m.functions).toEqual([{ id: 'air', name: 'Air blast', output: { kind: 'aux', p: 1, sync: false }, wait: 0 }]);
  });

  it('refuses free text where an output goes, an id with spaces, and out-of-range numbers', () => {
    for (const bad of ['M8 S0', 'm8', { kind: 'm9' }, { kind: 'aux', p: 1.5 }, { kind: 'aux', p: -1 }, { kind: 'aux', p: 256 }, { kind: 'aux', p: '1 M3' }])
      expect(Output.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    for (const bad of ['air blast', 'Air', '1air', '', 'a'.repeat(25), 'air;M8'])
      expect(FunctionId.safeParse(bad).success, bad).toBe(false);
    expect(FunctionId.safeParse('through_spindle').success).toBe(true);
    const fn = (f: object) => Machine.safeParse({ ...MILL, functions: [{ id: 'air', name: 'Air', ...f }] }).success;
    expect(fn({ wait: 11 })).toBe(false);
    expect(fn({ wait: -1 })).toBe(false);
    expect(fn({ name: 'x'.repeat(41) })).toBe(false);
    expect(Machine.safeParse({ ...MILL, controller: { auxOutputs: 257 } }).success).toBe(false);
    expect(Machine.safeParse({ ...MILL, controller: { unmapped: 'ignore' } }).success).toBe(false);
    const tool = { id: 9, name: 'T', type: 'endmill', diameter: 6 };
    expect(Tool.safeParse({ ...tool, functions: ['flood', 'mist', 'air', 'vacuum', 'laser'] }).success).toBe(false);
    expect(Tool.safeParse({ ...tool, functions: ['air blast'] }).success).toBe(false);
    expect(Operation.safeParse({ type: 'mill_face', tool: 1, z: 0, functions: ['M8'] }).success).toBe(false);
    expect(Library.safeParse([{ kind: 'mill', tool: { ...tool, functions: ['flood'] } }]).success).toBe(true);
  });

  it('the G-code does not change for a job that switches nothing', () => {
    for (const url of corpus) {
      const job = openJobFile(readFileSync(url, 'utf8'));
      const before = emit(job, analyze(job).program).text;
      const dry: Job = { ...job, tools: job.tools.map((t) => ({ ...t, functions: [] })) };
      expect(emit(dry, analyze(dry).program).text).toBe(before);
    }
  });
});

/** The lines that switch something, the spindle and the dwells, and the comments about outputs. */
const switching = (text: string) => text.split('\n').filter((l) => /^(M\d|S\d|G4)/.test(l) || /not wired|not on this machine/.test(l));
const lathe = (t1: string[] | undefined, more: (j: Job) => void = () => {}) => {
  const job = EXAMPLES.lathe();
  job.tools[0]!.functions = t1;
  more(job);
  return job;
};
const text = (job: Job) => emit(job, analyze(job).program).text;
const codes = (job: Job) => analyze(job).diagnostics.filter((d) => d.code.startsWith('OUTPUT_')).map((d) => `${d.severity} ${d.code} ${d.opId}`);

describe('outputs: the emitter and the checks (M8c)', () => {
  it('a tool with flood: M8 after the first dwell, M9 before M5 and M0 and before M30', () => {
    const job = lathe(['flood'], (j) => (j.tools[1]!.functions = ['flood']));
    expect(switching(text(job))).toEqual(['M0', 'S1910 M3', 'G4 P2', 'M8', 'S2387 M3', 'G4 P1', 'G4 P0', 'M9', 'M5', 'M0', 'S1528 M3', 'G4 P2', 'M8', 'G4 P0', 'M9', 'M5', 'M30']);
    expect(codes(job)).toEqual([]);
    expect(runnable(job, analyze(job)).ok).toBe(true);
  });

  it('an operation with [] runs dry, that operation only; same tool and rpm: G4 P0 before switching', () => {
    const job = lathe(['flood'], (j) => (j.operations[1]!.functions = []));
    expect(switching(text(job))).toEqual(['M0', 'S1910 M3', 'G4 P2', 'M8', 'G4 P0', 'M9', 'S2387 M3', 'G4 P1', 'M8', 'G4 P0', 'M9', 'M5', 'M0', 'S1528 M3', 'G4 P2', 'G4 P0', 'M9', 'M5', 'M30']);
  });

  it('flood, then mist: M9 then M7 (there is no "M8 off")', () => {
    const job = lathe(['flood'], (j) => (j.operations[2]!.functions = ['mist']));
    expect(switching(text(job))).toEqual(['M0', 'S1910 M3', 'G4 P2', 'M8', 'S2387 M3', 'G4 P1', 'M9', 'M7', 'G4 P0', 'M9', 'M5', 'M0', 'S1528 M3', 'G4 P2', 'G4 P0', 'M9', 'M5', 'M30']);
  });

  it('flood and mist, then flood only: M9 and flood back on', () => {
    const job = lathe(['flood', 'mist'], (j) => (j.operations[2]!.functions = ['flood']));
    expect(switching(text(job)).slice(3, 9)).toEqual(['M8', 'M7', 'S2387 M3', 'G4 P1', 'M9', 'M8']);
  });

  it('air on aux 0 with a wait: M64 P0 then G4 P0.5; synchronised: M62; off is always M65', () => {
    const job = EXAMPLES.mill();
    job.machine.functions.find((f) => f.id === 'air')!.output = { kind: 'aux', p: 0, sync: false };
    job.machine.functions.find((f) => f.id === 'air')!.wait = 0.5;
    job.tools.find((t) => t.id === 2)!.functions = ['air'];
    expect(switching(text(job)).slice(0, 9)).toEqual(['M0', 'S6000 M3', 'G4 P2', 'M64 P0', 'G4 P0.5', 'G4 P0', 'M65 P0', 'M5', 'M0']);
    expect(switching(text(job)).slice(-4)).toEqual(['G4 P0', 'M65 P0', 'M5', 'M30']);
    expect(codes(job)).toEqual([]);
    expect(runnable(job, analyze(job)).ok).toBe(true);
    job.machine.functions.find((f) => f.id === 'air')!.output = { kind: 'aux', p: 0, sync: true };
    expect(switching(text(job)).slice(0, 9)).toEqual(['M0', 'S6000 M3', 'G4 P2', 'M62 P0', 'G4 P0.5', 'G4 P0', 'M65 P0', 'M5', 'M0']);
    expect(runnable(job, analyze(job)).ok).toBe(true);
  });

  it('a function of the user\'s own on aux 3: M64 P3 and M65 P3', () => {
    const job = EXAMPLES.mill();
    job.machine.functions.push({ id: 'through_spindle', name: 'Through-spindle', output: { kind: 'aux', p: 3, sync: false }, wait: 0 });
    job.operations[1]!.functions = ['through_spindle'];
    const s = switching(text(job));
    expect(s.filter((l) => /P3/.test(l))).toEqual(['M64 P3', 'M65 P3', 'M65 P3']);
    expect(s.indexOf('M64 P3')).toBe(s.indexOf('G4 P2', s.indexOf('S6000 M3', 5)) + 1);
    expect(runnable(job, analyze(job)).ok).toBe(true);
  });

  it('starting again at a segment switches its outputs on there', () => {
    const job = lathe(['flood']);
    const a = analyze(job);
    const r = runnable(job, a, { fromSegment: 2 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(switching(r.text)).toEqual(['M0', 'S2387 M3', 'G4 P2', 'M8', 'G4 P0', 'M9', 'M5', 'M0', 'S1528 M3', 'G4 P2', 'G4 P0', 'M9', 'M5', 'M30']);
  });

  it('an unwired function: a warning and a comment in the program; an error with unmapped: error', () => {
    const job = lathe(['air']);
    expect(codes(job)).toEqual(['warning OUTPUT_UNWIRED op1', 'warning OUTPUT_UNWIRED op2', 'warning OUTPUT_UNWIRED op3']);
    expect(analyze(job).diagnostics.find((d) => d.code === 'OUTPUT_UNWIRED')!.message).toMatch(/wants Air blast; this lathe has no output for it/);
    expect(switching(text(job)).slice(0, 4)).toEqual(['M0', 'S1910 M3', 'G4 P2', '(Air blast: not wired)']);
    expect(runnable(job, analyze(job)).ok).toBe(true);
    job.machine.controller.unmapped = 'error';
    expect(codes(job)[0]).toBe('error OUTPUT_UNWIRED op1');
    expect(runnable(job, analyze(job)).ok).toBe(false);
  });

  it('an id the machine does not know: the same as unwired', () => {
    const job = lathe(['coolant_x']);
    expect(codes(job)[0]).toBe('warning OUTPUT_UNWIRED op1');
    expect(switching(text(job))).toContain('(coolant_x: not on this machine)');
  });

  it('a name with a line break or brackets stays one comment', () => {
    const job = lathe(['air'], (j) => (j.machine.functions.find((f) => f.id === 'air')!.name = 'Air)\nM3 S9999 (x'));
    expect(text(job)).not.toMatch(/^M3 S9999/m);
    expect(runnable(job, analyze(job)).ok).toBe(true);
  });

  it('mist on a controller without M7: an error', () => {
    const job = lathe(['mist'], (j) => (j.machine.controller.m7 = false));
    expect(codes(job)[0]).toBe('error OUTPUT_NO_M7 op1');
    expect(runnable(job, analyze(job)).ok).toBe(false);
  });

  it('an aux output beyond the controller\'s count: an error (unknown count: not checked)', () => {
    const job = lathe(['air'], (j) => (j.machine.functions.find((f) => f.id === 'air')!.output = { kind: 'aux', p: 3, sync: false }));
    expect(codes(job)).toEqual([]);
    job.machine.controller.auxOutputs = 3;
    expect(codes(job)[0]).toBe('error OUTPUT_AUX_RANGE op1');
    const r = runnable(job, analyze(job));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.map((e) => e.code)).toContain('AUX_RANGE');
  });

  it('an output shared with another function: a warning', () => {
    const job = lathe(['flood'], (j) => (j.machine.functions.find((f) => f.id === 'laser')!.output = { kind: 'm8' }));
    expect(codes(job)[0]).toBe('warning OUTPUT_SHARED op1');
    expect(analyze(job).diagnostics.find((d) => d.code === 'OUTPUT_SHARED')!.message).toMatch(/Flood would switch M8, which also drives Line laser/);
    expect(runnable(job, analyze(job)).ok).toBe(true);
  });
});

describe('outputs: the preview (M8e)', () => {
  it('coolant only in the segments that switch flood or mist on: not dry, not air, not unwired flood', () => {
    const job = lathe(['flood'], (j) => {
      j.operations[1]!.functions = [];
      j.operations[2]!.functions = ['mist'];
      j.tools[1]!.functions = ['air'];
      j.machine.functions.find((f) => f.id === 'air')!.output = { kind: 'aux', p: 0, sync: false };
    });
    const program = analyze(job).program;
    expect(program.segments.map((s) => coolantOn(job, s))).toEqual([true, false, true, false]);
    // flood unwired: the program does not switch it, so the preview shows none
    delete job.machine.functions.find((f) => f.id === 'flood')!.output;
    expect(coolantOn(job, program.segments[0]!)).toBe(false);
  });
});
