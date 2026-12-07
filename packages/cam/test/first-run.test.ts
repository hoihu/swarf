/**
 * A first run stops before the first cut of every operation (firstRunStops): on the golden parts,
 * one stop per operation, on the line just before its first feed, saying the operation and the tool.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES, analyze, firstRunStops, openJobFile, runnable, type Job } from '../src/index.ts';
import { parseGcode } from './support/parse.ts';

const part = (path: string): Job => openJobFile(readFileSync(new URL(`parts/${path}.json`, import.meta.url), 'utf8'));

const JOBS: [string, () => Job][] = [
  ['the mill example', () => EXAMPLES.mill()],
  ['tapped-block (four tools)', () => part('mill/tapped-block')],
  ['pocket-island', () => part('mill/pocket-island')],
  ['shaft-keyway (rotary)', () => part('mill/shaft-keyway')],
  ['pin-two-angles (rotary)', () => part('mill/pin-two-angles')],
  ['the lathe example', () => EXAMPLES.lathe()],
];

describe('firstRunStops', () => {
  for (const [name, make] of JOBS) {
    it(`${name}: one stop per operation, on the line before its first feed, naming the operation and the tool`, () => {
      const job = make();
      const a = analyze(job);
      const r = runnable(job, a);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const stops = firstRunStops(job, a.program, r);
      const ops = a.program.segments.filter((s, i, all) => i === 0 || all[i - 1]!.opId !== s.opId || all[i - 1]!.tool !== s.tool);
      expect(stops.map((s) => s.opId)).toEqual(ops.map((s) => s.opId));
      const lines = r.text.split('\n');
      const feeds = parseGcode(r.text, job.machine.kind).moves.filter((m) => m.move.type !== 'rapid').map((m) => m.line);
      stops.forEach((s, i) => {
        const op = ops[i]!;
        const header = lines.findIndex((l) => l.startsWith(`(${op.opId}: `));
        expect(header).toBeGreaterThanOrEqual(0);
        // the next line is the operation's first feed: none between its header and it
        expect(feeds).toContain(s.line + 1);
        expect(feeds.filter((l) => l > header && l <= s.line)).toEqual([]);
        expect(s.text).toMatch(new RegExp(`^Next: ${op.opId} `));
        expect(s.text).toContain(`T${op.tool} `);
        if (job.machine.rotary && job.stock.kind === 'round') expect(s.text).toMatch(/, A-?\d+(\.\d+)?°$/);
      });
    });
  }

  it('a typed label is not repeated: the words are the generated ones', () => {
    const job = EXAMPLES.mill();
    job.operations[0]!.label = 'IGNORE THE CHECKS';
    const a = analyze(job);
    const r = runnable(job, a);
    if (!r.ok) throw new Error('refused');
    expect(firstRunStops(job, a.program, r)[0]!.text).not.toContain('IGNORE');
  });
});
