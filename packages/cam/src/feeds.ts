/**
 * Speeds and feeds from the workpiece material and the tool (see materials.ts); a tool's own
 * cutting data overrides the table. Feeds are mm/min (G94): grblHAL's feed per revolution (G95)
 * needs a spindle encoder, so the "boring" subset avoids it.
 */
import { MATERIALS, cutKind, defaultToolMaterial, type MaterialId } from './materials.ts';
import type { Machine, Tool } from './schema.ts';

export interface Cutting {
  rpm: number;
  feed: number;
  /** Plunging / entry feed. */
  plunge: number;
  /** Depth per pass: radial on the lathe, axial on the mill (mm). */
  doc: number;
  /** Notes for the diagnostics, e.g. a clamped spindle speed. */
  notes: string[];
}

/** The cutting data a tool gets in a material, before the machine's limits. */
export interface CuttingData {
  /** m/min */
  vc: number;
  /** mm per tooth (endmill) or per revolution (everything else) */
  feed: number;
  /** mm per pass: radial (lathe), axial (mill) */
  doc: number;
  /** Which values came from the tool rather than the material table. */
  fromTool: { vc: boolean; feed: boolean; doc: boolean };
}

/** Spindle speed for a cutting speed vc (m/min) at a diameter (mm). */
export function rpmFor(vc: number, diameter: number): number {
  return (vc * 1000) / (Math.PI * Math.max(diameter, 0.1));
}

/**
 * How much of the table's chipload and depth per pass a mill of each rigidity class takes. The
 * table is for a small, modestly rigid hobby mill (standard, exactly 1). Deliberately conservative:
 * a light router-like frame loses more depth than chip, a stiff cast frame gains a little chip and
 * more depth (a deeper cut at the same chip loads the spindle, not the frame's corners). The cutting
 * speed is the material's and the tool's, whatever the frame.
 */
const RIGIDITY = { light: { chip: 0.7, doc: 0.6 }, standard: { chip: 1, doc: 1 }, rigid: { chip: 1.2, doc: 1.4 } } as const;

/**
 * Cutting speed, feed and depth of cut for a tool in a material: the tool's values where it has
 * them, else the table's scaled by the mill's rigidity class (the lathe has none).
 */
export function cuttingData(tool: Tool, material: MaterialId = 'aluminium', machine?: Pick<Machine, 'kind' | 'rigidity'>): CuttingData {
  const m = MATERIALS[material];
  const k = RIGIDITY[(machine?.kind === 'mill' && machine.rigidity) || 'standard'];
  const kind = cutKind(tool.type);
  const tm = tool.toolMaterial ?? defaultToolMaterial(tool.type);
  const hss = tm === 'hss';
  const d = tool.diameter ?? 6;
  // boring bars stick out and chatter: slower and lighter than an outside tool
  const bar = tool.internal ? 0.8 : 1;
  const vc = tool.vc ?? Math.round(m.vc[kind][tm] * bar);
  let feed: number;
  if (tool.type === 'endmill') feed = tool.chipload ?? round3(m.mill * d * (hss ? 0.7 : 1) * k.chip);
  // a point, or one row of teeth on a long neck: half an end mill's chip
  else if (tool.type === 'chamfer' || tool.type === 'threadmill') feed = tool.chipload ?? round3(m.mill * d * 0.5 * (hss ? 0.7 : 1) * k.chip);
  else if (tool.type === 'drill') feed = tool.feedPerRev ?? round3(m.drill * d);
  else if (tool.type === 'grooving') feed = tool.feedPerRev ?? m.grooveFeed;
  else feed = tool.feedPerRev ?? round3(m.turnFeed * bar);
  let doc: number;
  if (tool.type === 'endmill') doc = Math.min(round3(m.millDoc * d * (hss ? 0.7 : 1) * k.doc), tool.fluteLength ?? Infinity);
  else doc = round3(m.turnDoc * (tool.internal ? 0.5 : 1));
  if (tool.maxDoc !== undefined) doc = Math.min(doc, tool.maxDoc);
  return { vc, feed, doc, fromTool: { vc: tool.vc !== undefined, feed: (rotating(tool) ? tool.chipload : tool.feedPerRev) !== undefined, doc: tool.maxDoc !== undefined } };
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;
/** Cutters with teeth around them: the feed is per tooth. */
const rotating = (tool: Tool) => tool.type === 'endmill' || tool.type === 'chamfer' || tool.type === 'threadmill';

/**
 * @param diameter what sets the surface speed: the tool diameter on the mill, the largest
 *   workpiece diameter the operation cuts on the lathe (no G96 constant surface speed).
 */
export function cutting(
  tool: Tool,
  machine: Machine,
  diameter: number,
  override: { rpm?: number | undefined; feed?: number | undefined } = {},
  material: MaterialId = 'aluminium',
): Cutting {
  const notes: string[] = [];
  const data = cuttingData(tool, material, machine);
  let rpm = override.rpm ?? rpmFor(data.vc, diameter);
  if (machine.kind === 'lathe' && machine.chuckMaxRpm !== undefined && machine.chuckMaxRpm < machine.maxRpm && rpm > machine.chuckMaxRpm) {
    // a chuck flies apart above its rated speed: always say so
    notes.push(`spindle ${Math.round(rpm)} rpm limited to the chuck's rated ${machine.chuckMaxRpm}`);
    rpm = machine.chuckMaxRpm;
  } else if (rpm > machine.maxRpm) {
    // the table's speeds for aluminium and plastics are above most hobby spindles: running at the
    // top speed is normal there, so only a speed someone set is worth a warning
    if (override.rpm !== undefined || data.fromTool.vc) notes.push(`spindle ${Math.round(rpm)} rpm limited to the machine's ${machine.maxRpm}`);
    rpm = machine.maxRpm;
  } else if (rpm < machine.minRpm) {
    notes.push(`spindle ${Math.round(rpm)} rpm raised to the machine's minimum ${machine.minRpm}`);
    rpm = machine.minRpm;
  }
  rpm = Math.round(rpm);

  let feed: number;
  if (override.feed !== undefined) feed = override.feed;
  else if (rotating(tool)) feed = data.feed * (tool.flutes ?? 2) * rpm;
  else feed = data.feed * rpm;
  if (feed > machine.maxFeed) {
    notes.push(`feed ${Math.round(feed)} mm/min limited to the machine's ${machine.maxFeed}`);
    feed = machine.maxFeed;
  }
  feed = Math.max(1, Math.round(feed));
  if (machine.kind === 'mill' && machine.spindlePower && (rotating(tool) || tool.type === 'drill')) feed = powerCap(tool, machine, machine.spindlePower, rpm, feed, data.doc, material, notes);
  const plunge = Math.max(1, Math.round(tool.type === 'drill' ? feed : feed * 0.35));
  return { rpm, feed, plunge, doc: data.doc, notes };
}

/**
 * Specific cutting energy, J/mm³ (= W·s/mm³ = kc in N/mm²): the power a cut needs per mm³/s of metal
 * removed. kc = kc1 · h^-mc, from Sandvik Coromant's kc1 per material group (upper end: P1 unalloyed
 * steel 1500 for free-cutting, P2 low-alloy 1950 for steel, M stainless 2300, N aluminium 800, N
 * copper alloys 700) at a thin hobby chip h = 0.02 mm, mc = 0.25 (×2.66); a thicker chip needs
 * less, so this errs high. Plastics have no Sandvik row: 1.0, well above any of them. Sources:
 * https://www.sandvik.coromant.com/en-gb/knowledge/machining-formulas-definitions/milling-formulas-definitions
 * and Machinery's Handbook, "Power constants" (unit power, steels 1–2.5 hp·min/in³ ≈ 2.7–6.8 J/mm³).
 */
const ENERGY: Record<MaterialId, number> = { aluminium: 2.2, free_cutting_steel: 4, steel: 5.2, stainless: 6.1, brass: 1.9, plastic: 1 };
/** Of the spindle's electrical power, what reaches the cutter (motor, drive and belt): stated, not measured. */
const EFFICIENCY = 0.8;

/**
 * Power is torque × speed: P = T · 2π·rpm/60. Below its base rpm a spindle can give at most its
 * rated torque, so power falls with the rpm on both kinds: P = kW · rpm/base. A servo (constant
 * torque) holds that rated torque down to standstill. A fan-cooled VFD spindle does not: its fan is
 * on the shaft and cools less as it slows, so its continuous torque falls too; taken as falling with
 * the speed as well, P = kW · (rpm/base)², on the safe side of the usual derating curves. Above base
 * rpm neither gains: a VFD spindle holds its rated power (less torque), a servo past its rated speed
 * loses torque faster still, so both are taken as kW flat. An unknown base rpm is the max rpm, the
 * least power. The cut is taken as a full slot at the full depth per pass (a drill: its whole Ø).
 */
function powerCap(tool: Tool, machine: Machine, sp: NonNullable<Machine['spindlePower']>, rpm: number, feed: number, doc: number, material: MaterialId, notes: string[]): number {
  const d = tool.diameter ?? 6;
  const r = Math.min(1, rpm / (sp.baseRpm ?? machine.maxRpm));
  const watts = sp.kw * 1000 * (sp.constantTorque ? r : r * r);
  // mm² of cut × mm/min / 60 = mm³/s; × J/mm³ = W at the cutter
  const area = tool.type === 'drill' ? (Math.PI * d * d) / 4 : d * doc;
  const need = (area * feed * ENERGY[material]) / 60 / EFFICIENCY;
  if (need <= watts) return feed;
  const fits = Math.max(1, Math.floor((feed * watts) / need));
  notes.push(`feed ${feed} mm/min lowered to ${fits} mm/min: ${tool.type === 'drill' ? `a Ø${d} drill` : `a Ø${d} slot ${doc} mm deep`} in ${material.replace(/_/g, ' ')} needs about ${Math.round(need)} W, the spindle gives ${Math.round(watts)} W at ${rpm} rpm`);
  return fits;
}
