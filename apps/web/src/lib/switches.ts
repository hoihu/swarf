/**
 * What the Machine tab switches by hand (docs/design/output-mapping.md, "Stop and reset"): every
 * output off after Stop, and the line laser through the output its function is wired to. The
 * lines come only from the machine's outputs (M7, M8, M9, M64/M65 with a whole P), never from text.
 */
import type { Machine } from '@swarf/cam';
import type { Reply } from '@swarf/grbl';

/**
 * Sent after Stop's reset, whatever the build's reset does: M9, and M65 P n for every aux output a
 * function is wired to (the rotary clamp's too: released, as at the end of a program). An output
 * beyond the controller's known count cannot be on and is left out (it would be refused).
 */
export function stopLines(m: Machine): string[] {
  const n = m.controller.auxOutputs;
  const ps = new Set(m.functions.flatMap((f) => (f.output?.kind === 'aux' && (n === undefined || f.output.p < n) ? [f.output.p] : [])));
  return ['M9', ...[...ps].sort((a, b) => a - b).map((p) => `M65 P${p}`)];
}

const laserFn = (m: Machine) => m.functions.find((f) => f.id === 'laser');

/** Why the line laser cannot be switched (its function has no output), or null when it can. */
export function laserAsk(m: Machine): string | null {
  const fn = laserFn(m);
  return fn?.output ? null : `${fn?.name || 'Line laser'} has no output: wire it in Setup → Machine settings → Outputs (M8, M7 or an aux output).`;
}

/**
 * Switch the line laser through its function's output: M8 or M7 on and M9 off, or an aux output at
 * once (M64/M65, also when the program would synchronise it: by hand no move follows). Unwired:
 * throws, asking for an output, and sends nothing. Resolves to the status letter that shows it on
 * (F, M), or null for aux, which the status does not report.
 */
export async function switchLaser(m: Machine, on: boolean, request: (line: string) => Promise<Reply>): Promise<'F' | 'M' | null> {
  const o = laserFn(m)?.output;
  if (!o) throw new Error(laserAsk(m)!);
  const line = o.kind === 'aux' ? `${on ? 'M64' : 'M65'} P${o.p}` : on ? o.kind.toUpperCase() : 'M9';
  const r = await request(line);
  if (!r.ok) throw new Error(r.message ?? `The controller refused ${line}.`);
  return o.kind === 'aux' ? null : o.kind === 'm8' ? 'F' : 'M';
}
