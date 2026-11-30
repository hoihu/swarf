import type { Cutting } from '../feeds.ts';
import type { Job, Tool, Vec3 } from '../schema.ts';

/** What an operation's generator gets: the job, its tool, speeds and where the tool is now. */
export interface OpContext {
  job: Job;
  tool: Tool;
  cut: Cutting;
  /** Current tool position (end of the previous segment). */
  from: Vec3;
  /** Clearance for rapids, mm. */
  c: number;
  /** Mill: the top as the last mill_face of this setup left it (undefined: not faced yet, the stock top). */
  faced?: number | undefined;
  /** A lathe_turn finished by measuring: which of its two programs, and the Ø correction for the finish pass. */
  measure?: { part: 1 | 2; dx: number } | undefined;
}

/** Lathe: the radius and Z where rapids are always in the air (above the bar, in front of its face). */
export function latheSafe(job: Job): { x: number; z: number; r: number; front: number } {
  if (job.stock.kind !== 'bar') throw new Error('lathe operation on block stock');
  const r = job.stock.diameter / 2;
  const c = job.machine.clearance;
  return { x: r + c, z: job.stock.front + c, r, front: job.stock.front };
}

/** Mill: Z where rapids are always in the air (round stock: above its swing). */
export function millSafeZ(job: Job): number {
  if (job.stock.kind === 'bar') throw new Error('mill operation on bar stock');
  return (job.stock.kind === 'block' ? job.stock.top : job.stock.diameter / 2) + job.machine.clearance;
}

/**
 * A rotary job (round stock on a mill with a rotary), in work coordinates (X0 the bar's left end,
 * Y0 Z0 on the axis): what turns with A, each a cylinder along X from x0 to x1, and the height
 * at or above which A may turn (above the swing of both, plus the clearance). null: not one.
 */
export function rotaryOf(job: Job): { bar: Round; chuck: Round; clear: number } | null {
  const rot = job.machine.rotary;
  if (job.machine.kind !== 'mill' || job.stock.kind !== 'round' || !rot) return null;
  const len = job.stock.length;
  const bar = { x0: 0, x1: len, r: job.stock.diameter / 2 };
  const cr = rot.chuckDiameter / 2;
  const chuck = rot.chuckSide === 'left' ? { x0: -rot.chuckLength, x1: 0, r: cr } : { x0: len, x1: len + rot.chuckLength, r: cr };
  return { bar, chuck, clear: Math.max(bar.r, cr) + job.machine.clearance };
}

/** A cylinder lying along X. */
export interface Round {
  x0: number;
  x1: number;
  r: number;
}
