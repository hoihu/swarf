/**
 * The mill's profile against what its grblHAL controller says (`$$`, `$I`), row by row, and the
 * rows the user ticks taken into the profile. Nothing here writes to the controller. A cutting
 * feed or a spindle speed the controller cannot reach is an error; everything else a warning (the
 * checks or the time estimate go wrong) or a note.
 */
import { Machine } from './schema.ts';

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

/** One change adopting would make to the profile. */
export interface ControllerChange {
  setting: string;
  label: string;
  from: string;
  to: string;
}

type Readout = { settings: ReadonlyMap<number, number>; axes: string | null };

/** The rotary's max-rate setting: $113 for A, $114 for B, $115 for C. */
const rotaryRate = (m: Machine) => {
  const i = m.rotary ? 'ABC'.indexOf(m.rotary.letter) : -1;
  return i < 0 ? undefined : 113 + i;
};

/** Mill only (a lathe gives no rows). */
export function compareController(m: Machine, c: Readout): ControllerRow[] {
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
  // $133 (rotary travel) has no field to match: the profile's travel is endless or a range of angles
  const rr = rotaryRate(m);
  if (m.rotary && rr && c.settings.has(rr)) add(rr, `${m.rotary.letter} max rate, °/min (rotary)`, m.rotary.maxRate, 'the time estimate is off', 'info');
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

/**
 * The ticked rows (`keys`: `$110`, …) taken from the controller into the profile; the changes
 * are for the user to confirm. Never less safe than it was: the max feed, the max rpm and the
 * envelope only go down, the min rpm only up; rapid rate, acceleration and the rotary's rate
 * (time estimate only) either way. A result that is not a valid machine adopts nothing.
 */
export function adoptController(m: Machine, c: Readout, keys: readonly string[]): { ok: true; machine: Machine; changes: ControllerChange[] } | { ok: false; reason: string } {
  if (m.kind !== 'mill') return { ok: false, reason: 'only a mill is compared with its controller' };
  const next: Machine = structuredClone(m);
  const changes: ControllerChange[] = [];
  const put = (setting: string, label: string, from: number, to: number, apply: (v: number) => void) => {
    if (same(from, to)) return;
    changes.push({ setting, label, from: fmt(from), to: fmt(to) });
    apply(to);
  };
  const ticked = (ids: number[]) => ids.filter((id) => keys.includes(`$${id}`) && c.settings.has(id));
  const value = (id: number) => c.settings.get(id)!;
  /** The lowest of the ticked settings, and which they were. */
  const lowest = (ids: number[]) => {
    const t = ticked(ids);
    return t.length ? { setting: t.map((id) => `$${id}`).join(' '), v: Math.min(...t.map(value)) } : null;
  };
  // rapids move the axes together, each at most its own $11x: the slowest axis sets the pace
  const rate = lowest([110, 111, 112]);
  if (rate) {
    put(rate.setting, 'Rapid rate, mm/min', m.rapidRate, rate.v, (v) => (next.rapidRate = v));
    put(rate.setting, 'Max feed, mm/min', m.maxFeed, Math.min(m.maxFeed, rate.v), (v) => (next.maxFeed = v));
  }
  const accel = lowest([120, 121, 122]);
  if (accel) put(accel.setting, 'Acceleration, mm/s²', m.accel, accel.v, (v) => (next.accel = v));
  AXES.forEach((a, i) => {
    if (!ticked([130 + i]).length) return;
    const size = m.envelope.max[a] - m.envelope.min[a];
    put(`$${130 + i}`, `${a.toUpperCase()} envelope size, mm`, size, Math.min(size, value(130 + i)), (v) => (next.envelope.max[a] = m.envelope.min[a] + v));
  });
  if (ticked([30]).length) put('$30', 'Max spindle speed, rpm', m.maxRpm, Math.min(m.maxRpm, value(30)), (v) => (next.maxRpm = v));
  if (ticked([31]).length) put('$31', 'Min spindle speed, rpm', m.minRpm, Math.max(m.minRpm, value(31)), (v) => (next.minRpm = v));
  const rr = rotaryRate(m);
  if (next.rotary && rr && ticked([rr]).length) put(`$${rr}`, 'Rotary max rate, °/min', next.rotary.maxRate, value(rr), (v) => (next.rotary!.maxRate = v));
  const r = Machine.safeParse(next);
  if (!r.success) return { ok: false, reason: r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') };
  if (r.data.minRpm > r.data.maxRpm) return { ok: false, reason: `the min rpm (${fmt(r.data.minRpm)}) would be above the max rpm (${fmt(r.data.maxRpm)})` };
  return { ok: true, machine: r.data, changes };
}
