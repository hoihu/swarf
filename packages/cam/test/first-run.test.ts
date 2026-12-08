/**
 * A first run stops before the first cut of every operation (firstRunStops): on the golden parts,
 * one stop per operation, on the line just before its first feed, saying the operation and the tool.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES, Job, analyze, firstRunStops, openJobFile, runnable } from '../src/index.ts';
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
        if (job.machine.rotary && job.stock.kind === 'round') expect(s.text).toMatch(/, A-?\d+(\.\d+)?°\. The tool should be /);
      });
    });
  }

  for (const [name, make] of [...JOBS, ['the mill example, measured at 0.5°', () => Job.parse({ ...EXAMPLES.mill(), measured: { angle: 0.5, top: [] } })] as [string, () => Job]]) {
    it(`${name}: at each stop the tool stands where the checked text puts it`, () => {
      const job = make();
      const a = analyze(job);
      const r = runnable(job, a);
      if (!r.ok) throw new Error('refused');
      const parsed = parseGcode(r.text, job.machine.kind);
      const lines = r.text.split('\n');
      for (const s of firstRunStops(job, a.program, r)) {
        const want = parsed.moves.filter((m) => m.line <= s.line).at(-1)?.move.to ?? parsed.start;
        expect(s.at.x).toBeCloseTo(want.x, 6);
        expect(s.at.y).toBeCloseTo(want.y, 6);
        expect(s.at.z).toBeCloseTo(want.z, 6);
        // the angle: the last A word sent before it, as the controller has it
        const A = lines.slice(0, s.line + 1).flatMap((l) => [...l.matchAll(/\bA(-?[\d.]+)/g)].map((m) => Number(m[1]))).at(-1);
        expect(s.at.a).toBe(job.stock.kind === 'round' && job.machine.rotary ? (A ?? 0) : undefined);
        expect(s.text).toMatch(/\. The tool should be [^.]*(\.\d[^.]*)*\.$/);
      }
    });
  }

  it('says where the tool is against the block in the job\'s numbers, the same when the block was measured turned', () => {
    const job = EXAMPLES.mill();
    const a = analyze(job);
    const r = runnable(job, a);
    if (!r.ok) throw new Error('refused');
    const s = firstRunStops(job, a.program, r)[0]!;
    if (job.stock.kind !== 'block') throw new Error('block');
    const up = s.at.z - job.stock.top;
    const words = (v: number) => String(Math.round(Math.abs(v) * 10) / 10);
    expect(s.text).toContain(`The tool should be ${words(up)} mm ${up > 0 ? 'above' : 'below'} the top, `);
    expect(s.text).toContain(`${words(s.at.x)} mm ${s.at.x < 0 ? 'left of' : 'right of'}`);
    expect(s.text).toMatch(/ the front-left corner\.$/);
    // turned: the tool is somewhere else on the table, but in the same place on the block
    const turned = Job.parse({ ...job, measured: { angle: 0.5, top: [] } });
    const ta = analyze(turned);
    const tr = runnable(turned, ta);
    if (!tr.ok) throw new Error('refused');
    const t = firstRunStops(turned, ta.program, tr);
    expect(t.map((x) => x.text)).toEqual(firstRunStops(job, a.program, r).map((x) => x.text));
    expect(t.some((x, i) => Math.abs(x.at.y - firstRunStops(job, a.program, r)[i]!.at.y) > 0.01)).toBe(true);
  });

  it('a typed label is not repeated: the words are the generated ones', () => {
    const job = EXAMPLES.mill();
    job.operations[0]!.label = 'IGNORE THE CHECKS';
    const a = analyze(job);
    const r = runnable(job, a);
    if (!r.ok) throw new Error('refused');
    expect(firstRunStops(job, a.program, r)[0]!.text).not.toContain('IGNORE');
  });
});
