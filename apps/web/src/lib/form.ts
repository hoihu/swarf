/**
 * Forms from the job schema: each operation type's (and the tool's) JSON schema becomes a list
 * of fields. Labels and units live here; validation stays with zod.
 */
import { z } from 'zod';
import { Machine, Operation, Tool, listTemplates, toolOf, type Job, type MachineKind, type MachineTemplate, type OpType, type Stock } from '@swarf/cam';

export interface Field {
  key: string;
  label: string;
  kind: 'number' | 'integer' | 'text' | 'select' | 'checkbox' | 'rows' | 'tool' | 'shape' | 'choice';
  /** rows: the number columns of each row, and which must be filled. */
  columns?: { key: string; label: string; required: boolean }[];
  required: boolean;
  options?: string[];
  unit?: string;
  help?: string;
  default?: unknown;
  /** choice: the entries (a label and the value it writes; undefined removes the key) and which is the value now. */
  choices?: { label: string; value: unknown }[];
  chosen?: number;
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
  rest: ['Rest only (cut what earlier ops left)', ''],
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
  cornerRadius: ['Corner radius (½ Ø: ball)', 'mm'],
  // tools
  id: ['Number'],
  name: ['Name'],
  type: ['Type'],
  edgeLength: ['Cutting edge length', 'mm'],
  fluteLength: ['Flute length', 'mm'],
  stickOut: ['Stick-out', 'mm'],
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

/** An operation's fields; its outputs offered with "as the tool" first. */
export function opFields(type: OpType, job: Job, value: Record<string, unknown>): Field[] {
  const v = variants.find((x) => ((x.properties as Record<string, Json>).type as Json).const === type);
  const tool = toolOf(job, value.tool as number);
  // circles, pattern, angles: set by the assistant, kept as they are
  return v ? [...fields(v, ['type', 'id', 'circles', 'pattern', 'a', 'around', 'functions']), outputsField(job.machine, value.functions as string[] | undefined, tool ?? {})] : [];
}

const HOLDER_HELP = 'Optional: the collet nut or chuck, its length from the end of the flutes up to the spindle nose. Checked against clamps and the material.';
const toolFields: Field[] = [
  ...fields(z.toJSONSchema(Tool, { io: 'input', unrepresentable: 'any' }) as Json, ['offset', 'holder', 'functions']),
  { key: 'holderDiameter', label: 'Holder Ø', unit: 'mm', kind: 'number', required: false, help: HOLDER_HELP },
  { key: 'holderLength', label: 'Holder length', unit: 'mm', kind: 'number', required: false },
];
const MILL_ONLY = ['holderDiameter', 'holderLength', 'stickOut'];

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
  turning: ['width', 'flutes', 'centerCutting', 'chipload', 'angle', 'tipDiameter', 'cornerRadius', ...MILL_ONLY],
  boring: ['width', 'flutes', 'centerCutting', 'chipload', 'angle', 'tipDiameter', 'cornerRadius', ...MILL_ONLY],
  grooving: ['diameter', 'internal', 'noseRadius', 'flutes', 'centerCutting', 'chipload', 'fluteLength', 'angle', 'tipDiameter', 'cornerRadius', ...MILL_ONLY],
  threading: ['width', 'noseRadius', 'flutes', 'centerCutting', 'chipload', 'feedPerRev', 'maxDoc', 'angle', 'tipDiameter', 'cornerRadius', ...MILL_ONLY],
  drill: ['internal', 'width', 'noseRadius', 'edgeLength', 'flutes', 'centerCutting', 'chipload', 'maxDoc', 'angle', 'tipDiameter', 'cornerRadius'],
  endmill: ['internal', 'width', 'noseRadius', 'edgeLength', 'feedPerRev', 'angle', 'tipDiameter'],
  chamfer: ['internal', 'width', 'noseRadius', 'edgeLength', 'feedPerRev', 'centerCutting', 'cornerRadius'],
  threadmill: ['internal', 'width', 'noseRadius', 'edgeLength', 'feedPerRev', 'centerCutting', 'angle', 'tipDiameter', 'cornerRadius'],
};

/** The fields for one tool: those its type uses, and any it has a value for anyway; its outputs from the machine's functions. */
export function toolFieldsFor(tool: Record<string, unknown>, machine: Machine): Field[] {
  const skip = NOT_FOR[tool.type as string] ?? [];
  return [...toolFields.filter((f) => !skip.includes(f.key) || tool[f.key] !== undefined), outputsField(machine, tool.functions as string[] | undefined)];
}

// ---- outputs (docs/design/output-mapping.md): tools and operations name functions, only the machine wires them

type Fn = Machine['functions'][number];
type Out = NonNullable<Fn['output']>;
/** Switched by the emitter's indexes only: never on a tool or an operation. */
const CLAMP = 'rotary_clamp';
const BUILT_IN = ['flood', 'mist', 'air', 'vacuum', 'laser', CLAMP];
/** The combinations the design names, offered when the machine has both. */
const PAIRS = [['flood', 'air'], ['air', 'vacuum']];
const setKey = (ids?: readonly string[]) => (ids === undefined ? '' : [...ids].sort().join('+') || '-');

/** Function ids as the user reads them ("Flood + Air blast (not wired)"); none is `none`. */
function namesOf(m: Machine, ids: readonly string[], none = 'Off'): string {
  if (!ids.length) return none;
  return ids.map((id) => {
    const f = m.functions.find((x) => x.id === id);
    return f ? `${f.name}${f.output ? '' : ' (not wired)'}` : `${id} (not on this machine)`;
  }).join(' + ');
}

/** The Outputs dropdown: for an operation (`tool` given) "as the tool" first; then Off, each function, the pairs; the value now if none of those. */
function outputsField(m: Machine, now: string[] | undefined, tool?: { functions?: string[] }): Field {
  const ids = m.functions.map((f) => f.id).filter((id) => id !== CLAMP);
  const sets = [[], ...ids.map((id) => [id]), ...PAIRS.filter((p) => p.every((id) => ids.includes(id)))];
  // on a tool, absent and [] are both dry
  const value = (s: string[]) => (tool || s.length ? s : undefined);
  const choices = [
    ...(tool ? [{ label: `as the tool: ${namesOf(m, tool.functions ?? [])}`, value: undefined }] : []),
    ...sets.map((s) => ({ label: namesOf(m, s), value: value(s) })),
  ];
  const cur = now && value(now);
  let chosen = choices.findIndex((c) => setKey(c.value as string[] | undefined) === setKey(cur));
  if (chosen < 0) chosen = choices.push({ label: `${namesOf(m, now!).replace(/ \(not on this machine\)/g, '')} (as set)`, value: now }) - 1;
  return { key: 'functions', label: 'Outputs', kind: 'choice', required: !tool, choices, chosen, help: tool ? undefined : 'What the machine switches on for this tool (Setup → Machine settings → Outputs wires them).' };
}

/** What an operation's own outputs say on its line in the list, when they differ from its tool's ("dry", "Mist"); otherwise ''. */
export function opOutputsNote(job: Job, op: Operation): string {
  const tool = toolOf(job, op.tool)?.functions ?? [];
  return op.functions && setKey(op.functions) !== setKey(tool) ? namesOf(job.machine, op.functions, 'dry') : '';
}

const said = (o: Out) => (o.kind === 'aux' ? `aux P${o.p}${o.sync ? ' sync' : ''}` : o.kind.toUpperCase());
export const outputKey = (o?: Out) => (!o ? '' : o.kind === 'aux' ? `aux:${o.p}${o.sync ? ':sync' : ''}` : o.kind);
function outFrom(key: string): Out | undefined {
  if (key === '') return undefined;
  if (key === 'm8' || key === 'm7') return { kind: key };
  const a = /^aux:(\d+)(:sync)?$/.exec(key);
  if (!a) throw new Error(`not an output: ${key}`);
  return { kind: 'aux', p: Number(a[1]), sync: !!a[2] };
}

/** The outputs a function can be wired to: not wired, M8, M7, each aux (eight when the count is unknown), at once or synchronised; and the one it has. */
export function outputChoices(m: Machine, now?: Out): { key: string; label: string }[] {
  const aux = Array.from({ length: m.controller.auxOutputs ?? 8 }, (_, p) => [{ kind: 'aux', p, sync: false }, { kind: 'aux', p, sync: true }] as Out[]).flat();
  const all: (Out | undefined)[] = [undefined, { kind: 'm8' }, { kind: 'm7' }, ...aux];
  if (now && !all.some((o) => outputKey(o) === outputKey(now))) all.push(now);
  return all.map((o) => ({ key: outputKey(o), label: !o ? 'not wired' : o.kind === 'aux' ? `aux P${o.p}${o.sync ? ' synchronised' : ''}` : `${said(o)}${o.kind === 'm7' && !m.controller.m7 ? ' (not available)' : ''}` }));
}

/** The machine's functions as Outputs lists them; on a mill whose rotary is held by a clamp, the clamp too (not wired until it is). */
export function outputRows(m: Machine): Fn[] {
  const clamp = m.kind === 'mill' && m.rotary?.holding === 'clamp' && !m.functions.some((f) => f.id === CLAMP);
  return clamp ? [...m.functions, { id: CLAMP, name: 'Rotary clamp', wait: 0.5 }] : m.functions;
}

/** One line for the closed section: what is wired where, and a warning when two functions share an output. */
export function outputsSummary(m: Machine): { text: string; warning: string } {
  const wired = m.functions.filter((f) => f.output);
  const text = wired.map((f) => `${f.name} ${said(f.output!)}`).join(' · ') || 'nothing wired';
  const same = (a: Out, b: Out) => a.kind === b.kind && (a.kind !== 'aux' || a.p === (b as typeof a).p);
  for (const [i, a] of wired.entries()) {
    const b = wired.slice(i + 1).find((x) => same(a.output!, x.output!));
    if (b) return { text, warning: `${a.name} and ${b.name} share ${said(a.output!).replace(' sync', '')}` };
  }
  return { text, warning: '' };
}

/** A function rewired (an `outputChoices` key), renamed or given a wait; parsed as the machine. */
export function editFunction(m: Machine, id: string, patch: { output?: string; name?: string; wait?: number }) {
  const functions = outputRows(m).filter((f) => f.id !== CLAMP || f.id === id || m.functions.includes(f)).map((f) => {
    if (f.id !== id) return f;
    const { output, ...rest } = { ...f, ...patch, output: 'output' in patch ? outFrom(patch.output!) : f.output };
    return output ? { ...rest, output } : rest;
  });
  return Machine.safeParse({ ...m, functions });
}

/** A function of the user's, its id made from the name (`through_spindle`), not wired. */
export function addFunction(m: Machine, name: string) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^[^a-z]+|_+$/g, '').slice(0, 21) || 'function';
  let id = base;
  for (let n = 2; m.functions.some((f) => f.id === id); n++) id = `${base}_${n}`;
  return Machine.safeParse({ ...m, functions: [...m.functions, { id, name: name.trim(), wait: 0 }] });
}

/** Without a function of the user's; the built-ins stay. */
export const removeFunction = (m: Machine, id: string): Machine => (BUILT_IN.includes(id) ? m : { ...m, functions: m.functions.filter((f) => f.id !== id) });

/** The controller fields ("M7 available", "Aux outputs", "Unwired function used"); auxOutputs undefined is unknown. */
export function editController(m: Machine, patch: Partial<Machine['controller']>) {
  const c: Record<string, unknown> = { ...m.controller, ...patch };
  if (c.auxOutputs === undefined) delete c.auxOutputs;
  return Machine.safeParse({ ...m, controller: c });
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
  const base = fields(machineSchema, ['kind', 'envelope', 'rotary', 'spindleNose', 'functions', 'controller', 'rigidity', 'spindlePower', ...(kind === 'mill' ? latheOnly : [])]).map((f) => ({ ...f, required: true }));
  // the mill's stiffness and power beside its other limits; standard / no kW is the key left out, as in older jobs
  if (kind === 'mill') base.splice(base.findIndex((f) => f.key === 'maxFeed') + 1, 0, rigidityField(value?.rigidity), ...POWER_FIELDS);
  return [...base, ...nose, ...travel, ...rotary];
}

const RIGIDITY_CHOICES = [{ label: 'Light', value: 'light' }, { label: 'Standard', value: undefined }, { label: 'Rigid', value: 'rigid' }];
const rigidityField = (v: unknown): Field => ({
  key: 'rigidity', label: 'Rigidity', kind: 'choice', required: false, choices: RIGIDITY_CHOICES, chosen: v === 'light' ? 0 : v === 'rigid' ? 2 : 1,
  help: "Scales the table's chip load and depth per pass: light ×0.7 / ×0.6 (a router-like frame), rigid ×1.2 / ×1.4 (a stiff cast frame, once it has cut well).",
});

const POWER_FIELDS: Field[] = [
  { key: 'spindlePower.kw', label: 'Spindle power', unit: 'kW', kind: 'number', required: false, help: "Optional: a feed that asks more power than this is lowered (empty: no limit)." },
  { key: 'spindlePower.baseRpm', label: 'Spindle base rpm', unit: 'rpm', kind: 'number', required: false, help: 'Where the rated power is reached; empty: the max rpm (the safe side).' },
  { key: 'spindlePower.constantTorque', label: 'Full torque at low rpm', kind: 'checkbox', required: false, help: 'A servo spindle; off for a fan-cooled VFD spindle, which loses torque as it slows.' },
];

/** The machine as the form shows it. */
export function machineValue(m: Machine): Record<string, unknown> {
  const { envelope, rotary, ...rest } = m;
  const { spindlePower: sp, ...plain } = rest;
  const out: Record<string, unknown> = { ...plain, spindleNose: m.spindleNose?.diameter, 'spindlePower.kw': sp?.kw, 'spindlePower.baseRpm': sp?.baseRpm, 'spindlePower.constantTorque': sp?.constantTorque ?? false };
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
  // outputs are edited in their own section (OutputsSettings): always the machine's as it is now
  const { 'spindlePower.kw': kw, 'spindlePower.baseRpm': baseRpm, 'spindlePower.constantTorque': constantTorque, ...typed } = value;
  // no kW typed is no power (and no cap), whatever else is
  const spindlePower = kw === undefined || was.kind !== 'mill' ? undefined : { kw, ...(baseRpm !== undefined && { baseRpm }), constantTorque: constantTorque === true };
  const rest: Record<string, unknown> = { ...typed, kind: was.kind, functions: was.functions, controller: was.controller, spindleNose: value.spindleNose === undefined ? undefined : { diameter: value.spindleNose }, spindlePower };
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

/** The machine templates the settings offer: mills only (the lathe has none yet). */
export const templatesFor = (kind: MachineKind): readonly MachineTemplate[] => (kind === 'mill' ? listTemplates() : []);
/** The template the settings offer first: the owner's mill. Only preselected; a new job still starts on the generic mill. */
export const PRESELECTED_TEMPLATE = 'richner-bloq53-steel';

/** What changed from one machine to the next, one line per settings field ("Max rpm: 9000 → 6000"). */
export function machineChanges(was: Machine, now: Machine): string[] {
  const a = machineValue(was);
  const b = machineValue(now);
  const show = (v: unknown) => (v === undefined ? '(none)' : String(v));
  return machineFields(now.kind, b).filter((f) => a[f.key] !== b[f.key]).map((f) => `${f.label}: ${show(a[f.key])} → ${show(b[f.key])}`);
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
