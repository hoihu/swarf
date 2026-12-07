/**
 * The mill's profile against what its grblHAL controller says (`$$`, `$I`), row by row. Read
 * only: nothing here changes the profile or the controller. A cutting feed or a spindle speed the
 * controller cannot reach is an error; everything else a warning (the checks or the time
 * estimate go wrong) or a note.
 */
import type { Machine } from './schema.ts';

export interface ControllerRow {
  /** `$110` …, or `axes`. */
  setting: string;
  label: string;
  profile: string;
  /** Empty when the controller did not say. */
  controller: string;
  status: 'match' | 'differs' | 'missing';
  severity: 'error' | 'warning' | 'info';
  /** What a difference means, in a few words. */
  note: string;
}

type Severity = ControllerRow['severity'];

const AXES = ['x', 'y', 'z'] as const;
const fmt = (v: number) => String(Number(v.toFixed(3)));
/** grblHAL prints three decimals: equal within 0.1 %. */
const same = (a: number, b: number) => Math.abs(a - b) <= 1e-3 * Math.max(1, Math.abs(b));

/** Mill only (a lathe gives no rows). */
export function compareController(m: Machine, c: { settings: ReadonlyMap<number, number>; axes: string | null }): ControllerRow[] {
  if (m.kind !== 'mill') return [];
  const rows: ControllerRow[] = [];
  /** A difference is `worse` when the profile is above the controller (`above`) or below it, `other` otherwise. */
  const add = (id: number, label: string, profile: number, note: string, other: Severity, worse?: { above: boolean; severity: Severity }) => {
    const v = c.settings.get(id);
    const base = { setting: `$${id}`, label, profile: fmt(profile) };
    if (v === undefined) rows.push({ ...base, controller: '', status: 'missing', severity: 'info', note: 'not listed by the controller' });
    else if (same(profile, v)) rows.push({ ...base, controller: fmt(v), status: 'match', severity: 'info', note: '' });
    else rows.push({ ...base, controller: fmt(v), status: 'differs', severity: worse && profile > v === worse.above ? worse.severity : other, note });
  };
  AXES.forEach((a, i) => {
    const A = a.toUpperCase();
    const v = c.settings.get(110 + i);
    if (v !== undefined && m.maxFeed > v && !same(m.maxFeed, v))
      rows.push({ setting: `$${110 + i}`, label: `${A} max rate, mm/min (max feed)`, profile: fmt(m.maxFeed), controller: fmt(v), status: 'differs', severity: 'error', note: `the max feed is faster than ${A} can go` });
    else add(110 + i, `${A} max rate, mm/min (rapid)`, m.rapidRate, 'the time estimate is off', 'warning');
  });
  AXES.forEach((a, i) => add(120 + i, `${a.toUpperCase()} acceleration, mm/s²`, m.accel, 'the time estimate is off', 'info'));
  AXES.forEach((a, i) =>
    add(130 + i, `${a.toUpperCase()} travel, mm (envelope)`, m.envelope.max[a] - m.envelope.min[a], 'the checks judge moves against the envelope, not the travel', 'info', { above: true, severity: 'warning' }),
  );
  add(30, 'Max spindle speed, rpm', m.maxRpm, 'the spindle cannot turn as fast as the profile allows', 'info', { above: true, severity: 'error' });
  add(31, 'Min spindle speed, rpm', m.minRpm, 'a slower speed runs at the controller minimum', 'info', { above: false, severity: 'warning' });
  const hasA = !!c.axes?.includes('A');
  const ok = hasA === !!m.rotary;
  rows.push({
    setting: 'axes',
    label: 'Axes ($I)',
    profile: m.rotary ? 'XYZA' : 'XYZ',
    controller: c.axes ?? '',
    status: c.axes === null ? 'missing' : ok ? 'match' : 'differs',
    severity: c.axes !== null && m.rotary && !hasA ? 'warning' : 'info',
    note: c.axes === null ? 'not said by the controller' : ok ? '' : m.rotary ? 'the profile has a rotary, the controller no A axis' : 'the controller has an A axis, the profile no rotary',
  });
  return rows;
}
