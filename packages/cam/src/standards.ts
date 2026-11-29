/**
 * ISO metric threads by name: "M8" is the coarse pitch (ISO 261 / ISO 262), "M8x1" a fine one.
 * Only ISO metric coarse and fine; a thread outside the table is cut by typing its pitch.
 */

/** Coarse pitch by nominal diameter (ISO 261, first and second choice). */
const COARSE: Record<string, number> = {
  1: 0.25, 1.2: 0.25, 1.6: 0.35, 2: 0.4, 2.5: 0.45, 3: 0.5, 4: 0.7, 5: 0.8, 6: 1, 8: 1.25, 10: 1.5, 12: 1.75,
  14: 2, 16: 2, 18: 2.5, 20: 2.5, 22: 2.5, 24: 3, 27: 3, 30: 3.5, 33: 3.5, 36: 4,
};

/** Fine pitches by nominal diameter (ISO 262 from M8; M3–M6 from ISO 261). */
const FINE: Record<string, number[]> = {
  3: [0.35], 4: [0.5], 5: [0.5], 6: [0.75], 8: [1], 10: [1.25, 1], 12: [1.5, 1.25], 14: [1.5], 16: [1.5],
  18: [2, 1.5], 20: [2, 1.5], 22: [2, 1.5], 24: [2], 27: [2], 30: [2], 33: [2], 36: [3],
};

/** "M8" or "M8x1" (also "M8×1"): nominal diameter and pitch, or undefined if not in the table. */
export function metricThread(name: string): { diameter: number; pitch: number } | undefined {
  const m = /^M(\d+(?:\.\d+)?)(?:\s*[x×]\s*(\d+(?:\.\d+)?))?$/i.exec(name.trim());
  if (!m) return undefined;
  const diameter = Number(m[1]);
  const coarse = COARSE[diameter];
  if (coarse === undefined) return undefined;
  if (m[2] === undefined) return { diameter, pitch: coarse };
  const pitch = Number(m[2]);
  return pitch === coarse || FINE[diameter]?.includes(pitch) ? { diameter, pitch } : undefined;
}

type Thread = { type: 'lathe_thread'; standard?: string | undefined; diameter?: number | undefined; pitch?: number | undefined };

/**
 * A lathe_thread with its diameter and pitch filled from its standard where they were not typed
 * (a typed value wins), and what the table says where a typed value contradicts it.
 */
export function fillThread<T extends Thread>(op: T): { op: T & { diameter: number; pitch: number }; contradicts?: string } {
  const s = op.standard === undefined ? undefined : metricThread(op.standard);
  const diameter = op.diameter ?? s?.diameter ?? NaN;
  const pitch = op.pitch ?? s?.pitch ?? NaN;
  const filled = { ...op, diameter, pitch };
  if (!s || (diameter === s.diameter && pitch === s.pitch)) return { op: filled };
  return { op: filled, contradicts: `${op.standard} is Ø${s.diameter} with pitch ${s.pitch}; this thread is typed Ø${diameter} with pitch ${pitch}, and is cut as typed.` };
}
