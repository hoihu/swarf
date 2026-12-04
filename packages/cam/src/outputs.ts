/**
 * The functions a segment switches (flood, mist, air, …) and the outputs they map to on this
 * machine (docs/design/output-mapping.md): what the emitter writes and the checks judge.
 */
import type { Diagnostic } from './diagnostic.ts';
import { withIds } from './generate.ts';
import type { Program, Segment } from './program.ts';
import { toolOf, type Job, type Machine } from './schema.ts';

type Fn = Machine['functions'][number];
type Out = NonNullable<Fn['output']>;

/** What a segment wants: its operation's functions, else its tool's; each id with the machine's function (absent: unknown id). */
function wanted(job: Job, s: Segment): { id: string; fn?: Fn }[] {
  const op = withIds(job.operations).find((o) => o.id === s.opId);
  const ids = [...new Set(op?.functions ?? toolOf(job, s.tool)?.functions ?? [])];
  return ids.map((id) => ({ id, fn: job.machine.functions.find((f) => f.id === id) }));
}

const said = (o: Out) => (o.kind === 'aux' ? `aux output ${o.p}` : o.kind.toUpperCase());
const same = (a: Out, b: Out) => a.kind === b.kind && (a.kind !== 'aux' || a.p === (b as typeof a).p);

/** Unwired or unknown functions, M7 on a build without it, an aux output beyond the count, a shared output. */
export function outputChecks(job: Job, program: Program): Diagnostic[] {
  const m = job.machine;
  const out: Diagnostic[] = [];
  const done = new Set<string>();
  const once = (d: Diagnostic, key: string) => {
    if (done.has(`${d.code}|${d.opId}|${key}`)) return;
    done.add(`${d.code}|${d.opId}|${key}`);
    out.push(d);
  };
  for (const s of program.segments)
    for (const { id, fn } of wanted(job, s)) {
      const opId = s.opId;
      const o = fn?.output;
      if (!fn || !o) {
        const what = fn ? `${fn.name}; this ${m.kind} has no output for it` : `"${id}", which this ${m.kind} does not have`;
        once({ severity: m.controller.unmapped, code: 'OUTPUT_UNWIRED', message: `${s.label} wants ${what} (Machine settings → Outputs). It runs without it.`, opId }, id);
        continue;
      }
      if (o.kind === 'm7' && !m.controller.m7) once({ severity: 'error', code: 'OUTPUT_NO_M7', message: `${s.label} wants ${fn.name} on M7, which this controller does not have (Machine settings → Outputs).`, opId }, id);
      if (o.kind === 'aux' && m.controller.auxOutputs !== undefined && o.p >= m.controller.auxOutputs)
        once({ severity: 'error', code: 'OUTPUT_AUX_RANGE', message: `${s.label} wants ${fn.name} on aux output ${o.p}; this controller has ${m.controller.auxOutputs} (0 to ${m.controller.auxOutputs - 1}).`, opId }, id);
      const other = m.functions.find((f) => f !== fn && f.output && same(f.output, o));
      if (other) once({ severity: 'warning', code: 'OUTPUT_SHARED', message: `${fn.name} would switch ${said(o)}, which also drives ${other.name}.`, opId }, id);
    }
  return out;
}

/**
 * The emitter's switching: tracks what is on, like the spindle. `to` the lines that switch from
 * what is on to what the segment wants (`dwelled`: a G4 came just before); `allOff` the lines
 * that leave every output off (at a tool change, and with `used` at the end).
 */
export function switcher(job: Job, comment: (s: string) => string) {
  let flood = false;
  let mist = false;
  const aux = new Set<number>();
  const used = { coolant: false, aux: new Set<number>() };
  const fmt = (n: number) => String(Math.round(n * 1000) / 1000);
  return {
    to(s: Segment, dwelled: boolean): string[] {
      const notes: string[] = [];
      const want = { m8: false, m7: false, aux: new Map<number, boolean>() };
      let wait = 0;
      const waits: [Out, number][] = [];
      for (const { id, fn } of wanted(job, s)) {
        const o = fn?.output;
        if (!o) notes.push(comment(fn ? `${fn.name}: not wired` : `${id}: not on this machine`));
        else {
          if (o.kind === 'aux') want.aux.set(o.p, want.aux.get(o.p) || o.sync);
          else want[o.kind] = true;
          waits.push([o, fn.wait]);
        }
      }
      const lines: string[] = [];
      if ((flood && !want.m8) || (mist && !want.m7)) {
        lines.push('M9');
        flood = mist = false;
      }
      for (const p of aux) if (!want.aux.has(p)) lines.push(`M65 P${p}`), aux.delete(p);
      const switched: Out[] = [];
      if (want.m8 && !flood) lines.push('M8'), (flood = true), switched.push({ kind: 'm8' });
      if (want.m7 && !mist) lines.push('M7'), (mist = true), switched.push({ kind: 'm7' });
      for (const [p, sync] of want.aux)
        if (!aux.has(p)) lines.push(`${sync ? 'M62' : 'M64'} P${p}`), aux.add(p), used.aux.add(p), switched.push({ kind: 'aux', p, sync });
      if (flood || mist) used.coolant = true;
      for (const [o, w] of waits) if (switched.some((x) => same(x, o))) wait = Math.max(wait, w);
      if (wait > 0) lines.push(`G4 P${fmt(wait)}`);
      // M64/M65 and M7/M8/M9 in step with the moves before: after a dwell, which waits for them
      if (lines.length && !dwelled) lines.unshift('G4 P0');
      return [...notes, ...lines];
    },
    allOff(atEnd: boolean): string[] {
      const lines: string[] = [];
      if (flood || mist || (atEnd && used.coolant)) lines.push('M9');
      for (const p of atEnd ? [...used.aux].sort((a, b) => a - b) : aux) lines.push(`M65 P${p}`);
      flood = mist = false;
      aux.clear();
      // after the moves before them, not ahead of them (M64/M65 act at once): a dwell waits for those
      return lines.length ? ['G4 P0', ...lines] : [];
    },
  };
}
