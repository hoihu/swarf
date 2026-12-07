/**
 * A run's diary (runReport): per operation the planned time (the setup sheet's) against the time it
 * ran, and the feed override used; a stopped run shows the operations it got to, the last marked.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyze, openJobFile, runReport, runnable, setupSheet, type Job, type RunMoment } from '../src/index.ts';

const job: Job = openJobFile(readFileSync(new URL('parts/mill/pin-two-angles.json', import.meta.url), 'utf8'));
const a = analyze(job);
const r = runnable(job, a);
if (!r.ok) throw new Error('refused');
const sheet = setupSheet(job, a);

/** The first line of each operation's range: the line after the previous operation's last move. */
function starts(): number[] {
  const out: number[] = [];
  let op = '';
  let last = -1;
  let k = 0;
  for (const s of a.program.segments) {
    if (`${s.opId}|${s.tool}` !== op) out.push(last + 1);
    op = `${s.opId}|${s.tool}`;
    for (const _ of s.moves) last = Math.max(last, r.ok ? r.lineOfMove[k++]! : -1);
  }
  return out;
}

describe('runReport', () => {
  const at = starts();

  it('a whole run: one row per operation in order, planned as on the setup sheet, actual and override per row', () => {
    expect(at.length).toBe(4);
    // each operation runs 10 s at 100 %, the third with 120 % and 80 % on the way; a tool change waits 60 s
    const m: RunMoment[] = [];
    let t = 0;
    at.forEach((from, i) => {
      m.push({ t, line: from, ov: 100, state: 'running' });
      if (i === 2) m.push({ t: (t += 3000), line: from + 1, ov: 120, state: 'running' }, { t: (t += 3000), line: from + 2, ov: 80, state: 'running' }, { t: (t += 4000), line: from + 3, ov: 100, state: 'running' });
      else m.push({ t: (t += 10000), line: from + 1, ov: 100, state: i === 1 ? 'waiting' : 'running' });
      if (i === 1) m.push({ t: (t += 60000), line: from + 1, ov: 100, state: 'running' });
    });
    m.push({ t: (t += 1000), line: 999, ov: 100, state: 'done' });
    const d = runReport(job, a.program, r, m);
    expect(d.ended).toBe('done');
    expect(d.rows.map((x) => x.opId)).toEqual(job.operations.map((o) => o.id));
    expect(d.rows.map((x) => x.planned)).toEqual(sheet.ops.map((o) => o.seconds));
    expect(d.planned).toBeCloseTo(sheet.ops.reduce((n, o) => n + o.seconds, 0), 9);
    // the 60 s of the tool change are not counted; the last second goes to the last operation
    expect(d.rows.map((x) => x.actual)).toEqual([10, 10, 10, 11]);
    expect(d.actual).toBe(41);
    expect(d.rows.map((x) => x.ov)).toEqual([[100, 100], [100, 100], [80, 120], [100, 100]]);
    expect(d.rows.some((x) => x.stopped)).toBe(false);
  });

  it('a stopped run: the operations it got to, the last one marked; no override reported: none shown', () => {
    const m: RunMoment[] = [
      { t: 0, line: -1, ov: null, state: 'running' },
      { t: 2000, line: at[0]!, ov: null, state: 'running' },
      { t: 5000, line: at[1]! + 2, ov: null, state: 'paused' },
      { t: 9000, line: at[1]! + 2, ov: null, state: 'running' },
      { t: 9500, line: at[1]! + 3, ov: null, state: 'stopped' },
    ];
    const d = runReport(job, a.program, r, m);
    expect(d.ended).toBe('stopped');
    expect(d.rows.map((x) => x.opId)).toEqual(job.operations.slice(0, 2).map((o) => o.id));
    expect(d.rows.map((x) => x.stopped)).toEqual([false, true]);
    // the held 4 s are not counted
    expect(d.rows.map((x) => x.actual)).toEqual([5, 0.5]);
    expect(d.rows.map((x) => x.ov)).toEqual([null, null]);
    expect(d.planned).toBe(sheet.ops[0]!.seconds + sheet.ops[1]!.seconds);
  });

  it('nothing recorded: an empty diary', () => {
    expect(runReport(job, a.program, r, [])).toEqual({ rows: [], planned: 0, actual: 0, ended: 'idle' });
  });
});
