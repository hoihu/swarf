/**
 * A drawing file → a Shape for the job: DXF or SVG by content, placed on the stock so it fits
 * (kept where it is if it already lies on the stock, else moved to a 5 mm margin).
 */
import { bbox, type Pt } from '../geom2d.ts';
import type { Job, Shape } from '../schema.ts';
import { importDxf } from './dxf.ts';
import { importSvg } from './svg.ts';

export function importDrawing(name: string, text: string, job: Job): { shape: Shape; notes: string[] } {
  const svg = /<svg[\s>]/i.test(text.slice(0, 4000)) || /\.svg$/i.test(name);
  const r = svg ? importSvg(text) : importDxf(text);
  if (!r.paths.length) throw new Error(`${name}: no lines, arcs or curves found${r.notes.length ? ` (${r.notes.join('; ')})` : ''}.`);
  const notes = [...r.notes];
  if (!svg) notes.unshift(`Units: ${r.units}.`);
  const b = bbox(r.paths.map((p) => p.pts))!;
  const stock = job.stock.kind === 'block' ? job.stock : null;
  const fits = stock ? b.minX >= 0 && b.minY >= 0 && b.maxX <= stock.x && b.maxY <= stock.y : true;
  const at = fits ? { x: 0, y: 0 } : { x: 5 - b.minX, y: 5 - b.minY };
  if (!fits) notes.push(`Placed with its corner 5 mm in from the stock corner (moved by X${at.x.toFixed(2)} Y${at.y.toFixed(2)}).`);
  if (stock && (b.maxX - b.minX > stock.x || b.maxY - b.minY > stock.y)) notes.push(`The drawing (${(b.maxX - b.minX).toFixed(1)} × ${(b.maxY - b.minY).toFixed(1)} mm) is larger than the stock.`);
  const used = new Set(job.shapes.map((s) => s.id));
  let n = 1;
  while (used.has(`s${n}`)) n++;
  const circles = r.paths.flatMap((p) => (p.closed ? (circleOf(p.pts) ?? []) : []));
  return { shape: { id: `s${n}`, name, paths: r.paths, circles, at }, notes };
}

/** How far a corner or the middle of a side may be off the fitted circle for a path to count as one, mm (the importers' chords are within 0.005). */
const CIRCLE_TOL = 0.01;

/** The circle a closed path is (least-squares fit, then every corner and side midpoint within CIRCLE_TOL), or null. A polygon with its corners on a circle is not one. */
function circleOf(pts: Pt[]): { x: number; y: number; d: number } | null {
  if (pts.length < 8) return null;
  // x² + y² + a x + b y + c = 0, normal equations solved by Cramer's rule
  let [sxx, sxy, syy, sx, sy, sxz, syz, sz] = [0, 0, 0, 0, 0, 0, 0, 0];
  for (const [x, y] of pts) {
    const z = -(x * x + y * y);
    [sxx, sxy, syy, sx, sy, sxz, syz, sz] = [sxx + x * x, sxy + x * y, syy + y * y, sx + x, sy + y, sxz + x * z, syz + y * z, sz + z];
  }
  const n = pts.length;
  const det3 = (m: number[]) => m[0]! * (m[4]! * m[8]! - m[5]! * m[7]!) - m[1]! * (m[3]! * m[8]! - m[5]! * m[6]!) + m[2]! * (m[3]! * m[7]! - m[4]! * m[6]!);
  const D = det3([sxx, sxy, sx, sxy, syy, sy, sx, sy, n]);
  if (Math.abs(D) < 1e-12) return null;
  const a = det3([sxz, sxy, sx, syz, syy, sy, sz, sy, n]) / D;
  const b = det3([sxx, sxz, sx, sxy, syz, sy, sx, sz, n]) / D;
  const c = det3([sxx, sxy, sxz, sxy, syy, syz, sx, sy, sz]) / D;
  const [x, y] = [-a / 2, -b / 2];
  const r = Math.sqrt(x * x + y * y - c);
  if (!Number.isFinite(r) || r <= CIRCLE_TOL) return null;
  const off = (p: Pt) => Math.abs(Math.hypot(p[0] - x, p[1] - y) - r) > CIRCLE_TOL;
  for (let i = 0; i < n; i++) {
    const [p, q] = [pts[i]!, pts[(i + 1) % n]!];
    if (off(p) || off([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2])) return null;
  }
  return { x, y, d: 2 * r };
}

/** Circles grouped by diameter, rounded to 0.01 mm, the commonest first, then the smaller: "8 × Ø5.5, 2 × Ø8". */
export function circleGroups(circles: { d: number }[]): string {
  const n = new Map<number, number>();
  for (const c of circles) {
    const d = Math.round(c.d * 100) / 100;
    n.set(d, (n.get(d) ?? 0) + 1);
  }
  return [...n].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([d, k]) => `${k} × Ø${d}`).join(', ');
}
