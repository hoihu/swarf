/**
 * A clean first run marks the program as proven on this setup: the key says what was run and on
 * what. Anything that changes what the machine does gives another key; labels that do not do not.
 */
import { describe, expect, it } from 'vitest';
import { EXAMPLES, analyze, millWithRotary, provenKey, runnable, type Job } from '../src/index.ts';

function base() {
  const job = EXAMPLES.mill();
  job.machine = millWithRotary(60, 40);
  const a = analyze(job);
  const r = runnable(job, a);
  if (!r.ok) throw new Error('refused');
  return { job, program: a.program, text: r.text };
}
const clone = (j: Job): Job => structuredClone(j);

describe('provenKey', () => {
  it('the same program on the same setup: the same key', () => {
    const { job, program, text } = base();
    expect(provenKey(job, program, text)).toBe(provenKey(clone(job), program, `${text}`));
    expect(provenKey(job, program, text)).toMatch(/^[0-9a-f]{16}$/);
  });

  it('a change that matters: another key', () => {
    const { job, program, text } = base();
    const k = provenKey(job, program, text);
    const used = program.segments[0]!.tool;
    const changed: [string, (j: Job) => void][] = [
      ['rotary letter', (j) => (j.machine.rotary!.letter = 'B')],
      ['rotary positive', (j) => (j.machine.rotary!.positive = 'top-to-front')],
      ['output mapping', (j) => (j.machine.functions.find((f) => f.id === 'flood')!.output = { kind: 'aux', p: 2, sync: false })],
      ['used tool length', (j) => (j.tools.find((t) => t.id === used)!.fluteLength = 99)],
      ['used tool diameter', (j) => (j.tools.find((t) => t.id === used)!.diameter = 7)],
      ['travel', (j) => (j.machine.envelope.max.x += 1)],
    ];
    const keys = new Set([k]);
    for (const [, change] of changed) {
      const j = clone(job);
      change(j);
      keys.add(provenKey(j, program, text));
    }
    expect(keys.size).toBe(changed.length + 1);
    const i = text.indexOf('F');
    expect(provenKey(job, program, `${text.slice(0, i + 1)}9${text.slice(i + 2)}`)).not.toBe(k);
  });

  it('the job name, notes or a tool the program does not use: the same key', () => {
    const { job, program, text } = base();
    const k = provenKey(job, program, text);
    const j = clone(job);
    j.name = 'Something else';
    j.notes = 'clamp it well';
    j.tools.push({ id: 9, name: 'Spare', type: 'endmill', diameter: 3 });
    const unused = j.tools.find((t) => !program.segments.some((s) => s.tool === t.id))!;
    unused.diameter = (unused.diameter ?? 1) + 1;
    expect(provenKey(j, program, text)).toBe(k);
  });
});
