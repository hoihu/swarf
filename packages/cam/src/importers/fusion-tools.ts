/**
 * A Fusion 360 tool library (JSON, `{ "data": [ … ] }`; many vendors publish theirs this way) →
 * mill tools for swarf's library. Geometry only: the file's speeds and feeds are left behind,
 * swarf works them out from the material and the machine. A tool swarf cannot draw and check as
 * it is (holders, lathe tools, …) is skipped with the reason, and so
 * is one whose values do not fit the tool schema: nothing is rounded or clamped to make it fit.
 */
import { z } from 'zod';
import { LibraryTool } from '../jobfile.ts';
import { CamError } from '../program.ts';
import type { Tool } from '../schema.ts';

const num = z.number().finite().optional();
const FusionTool = z
  .object({
    type: z.string(),
    unit: z.string().optional(),
    description: z.string().optional(),
    vendor: z.string().optional(),
    'product-id': z.string().optional(),
    BMC: z.string().optional(),
    geometry: z.object({ DC: num, NOF: num, LCF: num, RE: num, SIG: num, TA: num, 'tip-diameter': num }).passthrough().optional(),
    'post-process': z.object({ number: num }).passthrough().optional(),
  })
  .passthrough();

const MM: Record<string, number> = { millimeters: 1, inches: 25.4 };

interface FusionImport {
  tools: LibraryTool[];
  skipped: { name: string; reason: string }[];
}

/** The tools of a Fusion 360 tool library file. Throws CamError when the file is not one; a bad tool is only skipped. */
export function importFusionTools(text: string): FusionImport {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new CamError('This is not a Fusion 360 tool library (it is not JSON).');
  }
  const data = v && typeof v === 'object' && !Array.isArray(v) ? (v as { data?: unknown }).data : undefined;
  if (!Array.isArray(data)) throw new CamError('This is not a Fusion 360 tool library (it has no "data" list of tools).');
  const out: FusionImport = { tools: [], skipped: [] };
  data.forEach((raw, i) => {
    const desc = raw && typeof raw === 'object' ? (raw as { description?: unknown }).description : undefined;
    const name = typeof desc === 'string' && desc.trim() ? desc.trim() : `tool ${i + 1}`;
    const r = toTool(raw);
    if (typeof r === 'string') out.skipped.push({ name, reason: r });
    else out.tools.push(r);
  });
  return out;
}

/** One Fusion tool → a library tool, or why not. */
function toTool(raw: unknown): LibraryTool | string {
  const p = FusionTool.safeParse(raw);
  if (!p.success) return `not a tool as Fusion writes one (${issue(p.error)})`;
  const f = p.data;
  const type = f.type.trim().toLowerCase();
  const kind = kindOf(type);
  if ('why' in kind) return kind.why;
  const scale = MM[f.unit ?? ''];
  if (!scale) return `unit "${f.unit ?? '(none)'}": swarf reads millimeters and inches`;
  const g = f.geometry ?? {};
  if (g.DC === undefined) return 'no diameter (DC)';
  const len = (x: number | undefined) => (x === undefined ? undefined : Math.round(x * scale * 1e4) / 1e4);
  const tool: Partial<Tool> = {
    id: f['post-process']?.number && f['post-process'].number >= 1 ? f['post-process'].number : 1,
    name: nameOf(f.description, f.vendor, f['product-id'], `${f.type} Ø${len(g.DC)}`),
    type: kind.type,
    diameter: len(g.DC),
    flutes: g.NOF,
    fluteLength: len(g.LCF),
  };
  // ball, bull nose, a flat end mill with RE: an end mill with corners that radius (a ball: half its Ø when RE is not given)
  const re = type === 'ball end mill' ? (g.RE ?? g.DC / 2) : g.RE;
  if (type === 'bull nose end mill' && !re) return 'no corner radius (RE)';
  if (kind.type === 'endmill' && re) tool.cornerRadius = len(re);
  if (type === 'spot drill') Object.assign(tool, { angle: g.SIG ?? 90, tipDiameter: 0 });
  if (type === 'chamfer mill') {
    if (g.TA === undefined) return 'no taper angle (TA)';
    Object.assign(tool, { angle: 2 * g.TA, tipDiameter: len(g['tip-diameter']) ?? 0 });
  }
  // Not carbide, or not said: HSS, the slower speeds.
  tool.toolMaterial = f.BMC?.trim().toLowerCase() === 'carbide' ? 'carbide' : 'hss';
  for (const k of Object.keys(tool) as (keyof Tool)[]) if (tool[k] === undefined) delete tool[k];
  const t = LibraryTool.safeParse({ kind: 'mill', tool });
  return t.success ? t.data : `does not fit swarf's tool (${issue(t.error)})`;
}

function kindOf(type: string): { type: Tool['type'] } | { why: string } {
  if (type === 'flat end mill' || type === 'ball end mill' || type === 'bull nose end mill') return { type: 'endmill' };
  if (type === 'drill') return { type: 'drill' };
  if (type === 'spot drill' || type === 'chamfer mill') return { type: 'chamfer' };
  if (type === 'holder') return { why: 'a holder, not a cutter (give the holder on the tool in swarf)' };
  if (type === 'probe') return { why: 'a probe, not a cutter' };
  if (/^turning|^boring bar/.test(type)) return { why: `${type}: a lathe tool, only mill tools are imported` };
  return { why: `${type}: swarf has no tool of this kind for the mill` };
}

/** Description, vendor and product id, each only when the name does not have it yet. */
function nameOf(desc: string | undefined, vendor: string | undefined, id: string | undefined, fallback: string): string {
  let name = '';
  for (const part of [desc, vendor, id]) {
    const s = part?.trim();
    if (s && !name.toLowerCase().includes(s.toLowerCase())) name = name ? `${name} ${s}` : s;
  }
  return name || fallback;
}

function issue(e: z.ZodError): string {
  const i = e.issues[0];
  return i ? `${i.path.join('.') || 'tool'}: ${i.message}` : 'it does not fit';
}
