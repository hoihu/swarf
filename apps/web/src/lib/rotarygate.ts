/**
 * The part of the Run gate that only the connected controller can answer (docs/4th-axis-plan.md,
 * section 5, "At connect"): a program that turns the rotary runs only where `$I` said the axis
 * ([AXS:4:XYZA]), `$376` marks it rotary, and a travel limit (`$13n`), if any, takes the
 * program's angles. Whatever was not read is a refusal. Not part of `runnable()`, which cannot
 * see a controller; A is never homed and homing is not asked for.
 */
import { walk, type Job, type Program } from '@swarf/cam';

/** What the controller said at connect. */
export interface Controller {
  /** Axis letters from $I; null: not said. */
  axes: string | null;
  /** Settings from $$. */
  settings: ReadonlyMap<number, number>;
  /** Connected through ncSender, which does not pass $I or $$ on to swarf. */
  ncsender?: boolean;
}

export interface AxisProblem {
  code: 'ROTARY_NO_AXIS' | 'ROTARY_SETTING';
  message: string;
}

export function rotaryGate(job: Job, program: Program, c: Controller): AxisProblem | null {
  let most = -1;
  for (const { move } of walk(program)) if (move.type === 'rapid' && move.a !== undefined) most = Math.max(most, Math.abs(move.a));
  if (most < 0) return null;
  const L = job.machine.rotary?.letter ?? 'A';
  const no = (message: string): AxisProblem => ({ code: 'ROTARY_NO_AXIS', message });
  const bad = (message: string): AxisProblem => ({ code: 'ROTARY_SETTING', message });
  if (c.ncsender) return no(`This program turns ${L}. Through ncSender swarf cannot see whether the controller has that axis, so it does not run it from here: connect over USB or the WebSocket.`);
  const i = c.axes?.indexOf(L) ?? -1;
  if (!c.axes || i < 0) return no(`This program turns ${L}, but the controller ${c.axes ? `has the axes ${c.axes}, no ${L}` : 'did not say its axes ($I)'}. It needs a grblHAL build with ${L} as its fourth axis.`);
  const mask = c.settings.get(376);
  if (mask === undefined) return bad(`The controller's rotary axes ($376) were not read: ${L} may be taken for millimetres. Connect again; an older grblHAL without $376 is not run from here.`);
  if (!(mask & (1 << i))) return bad(`$376=${mask} does not mark ${L} as rotary: the controller would take its degrees for millimetres. Set bit ${i} ($376=${mask | (1 << i)}) and connect again.`);
  const travel = c.settings.get(130 + i) ?? 0;
  if (travel > 0 && travel < most) return bad(`$${130 + i}=${travel}: ${L}'s travel is shorter than the program's ${most}°. Set it to 0 (no limit) or at least ${Math.ceil(most)}, or keep the angles within it.`);
  return null;
}
