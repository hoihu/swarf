/**
 * Output mapping, the schema only (docs/design/output-mapping.md, M8a): functions on the
 * machine, the tool and the operation. Nothing reads them yet, so every program stays as it was.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES, Job, Library, Machine, MILL, Operation, Tool, analyze, emit, emptyJob, jobFile, millWithRotary, openJobFile } from '../src/index.ts';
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

  it('the G-code does not change: nothing reads the functions yet', () => {
    for (const url of corpus) {
      const job = openJobFile(readFileSync(url, 'utf8'));
      const before = emit(job, analyze(job).program).text;
      const wet: Job = { ...job, tools: job.tools.map((t) => ({ ...t, functions: ['flood'] })) };
      expect(emit(wet, analyze(wet).program).text).toBe(before);
    }
  });
});
