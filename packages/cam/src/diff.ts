/**
 * What changed between two versions of a job, in words: the review card after an assistant turn.
 */
import type { Analysis } from './check.ts';
import { opLabel } from './generate.ts';
import { toolStops } from './sheet.ts';
import { toolOf, type Job, type Operation } from './schema.ts';

export interface JobDiff {
  added: { id: string; label: string }[];
  removed: { id: string; label: string }[];
  changed: { id: string; label: string; fields: string[] }[];
  /** Operations kept but in another order. */
  reordered: boolean;
  /** Stock, tools, machine, drawings, material, clamps, notes, measurements, setups, name. */
  other: string[];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function fieldChanges(a: Operation, b: Operation): string[] {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const out: string[] = [];
  for (const k of keys) {
    if (k === 'id') continue;
    const x = (a as Record<string, unknown>)[k];
    const y = (b as Record<string, unknown>)[k];
    if (same(x, y)) continue;
    const show = (v: unknown) => (v === undefined ? '–' : typeof v === 'object' ? 'edited' : String(v));
    out.push(typeof x === 'object' || typeof y === 'object' ? `${k} edited` : `${k} ${show(x)} → ${show(y)}`);
  }
  return out;
}

export function diffJobs(before: Job, after: Job): JobDiff {
  const old = new Map(before.operations.map((o) => [o.id!, o]));
  const now = new Map(after.operations.map((o) => [o.id!, o]));
  const d: JobDiff = { added: [], removed: [], changed: [], reordered: false, other: [] };
  for (const o of after.operations) {
    const prev = old.get(o.id!);
    if (!prev) d.added.push({ id: o.id!, label: opLabel(o) });
    else if (!same(prev, o)) d.changed.push({ id: o.id!, label: opLabel(o), fields: fieldChanges(prev, o) });
  }
  for (const o of before.operations) if (!now.has(o.id!)) d.removed.push({ id: o.id!, label: opLabel(o) });
  const kept = (ops: Operation[], other: Map<string, Operation>) => ops.filter((o) => other.has(o.id!)).map((o) => o.id);
  d.reordered = !same(kept(before.operations, now), kept(after.operations, old));
  if (!same(before.stock, after.stock)) d.other.push('stock');
  if (!same(before.tools, after.tools)) {
    const ids = new Set([...before.tools, ...after.tools].map((t) => t.id));
    for (const id of ids) {
      const a = toolOf(before, id);
      const b = toolOf(after, id);
      if (!a) d.other.push(`tool T${id} added`);
      else if (!b) d.other.push(`tool T${id} removed`);
      else if (!same(a, b)) d.other.push(`tool T${id} changed`);
    }
  }
  if (!same(before.machine, after.machine)) d.other.push('machine settings');
  if (!same(before.shapes, after.shapes)) d.other.push('drawings');
  if (before.workMaterial !== after.workMaterial) d.other.push(`workpiece material ${before.workMaterial} → ${after.workMaterial}`);
  if (before.material !== after.material) d.other.push('material');
  if (!same(before.obstacles, after.obstacles)) d.other.push('clamps');
  if (before.notes !== after.notes) d.other.push('notes');
  if (!same(before.measured, after.measured)) d.other.push('measurements');
  if (!same(before.setups, after.setups)) d.other.push('setups');
  if (before.name !== after.name) d.other.push('name');
  return d;
}

export const isEmptyDiff = (d: JobDiff) => !d.added.length && !d.removed.length && !d.changed.length && !d.reordered && !d.other.length;

/** A few numbers to compare two versions of a job by. Display only: nothing plans with them. */
export interface JobScore {
  /** Planned run time, seconds (the setup sheet's). */
  seconds: number;
  /** Times the program stops for a tool, the first one included (the setup sheet's). */
  toolChanges: number;
  errors: number;
  warnings: number;
  notes: number;
}

// (no peak engagement: the analysis keeps no engagement or load figure to read it from)
export function scoreJob(job: Job, analysis: Analysis): JobScore {
  const n = (s: string) => analysis.diagnostics.filter((d) => d.severity === s).length;
  return { seconds: analysis.seconds, toolChanges: toolStops(analysis.program), errors: n('error'), warnings: n('warning'), notes: n('note') };
}

export interface ScoreRow {
  what: string;
  before: string;
  after: string;
  /** The difference, signed ("−1:35", "+1"). */
  delta: string;
}

/** m:ss (h:mm:ss from an hour), rounded to the second. */
const clock = (sec: number) => {
  const t = Math.round(Math.abs(sec));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const ss = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

/** The numbers that changed between two scores, for the review card (time only when it moved by a second or more). */
export function scoreRows(before: JobScore, after: JobScore): ScoreRow[] {
  const sign = (d: number) => (d < 0 ? '−' : '+');
  const rows: ScoreRow[] = [];
  const dt = Math.round(after.seconds) - Math.round(before.seconds);
  if (dt) rows.push({ what: 'time', before: clock(before.seconds), after: clock(after.seconds), delta: sign(dt) + clock(dt) });
  const counts: [keyof JobScore, string][] = [['toolChanges', 'tool changes'], ['errors', 'errors'], ['warnings', 'warnings'], ['notes', 'notes']];
  for (const [k, what] of counts) {
    const d = after[k] - before[k];
    if (d) rows.push({ what, before: String(before[k]), after: String(after[k]), delta: sign(d) + Math.abs(d) });
  }
  return rows;
}
