/**
 * The controller's own settings, read back to compare with the machine profile: `$$` (settings)
 * and `$I` (build info). Only reads: nothing here sends `$x=`, `$RST` or anything else that
 * changes the controller.
 */
import type { Streamer } from './streamer.ts';

/** What the controller says about itself. */
export interface ControllerReadout {
  /** `$$` as numbers by setting ($110=8000.000 is 110 → 8000). */
  settings: ReadonlyMap<number, number>;
  /** The axis letters from `$I` ([AXS:4:XYZA]); null when it did not say. */
  axes: string | null;
  /** [VER:..] */
  version?: string;
  /** When it was read, if older than now (ncSender reads at connect). */
  readAt?: string;
}

/** One `$$` line: `$110=8000.000` → [110, 8000]; anything else null. */
export function settingLine(line: string): [number, number] | null {
  const m = /^\$(\d+)=(-?\d+(?:\.\d+)?)$/.exec(line.trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** A whole `$$` answer. */
export function parseSettings(text: string): Map<number, number> {
  return new Map(text.split(/\r?\n/).map(settingLine).filter((s) => s !== null));
}

/** One `$I` line: [AXS:4:XYZA] → XYZA. */
export const axesLine = (line: string): string | undefined => /^\[AXS:\d+:([A-Z]+)\]$/.exec(line.trim())?.[1];

/** A whole `$I` answer: version, the OPT fields and the axis letters. */
export function parseBuildInfo(text: string): { version?: string; options?: string[]; axes?: string } {
  const out: { version?: string; options?: string[]; axes?: string } = {};
  for (const l of text.split(/\r?\n/).map((x) => x.trim())) {
    const ver = /^\[VER:(.*)\]$/.exec(l);
    if (ver) out.version = ver[1]!;
    const opt = /^\[OPT:(.*)\]$/.exec(l);
    if (opt) out.options = opt[1]!.split(',');
    const axes = axesLine(l);
    if (axes) out.axes = axes;
  }
  return out;
}

/** Asks the controller `$I`, then `$$`, and nothing else; the Streamer keeps what they answer. */
export async function readController(s: Pick<Streamer, 'request' | 'axes' | 'settings'>): Promise<ControllerReadout> {
  for (const q of ['$I', '$$'] as const) {
    const r = await s.request(q);
    if (!r.ok) throw new Error(`The controller did not answer ${q}: ${r.message ?? 'no reason given'}`);
  }
  return { settings: new Map(s.settings), axes: s.axes };
}
