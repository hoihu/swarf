/**
 * A clamp on the rotary (docs/4th-axis-plan.md, A14 and section 5 "Clamp or brake"): with
 * `holding: 'clamp'` the function `rotary_clamp` is wired to an aux output, and every index is
 * written as release, wait, turn, clamp, wait; without one the text is what it was.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Job, analyze, emit, lintGcode, openJobFile, runnable, simulate, type Program } from '../src/index.ts';
import { alignPieces } from '../src/align.ts';
import { outputChecks } from '../src/outputs.ts';

const read = (name: string) => openJobFile(readFileSync(new URL(`parts/mill/${name}.json`, import.meta.url), 'utf8'));
const golden = (name: string) => readFileSync(new URL(`parts/mill/${name}.nc`, import.meta.url), 'utf8');
const ROTARY = ['collar-set-screws', 'cross-drilled-pin', 'hex-flats', 'knob-flutes', 'pin-two-angles', 'shaft-keyway'];
const errors = (job: Job) => analyze(job).diagnostics.filter((d) => d.severity === 'error').map((d) => d.code);

/** The job with its rotary held by a clamp on aux output `p` (wait in seconds). */
function clamped(name: string, o: { p?: number; wait?: number; output?: Job['machine']['functions'][number]['output'] | null } = {}): Job {
  const job = read(name);
  job.machine.rotary = { ...job.machine.rotary!, holding: 'clamp' };
  const output = o.output === null ? undefined : (o.output ?? { kind: 'aux' as const, p: o.p ?? 2, sync: false });
  job.machine.functions.push({ id: 'rotary_clamp', name: 'Rotary clamp', output, wait: o.wait ?? 0.5 });
  return job;
}
const lintOpts = (job: Job, clamp?: number) => ({ rotary: { letter: 'A' as const, travel: 'continuous' as const, clear: analyze(job).program.home.z }, ...(clamp !== undefined && { clamp }) });

const RELEASE = ['G4 P0', 'M65 P2', 'G4 P0.5'];
const CLAMP = ['G4 P0', 'M64 P2', 'G4 P0.5'];

describe('a clamp on the rotary: the G-code', () => {
  it('without a clamp (holding motor, also with rotary_clamp wired) every rotary golden is byte-identical', () => {
    for (const name of ROTARY) {
      const job = read(name);
      expect(job.machine.rotary!.holding).toBe('motor');
      expect(emit(job, analyze(job).program).text, name).toBe(golden(name));
      job.machine.functions.push({ id: 'rotary_clamp', name: 'Rotary clamp', output: { kind: 'aux', p: 2, sync: false }, wait: 0.5 });
      expect(emit(job, analyze(job).program).text, name).toBe(golden(name));
    }
  });

  it('with a clamp every index is release, wait, turn, clamp, wait; released at the tool change and the end', () => {
    const job = clamped('collar-set-screws');
    expect(errors(job)).toEqual([]);
    const text = emit(job, analyze(job).program).text;
    const lines = text.split('\n');
    const turns = lines.flatMap((l, i) => (/^G0 A/.test(l) ? [i] : []));
    expect(turns.length).toBe(golden('collar-set-screws').split('\n').filter((l) => /^G0 A/.test(l)).length);
    // an index: release before it; the backlash take-up (A-5 then A0) is one index, clamped after its last turn
    for (const i of turns) {
      if (!/^G0 A/.test(lines[i - 1]!)) expect(lines.slice(i - 3, i), `line ${i + 1}`).toEqual(RELEASE);
      if (!/^G0 A/.test(lines[i + 1]!)) expect(lines.slice(i + 1, i + 4), `line ${i + 1}`).toEqual(CLAMP);
    }
    expect(lines.slice(13, 22)).toEqual(['G0 Z32', ...RELEASE, 'G0 A0', ...CLAMP, 'G0 X12.5 Y0']);
    expect(text).toContain(['Z32', ...RELEASE, 'G0 A120', ...CLAMP, 'Z12'].join('\n'));
    expect(text).toContain(['G4 P2', ...RELEASE, 'G0 A-5', 'G0 A0', ...CLAMP, 'X15 Z12'].join('\n'));
    // all off before the tool change and the end (M8c), the clamp with them
    expect(text).toContain(['G4 P0', 'M65 P2', 'M5', '(Change to T3'].join('\n'));
    expect(text.endsWith(['G4 P0', 'M65 P2', 'M5', 'M30', ''].join('\n'))).toBe(true);
    // and it lints clean, the clamp known to the lint, and the gate passes it
    expect(lintGcode(text, 'mill', lintOpts(job, 2))).toEqual([]);
    const r = runnable(job, analyze(job));
    expect(r.ok && r.text).toBe(text);
  });

  it('starting again after a stop: released before the first turn, clamped before the first move', () => {
    const job = clamped('pin-two-angles');
    const a = analyze(job);
    const text = emit(job, a.program, { fromSegment: 2 }).text;
    expect(text).toContain(['G0 Z' + a.program.home.z, ...RELEASE, 'G0 A90', ...CLAMP].join('\n'));
    expect(lintGcode(text, 'mill', lintOpts(job, 2))).toEqual([]);
  });

  it('after a tool change: the release and clamp wrap both turns of A (5° short, then on)', () => {
    const job = clamped('pin-two-angles');
    expect(errors(job)).toEqual([]);
    const text = emit(job, analyze(job).program).text;
    expect(text).toContain(['M0', 'G21 G90 G94 G54', 'G17', 'G0 Z32', ...RELEASE, 'G0 A85', 'G0 A90', ...CLAMP, 'G0 X25 Y0'].join('\n'));
    expect(lintGcode(text, 'mill', lintOpts(job, 2))).toEqual([]);
  });

  it('the wait is the function\'s, a G4 P0 when it has none', () => {
    const job = clamped('cross-drilled-pin', { p: 0, wait: 0 });
    const text = emit(job, analyze(job).program).text;
    expect(text).toContain(['G4 P0', 'M65 P0', 'G4 P0', 'G0 A0', 'G4 P0', 'M64 P0', 'G4 P0'].join('\n'));
  });

  it('an operation or tool cannot switch the clamp: an error, and no line for it', () => {
    const job = clamped('collar-set-screws');
    job.operations[0]!.functions = ['rotary_clamp'];
    expect(errors(job)).toContain('ROTARY_CLAMP_WANTED');
    const motor = read('collar-set-screws');
    motor.machine.functions.push({ id: 'rotary_clamp', name: 'Rotary clamp', output: { kind: 'aux', p: 2, sync: false }, wait: 0 });
    motor.tools[0]!.functions = ['rotary_clamp'];
    expect(errors(motor)).toContain('ROTARY_CLAMP_WANTED');
    expect(emit(motor, analyze(motor).program).text).not.toMatch(/M6[2-5]/);
  });
});

describe('a clamp on the rotary: the checks', () => {
  it('holding clamp with rotary_clamp missing or not wired is an error', () => {
    const none = read('collar-set-screws');
    none.machine.rotary = { ...none.machine.rotary!, holding: 'clamp' };
    expect(errors(none)).toEqual(['ROTARY_CLAMP_UNWIRED']);
    expect(runnable(none, analyze(none)).ok).toBe(false);
    expect(errors(clamped('collar-set-screws', { output: null }))).toEqual(['ROTARY_CLAMP_UNWIRED']);
  });

  it('the clamp on M7 or M8 (M9 is its release and the coolant\'s), on an output another function has, or beyond the aux count: errors', () => {
    expect(errors(clamped('collar-set-screws', { output: { kind: 'm8' } }))).toEqual(['ROTARY_CLAMP_OUTPUT']);
    expect(errors(clamped('collar-set-screws', { output: { kind: 'aux', p: 1, sync: true } }))).toEqual(['ROTARY_CLAMP_OUTPUT']);
    const shared = clamped('collar-set-screws');
    shared.machine.functions.find((f) => f.id === 'air')!.output = { kind: 'aux', p: 2, sync: false };
    expect(errors(shared)).toEqual(['ROTARY_CLAMP_SHARED']);
    const few = clamped('collar-set-screws', { p: 4 });
    few.machine.controller.auxOutputs = 4;
    expect(errors(few)).toEqual(['OUTPUT_AUX_RANGE']);
  });

  it('a clamp on a machine whose rotary is not used (block stock) is not checked', () => {
    const job = clamped('collar-set-screws', { output: null });
    const block = read('bracket');
    block.machine = job.machine;
    expect(errors(block)).not.toContain('ROTARY_CLAMP_UNWIRED');
  });

  it('a wrapped move (A turning while cutting) with the clamp on is an error', () => {
    const job = clamped('collar-set-screws');
    const a = analyze(job);
    const s = a.program.segments[0]!;
    const wrapped = { type: 'feed', to: s.moves.at(-1)!.to, f: 100, a: 30 } as Program['segments'][number]['moves'][number];
    const p: Program = { ...a.program, segments: [{ ...s, moves: [...s.moves, wrapped] }] };
    // (the generator writes none yet; the simulation calls it a turn that moves the tool)
    expect(simulate(job, p, Infinity, { aligned: alignPieces(job, p) }).diagnostics.map((x) => x.code)).toContain('INDEX_MOVES');
    expect(outputChecks(job, p).map((x) => x.code)).toEqual(['ROTARY_CLAMP_WRAPPED']);
    expect(outputChecks(job, a.program)).toEqual([]);
  });
});

describe('a clamp on the rotary: the lint', () => {
  const job = clamped('collar-set-screws');
  const text = emit(job, analyze(job).program).text;
  const codes = (t: string) => lintGcode(t, 'mill', lintOpts(job, 2)).map((e) => e.code);

  it('refuses a turn with the clamp on', () => {
    const on = text.replace(['M65 P2', 'G4 P0.5', 'G0 A120'].join('\n'), ['M64 P2', 'G4 P0.5', 'G0 A120'].join('\n'));
    expect(codes(on)).toEqual(['A_CLAMPED']);
    expect(codes(text.replace(/G4 P0\nM65 P2\nG4 P0.5\nG0 A120/, 'G0 A120'))).toEqual(['A_CLAMPED']);
  });

  it('refuses a cut with the clamp released, and a switch of the clamp not after a dwell', () => {
    expect(codes(text.replace(/G0 A120\nG4 P0\nM64 P2\nG4 P0.5/, 'G0 A120'))).toContain('A_UNCLAMPED');
    expect(codes(text.replace(/G0 A120\nG4 P0\nM64 P2/, 'G0 A120\nM64 P2'))).toEqual(['CLAMP_NOT_IN_STEP']);
  });

  it('as strict as before otherwise: the clamp output left on at the end is still refused', () => {
    expect(codes(text.replace(/G4 P0\nM65 P2\nM5\nM30/, 'M5\nM30'))).toEqual(['OUTPUT_ON_AT_END']);
  });
});
