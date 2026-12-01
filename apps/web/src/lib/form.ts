/**
 * Forms from the job schema: each operation type's (and the tool's) JSON schema becomes a list
 * of fields. Labels and units live here; validation stays with zod.
 */
import { z } from 'zod';
import { Machine, Operation, Tool, type Job, type MachineKind, type OpType, type Stock } from '@swarf/cam';

export interface Field {
  key: string;
  label: string;
  kind: 'number' | 'integer' | 'text' | 'select' | 'checkbox' | 'rows' | 'tool' | 'shape';
  /** rows: the number columns of each row, and which must be filled. */
  columns?: { key: string; label: string; required: boolean }[];
  required: boolean;
  options?: string[];
  unit?: string;
  help?: string;
  default?: unknown;
}

type Json = Record<string, unknown>;

const LABELS: Record<string, [string, string?]> = {
  tool: ['Tool'],
  text: ['Text'],
  height: ['Letter height', 'mm'],
  spacing: ['Letter spacing'],
  tipClear: ['Point below the chamfer', 'mm'],
  tipDiameter: ['Flat at the tip', 'mm'],
  angle: ['Angle', '°'],
  hand: ['Hand'],
  passes: ['Passes'],
  x0: ['From X', 'mm'],
  y0: ['From Y', 'mm'],
  x1: ['To X', 'mm'],
  y1: ['To Y', 'mm'],
  label: ['Name'],
  rpm: ['Spindle', 'rpm'],
  feed: ['Feed', 'mm/min'],
  z: ['Z', 'mm'],
  fromZ: ['Material face now at Z', 'mm'],
  stepDown: ['Step down', 'mm'],
  stepover: ['Stepover', '× Ø'],
  fromDiameter: ['Material Ø now', 'mm'],
  diameter: ['Diameter', 'mm'],
  toDiameter: ['Stop at Ø', 'mm'],
  zEnd: ['To Z (shoulder)', 'mm'],
  zStart: ['From Z', 'mm'],
  doc: ['Depth per pass', 'mm'],
  finish: ['Finishing allowance', 'mm'],
  size: ['Size', 'mm'],
  width: ['Width', 'mm'],
  peck: ['Peck', 'mm'],
  depth: ['Depth', 'mm'],
  x: ['X', 'mm'],
  y: ['Y', 'mm'],
  w: ['Width (X)', 'mm'],
  h: ['Height (Y)', 'mm'],
  cx: ['Centre X', 'mm'],
  cy: ['Centre Y', 'mm'],
  zBottom: ['Bottom Z', 'mm'],
  zTop: ['Top Z', 'mm'],
  follow: ['Follow the measured top', ''],
  side: ['Side'],
  points: ['Points'],
  entry: ['Entry'],
  direction: ['Cutting direction'],
  strategy: ['Strategy'],
  load: ['Bite (adaptive)', '× Ø'],
  pitch: ['Pitch', 'mm'],
  firstCut: ['First pass depth', 'mm'],
  springPasses: ['Spring passes'],
  infeed: ['Infeed'],
  internal: ['Internal tool'],
  tabs: ['Tabs'],
  shape: ['Drawing'],
  tabWidth: ['Tab width', 'mm'],
  tabHeight: ['Tab height', 'mm'],
  // machine
  kind: ['Machine'],
  minRpm: ['Spindle min', 'rpm'],
  maxRpm: ['Spindle max', 'rpm'],
  maxFeed: ['Max feed', 'mm/min'],
  rapidRate: ['Rapid rate', 'mm/min'],
  xMode: ['X in G-code as'],
  spindleSync: ['Spindle sync (G33 threading)'],
  chuckDiameter: ['Chuck Ø', 'mm'],
  chuckMaxRpm: ['Chuck max speed', 'rpm'],
  clearance: ['Clearance', 'mm'],
  accel: ['Acceleration', 'mm/s²'],
  junctionDeviation: ['Junction deviation', 'mm'],
  arcTolerance: ['Arc fitting tolerance (0 = lines only)', 'mm'],
  rampAngle: ['Ramp angle', '°'],
  noseRadius: ['Nose radius', 'mm'],
  // tools
  id: ['Number'],
  name: ['Name'],
  type: ['Type'],
  edgeLength: ['Cutting edge length', 'mm'],
  fluteLength: ['Flute length', 'mm'],
  flutes: ['Flutes'],
  centerCutting: ['Centre cutting'],
  toolMaterial: ['Tool material'],
  vc: ['Cutting speed', 'm/min'],
  chipload: ['Chip load', 'mm/tooth'],
  feedPerRev: ['Feed per rev', 'mm'],
  maxDoc: ['Max depth per pass', 'mm'],
};

const COLUMN_LABELS: Record<string, string> = { d: 'Ø', z: 'Z', x: 'X', y: 'Y', c: 'Chamfer', r: 'Radius' };

function fields(schema: Json, skip: string[]): Field[] {
  const props = (schema.properties ?? {}) as Record<string, Json>;
  const required = new Set((schema.required as string[] | undefined) ?? []);
  const out: Field[] = [];
  for (const [key, p] of Object.entries(props)) {
    if (skip.includes(key)) continue;
    const [label, unit] = LABELS[key] ?? [key];
    const base = { key, label, required: required.has(key), ...(unit ? { unit } : {}), ...(typeof p.description === 'string' ? { help: p.description } : {}), ...('default' in p ? { default: p.default } : {}) };
    if (key === 'tool') out.push({ ...base, kind: 'tool' });
    else if (key === 'shape') out.push({ ...base, kind: 'shape' });
    else if (Array.isArray(p.enum)) out.push({ ...base, kind: 'select', options: p.enum as string[] });
    else if (p.type === 'array') {
      const items = (p.items ?? {}) as Json;
      const req = new Set((items.required as string[] | undefined) ?? []);
      const columns = Object.keys((items.properties ?? {}) as Json).map((k) => ({ key: k, label: COLUMN_LABELS[k] ?? k.toUpperCase(), required: req.has(k) }));
      out.push({ ...base, kind: 'rows', columns });
    }
    else if (p.type === 'boolean') out.push({ ...base, kind: 'checkbox' });
    else if (p.type === 'integer') out.push({ ...base, kind: 'integer' });
    else if (p.type === 'number') out.push({ ...base, kind: 'number' });
    else out.push({ ...base, kind: 'text' });
  }
  // required first, then the optional overrides
  return [...out.filter((f) => f.required || f.default !== undefined), ...out.filter((f) => !f.required && f.default === undefined)];
}

const opSchema = z.toJSONSchema(Operation, { io: 'input', unrepresentable: 'any' }) as Json;
const variants = ((opSchema.oneOf ?? opSchema.anyOf) as Json[]) ?? [];

export function opFields(type: OpType): Field[] {
  const v = variants.find((x) => ((x.properties as Record<string, Json>).type as Json).const === type);
  return v ? fields(v, ['type', 'id', 'circles', 'pattern', 'a', 'around']) : []; // circles, pattern, angles: set by the assistant, kept as they are
}

const HOLDER_HELP = 'Optional: the collet nut or chuck, its length from the end of the flutes up to the spindle nose. Checked against clamps and the material.';
const toolFields: Field[] = [
  ...fields(z.toJSONSchema(Tool, { io: 'input', unrepresentable: 'any' }) as Json, ['offset', 'holder']),
  { key: 'holderDiameter', label: 'Holder Ø', unit: 'mm', kind: 'number', required: false, help: HOLDER_HELP },
  { key: 'holderLength', label: 'Holder length', unit: 'mm', kind: 'number', required: false },
];
const MILL_ONLY = ['holderDiameter', 'holderLength'];

/** A tool as the form shows it (the holder as two numbers), and the form's value back as a tool (to parse). */
export function toolValue(t: Record<string, unknown>): Record<string, unknown> {
  const { holder, ...rest } = t as { holder?: { diameter: number; length: number } };
  return holder ? { ...rest, holderDiameter: holder.diameter, holderLength: holder.length } : rest;
}
export function toolFrom(value: Record<string, unknown>): Record<string, unknown> {
  const { holderDiameter: diameter, holderLength: length, ...rest } = value;
  return diameter !== undefined || length !== undefined ? { ...rest, holder: { diameter, length } } : rest;
}

/** Tool fields that mean nothing for a type of tool. */
const NOT_FOR: Record<string, string[]> = {
  turning: ['width', 'flutes', 'centerCutting', 'chipload', 'angle', 'tipDiameter', ...MILL_ONLY],
  boring: ['width', 'flutes', 'centerCutting', 'chipload', 'angle', 'tipDiameter', ...MILL_ONLY],
  grooving: ['diameter', 'internal', 'noseRadius', 'flutes', 'centerCutting', 'chipload', 'fluteLength', 'angle', 'tipDiameter', ...MILL_ONLY],
  threading: ['width', 'noseRadius', 'flutes', 'centerCutting', 'chipload', 'feedPerRev', 'maxDoc', 'angle', 'tipDiameter', ...MILL_ONLY],
  drill: ['internal', 'width', 'noseRadius', 'edgeLength', 'flutes', 'centerCutting', 'chipload', 'maxDoc', 'angle', 'tipDiameter'],
  endmill: ['internal', 'width', 'noseRadius', 'edgeLength', 'feedPerRev', 'angle', 'tipDiameter'],
  chamfer: ['internal', 'width', 'noseRadius', 'edgeLength', 'feedPerRev', 'centerCutting'],
  threadmill: ['internal', 'width', 'noseRadius', 'edgeLength', 'feedPerRev', 'centerCutting', 'angle', 'tipDiameter'],
};

/** The fields for one tool: those its type uses, and any it has a value for anyway. */
export function toolFieldsFor(tool: Record<string, unknown>): Field[] {
  const skip = NOT_FOR[tool.type as string] ?? [];
  return toolFields.filter((f) => !skip.includes(f.key) || tool[f.key] !== undefined);
}

const AXES = [['min', 'x'], ['max', 'x'], ['min', 'y'], ['max', 'y'], ['min', 'z'], ['max', 'z']] as const;
const travelKey = (end: string, axis: string) => `${end}${axis.toUpperCase()}`;

/** A rotary field's key in the form: `rotary.letter`; travel and tailstock as two numbers each (`rotary.travelMin`). */
const rotaryKey = (k: string, sub?: string) => `rotary.${k}${sub ? sub[0]!.toUpperCase() + sub.slice(1) : ''}`;

/** zod issues keyed by their top-level field (the envelope's by its travel field, the rotary's by its own). */
export function issuesByField(e: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const i of e.issues) {
    const [p0, p1, p2] = i.path.map(String);
    const k = p0 === 'envelope' ? travelKey(p1!, p2!)
      : p0 === 'holder' && p1 ? `holder${p1[0]!.toUpperCase()}${p1.slice(1)}`
      : p0 === 'rotary' && p1 ? rotaryKey(p1, p2 ?? (p1 === 'travel' ? 'min' : p1 === 'tailstock' ? 'diameter' : undefined))
      : (p0 ?? '_');
    out[k] ??= i.message;
  }
  return out;
}

const machineSchema = z.toJSONSchema(Machine, { io: 'input', unrepresentable: 'any' }) as Json;

const ROTARY_LABELS: Record<string, [string, string?]> = {
  letter: ['Rotary axis letter'],
  along: ['Rotary along'],
  chuckSide: ['Rotary chuck on the'],
  positive: ['Positive turn moves the top to the'],
  chuckDiameter: ['Rotary chuck Ø', 'mm'],
  chuckLength: ['Rotary chuck length (from the jaw face)', 'mm'],
  maxRate: ['Rotary max rate', '°/min'],
  accel: ['Rotary acceleration', '°/s²'],
  holding: ['Rotary held by'],
  approach: ['Index approach'],
  travelMin: ['Rotary travel min (empty: endless)', '°'],
  travelMax: ['Rotary travel max (empty: endless)', '°'],
  tailstockDiameter: ['Tailstock Ø (if fitted)', 'mm'],
  tailstockLength: ['Tailstock length', 'mm'],
};
const ROTARY_HELP = 'A rotary chuck on its own driver output (grblHAL with 4 axes), its axis along X. Not a roller rotary wired to the Y motor. Kept with the machine; no operation uses it yet.';
const rotarySchema = (machineSchema.properties as Record<string, Json>).rotary!;
const optionalNumber = (sub: string): Field => ({ key: `rotary.${sub}`, label: ROTARY_LABELS[sub]![0], unit: ROTARY_LABELS[sub]![1], kind: 'number', required: false });
const rotaryFields: Field[] = [
  ...fields(rotarySchema, ['travel', 'tailstock']).map((f) => {
    const [label, unit] = ROTARY_LABELS[f.key] ?? [f.key];
    return { ...f, key: rotaryKey(f.key), label, unit, ...(f.key === 'positive' ? { help: 'Before the first run: jog A +10°, the top must move as set here.' } : {}) };
  }),
  ...['travelMin', 'travelMax', 'tailstockDiameter', 'tailstockLength'].map(optionalNumber),
];

/** Machine settings, the travel envelope as six numbers (lathe: X as a diameter, no Y); the mill's rotary fields when it is switched on in `value`. */
export function machineFields(kind: MachineKind, value?: Record<string, unknown>): Field[] {
  const latheOnly = ['xMode', 'spindleSync', 'chuckDiameter', 'chuckMaxRpm'];
  const travel = AXES.filter(([, a]) => kind === 'mill' || a !== 'y').map(([end, a]): Field => ({
    key: travelKey(end, a), label: `Travel ${a.toUpperCase()} ${end}${kind === 'lathe' && a === 'x' ? ' (Ø)' : ''}`, kind: 'number', unit: 'mm', required: true,
  }));
  const rotary: Field[] = kind === 'mill' ? [{ key: 'rotary', label: 'Rotary (4th axis)', kind: 'checkbox', required: true, help: ROTARY_HELP }, ...(value?.rotary ? rotaryFields : [])] : [];
  const nose: Field[] = kind === 'mill' ? [{ key: 'spindleNose', label: 'Spindle nose Ø', unit: 'mm', kind: 'number', required: false, help: 'Optional: checked above each tool (or its holder) against clamps and the material.' }] : [];
  return [...fields(machineSchema, ['kind', 'envelope', 'rotary', 'spindleNose', ...(kind === 'mill' ? latheOnly : [])]).map((f) => ({ ...f, required: true })), ...nose, ...travel, ...rotary];
}

/** The machine as the form shows it. */
export function machineValue(m: Machine): Record<string, unknown> {
  const { envelope, rotary, ...rest } = m;
  const out: Record<string, unknown> = { ...rest, spindleNose: m.spindleNose?.diameter };
  for (const [end, a] of AXES) out[travelKey(end, a)] = envelope[end][a] * (m.kind === 'lathe' && a === 'x' ? 2 : 1);
  if (rotary) {
    out.rotary = true;
    for (const [k, v] of Object.entries(rotary)) {
      if (typeof v === 'object') for (const [sub, n] of Object.entries(v)) out[rotaryKey(k, sub)] = n;
      else if (k !== 'travel') out[rotaryKey(k)] = v;
    }
  }
  return out;
}

/** The form's value back as a machine (to parse); lathe X back to a radius, lathe Y kept. */
export function machineFrom(value: Record<string, unknown>, was: Machine): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...value, kind: was.kind, spindleNose: value.spindleNose === undefined ? undefined : { diameter: value.spindleNose } };
  const envelope = { min: { ...was.envelope.min }, max: { ...was.envelope.max } } as Record<string, Record<string, unknown>>;
  for (const [end, a] of AXES) {
    const k = travelKey(end, a);
    const v = rest[k];
    delete rest[k];
    if (was.kind === 'lathe' && a === 'y') continue;
    // a cleared field stays empty, so the parse says so
    envelope[end]![a] = was.kind === 'lathe' && a === 'x' && typeof v === 'number' ? v / 2 : v;
  }
  const on = rest.rotary === true && was.kind === 'mill';
  const r: Record<string, unknown> = {};
  for (const k of Object.keys(rest)) {
    if (k.startsWith('rotary.')) r[k.slice(7)] = rest[k];
    if (k.startsWith('rotary')) delete rest[k];
  }
  if (!on) return { ...rest, envelope };
  // two numbers each: none typed is endless travel / no tailstock; one typed alone is refused by the parse
  const { travelMin: min, travelMax: max, tailstockDiameter: diameter, tailstockLength: length, ...plain } = r;
  const travel = min !== undefined || max !== undefined ? { travel: { min, max } } : {};
  const tailstock = diameter !== undefined || length !== undefined ? { tailstock: { diameter, length } } : {};
  return { ...rest, envelope, rotary: { ...plain, ...travel, ...tailstock } };
}

/** The stock kinds the form offers to choose between: block or round on a mill with a rotary (or with round stock left on it); none to choose otherwise. */
export function stockKinds(job: Job): Stock['kind'][] {
  return job.machine.kind === 'mill' && (job.machine.rotary || job.stock.kind === 'round') ? ['block', 'round'] : [];
}

/** The stock as the other kind, of about the same size (a block's length and its smaller side; a bar's length and diameter). */
export function switchStock(stock: Stock, kind: 'block' | 'round'): Stock {
  if (stock.kind === kind) return stock;
  if (stock.kind === 'round') return { kind: 'block', x: stock.length, y: stock.diameter, z: stock.diameter, top: 0 };
  if (stock.kind === 'block') return { kind: 'round', diameter: Math.min(stock.y, stock.z), length: stock.x };
  return stock;
}
