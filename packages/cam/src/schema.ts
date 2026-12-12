/**
 * The job model: machine, tool table, stock and an ordered list of operations.
 * Everything is in millimetres and work coordinates. On the lathe, X is a radius internally
 * (the G-code emitter writes diameters in G7 mode); Z0 is the finished front face.
 * On the mill, X0 Y0 is the stock's front-left corner and Z0 its top; with round stock in a rotary,
 * X0 is the bar's left end and Y0 Z0 lie on the axis of rotation.
 */
import { z } from 'zod';
import { MaterialId } from './materials.ts';
import { metricThread } from './standards.ts';

const mm = z.number().finite();
const pos = z.number().finite().positive();

export const Vec3 = z.object({ x: mm, y: mm, z: mm });
export type Vec3 = z.infer<typeof Vec3>;

export const MachineKind = z.enum(['lathe', 'mill']);
export type MachineKind = z.infer<typeof MachineKind>;

/**
 * Mill: a rotary (4th axis) along X, held in a chuck; round stock is worked in it. Absent is
 * the 3-axis mill. The chuck size has to be typed in: nothing is assumed about the hardware.
 */
export const Rotary = z.object({
  /** The axis letter of the firmware build. */
  letter: z.enum(['A', 'B', 'C']).default('A'),
  along: z.enum(['x']).default('x'),
  chuckSide: z.enum(['left', 'right']).default('left'),
  /** Which way the top of the part moves for positive A (top-to-front: the angle is written negated). */
  positive: z.enum(['top-to-back', 'top-to-front']).default('top-to-back'),
  /** The chuck's outer diameter and its length from the jaw face away from the stock, mm. */
  chuckDiameter: pos,
  chuckLength: pos,
  /** Fastest turn, °/min, and acceleration, °/s² (time estimate). */
  maxRate: pos.default(3600),
  accel: pos.default(720),
  /** Endless, or a range of degrees. */
  travel: z.union([z.literal('continuous'), z.object({ min: z.number(), max: z.number() })]).default('continuous'),
  /** Held by the motor, or by a clamp or brake. */
  holding: z.enum(['motor', 'clamp']).default('motor'),
  /** positive: every index ends with a move in the positive direction (takes up backlash); direct: straight there. */
  approach: z.enum(['positive', 'direct']).default('positive'),
  /** A tailstock when one is fitted: its outer diameter and length, mm. */
  tailstock: z.object({ diameter: pos, length: pos }).optional(),
});
export type Rotary = z.infer<typeof Rotary>;

/** A function id: built-ins are flood, mist, air, vacuum, laser; users add their own. */
export const FunctionId = z.string().regex(/^[a-z][a-z0-9_]{0,23}$/);

/** The fixed vocabulary of outputs; nothing else can be written. */
export const Output = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('m8') }),
  z.object({ kind: z.literal('m7') }),
  /** sync false: M64/M65 (immediately); true: M62/M63 (with the next move). */
  z.object({ kind: z.literal('aux'), p: z.number().int().min(0).max(255), sync: z.boolean().default(false) }),
]);

/** A function the machine can switch (flood, mist, air blast, …) and how this machine switches it. */
const MachineFunction = z.object({
  id: FunctionId,
  /** The label; only in the UI and (sanitised) G-code comments. */
  name: z.string().max(40),
  /** Absent: not wired. */
  output: Output.optional(),
  /** Seconds to wait after switching on (a vacuum spinning up, a pump filling its hose). */
  wait: z.number().min(0).max(10).default(0),
});
type MachineFunction = z.infer<typeof MachineFunction>;

/** The preset of a new machine profile, and nothing more: every row can be rewired, renamed or deleted. A fresh copy each time. */
export const STARTING_FUNCTIONS = (): MachineFunction[] => [
  { id: 'flood', name: 'Flood', output: { kind: 'm8' }, wait: 0 },
  { id: 'mist', name: 'Mist', output: { kind: 'm7' }, wait: 0 },
  { id: 'air', name: 'Air blast', wait: 0 },
  { id: 'vacuum', name: 'Vacuum', wait: 0 },
  { id: 'laser', name: 'Line laser', wait: 0 },
];

export const Machine = z.object({
  kind: MachineKind,
  name: z.string(),
  /** Where the tool may go, in work coordinates (lathe: x is a radius, y unused). */
  envelope: z.object({ min: Vec3, max: Vec3 }),
  minRpm: pos,
  maxRpm: pos,
  /** Fastest cutting feed, mm/min. */
  maxFeed: pos,
  /** Rapid rate, mm/min (for the time estimate only). */
  rapidRate: pos,
  /** Lathe: how X is written in the G-code (G7 diameter / G8 radius). */
  xMode: z.enum(['diameter', 'radius']).default('diameter'),
  /** Lathe: the controller can do spindle-synchronised moves (grblHAL lathe mode with an index + pulse encoder: $32=2, $38, PID tuned). Needed for threading (G33). */
  spindleSync: z.boolean().default(false),
  /** Lathe: chuck jaw outer diameter, used for the chuck collision check. */
  chuckDiameter: pos.optional(),
  /** Lathe: the chuck's rated maximum speed, rpm; spindle speeds are kept under it and a faster one is an error. */
  chuckMaxRpm: pos.optional(),
  /** Clearance kept above / beside the stock for rapids, mm. */
  clearance: pos.default(2),
  /** Acceleration, mm/s² (grbl $120…), for the time estimate. */
  accel: pos.default(250),
  /** Junction deviation, mm (grbl $11), for the time estimate. */
  junctionDeviation: pos.default(0.01),
  /** Runs of short lines that lie on a circle within this (mm) are written as G2/G3 arcs (XY on the mill, ZX on the lathe); 0 = never. */
  arcTolerance: z.number().min(0).max(0.1).default(0.005),
  /** Mill: how stiff the machine is; scales the material table's chipload and depth per pass (feeds.ts). Absent: standard. */
  rigidity: z.enum(['light', 'standard', 'rigid']).optional(),
  /**
   * Mill: the spindle's rated power, kW, at its base (rated) rpm (absent: the max rpm, the safe
   * side); constantTorque: a servo that keeps its rated torque down to standstill, else a fan-cooled
   * VFD spindle (the safe side). Lowers a feed that asks more than that (feeds.ts). Absent: no cap.
   */
  spindlePower: z.object({ kw: pos, baseRpm: pos.optional(), constantTorque: z.boolean().default(false) }).optional(),
  /** Mill: the spindle nose, above the tool holder; checked like the holder (absent: not checked). */
  spindleNose: z.object({ diameter: pos }).optional(),
  /** Mill: a rotary 4th axis (absent: 3 axes). */
  rotary: Rotary.optional(),
  /** What the machine can switch, and on which output (docs/design/output-mapping.md). */
  functions: z.array(MachineFunction).default(STARTING_FUNCTIONS),
  /** What the controller build can do; safe defaults for a machine nobody has seen yet. */
  controller: z
    .object({
      /** M7 compiled in. */
      m7: z.boolean().default(true),
      /** How many aux outputs (M62–M65 P 0…n-1); absent: unknown. */
      auxOutputs: z.number().int().min(0).max(256).optional(),
      /** A used function with no output: a warning, or an error that blocks. */
      unmapped: z.enum(['warning', 'error']).default('warning'),
    })
    .prefault({}),
});
export type Machine = z.infer<typeof Machine>;

/**
 * `chamfer`: a pointed cutter (a chamfer mill, a V-bit, a spot drill, an engraver), with its
 * `angle`. `threadmill`: a single-form thread mill (one row of teeth; any pitch).
 */
export const ToolType = z.enum(['turning', 'boring', 'grooving', 'threading', 'drill', 'endmill', 'chamfer', 'threadmill']);
export type ToolType = z.infer<typeof ToolType>;

export const Tool = z.object({
  /** Tool number (T word / pocket). */
  id: z.number().int().min(1),
  name: z.string(),
  type: ToolType,
  /** Endmill or drill diameter; boring bar or internal threading bar: the smallest bore it fits in. */
  diameter: pos.optional(),
  /** Internal tool (boring bar, internal threading bar). */
  internal: z.boolean().optional(),
  /** Grooving / parting blade width. The tool's reference point is its +Z flank (touched off on the face). */
  width: pos.optional(),
  /** Insert nose radius (turning tool). Paths are for the imaginary tool tip; tapers and chamfers are compensated. */
  noseRadius: z.number().min(0).optional(),
  /** Length of the cutting edge behind the tip (turning tool), used by the material model. */
  edgeLength: pos.optional(),
  /** Usable flute length (endmill, drill); reach (boring bar, internal threading bar). */
  fluteLength: pos.optional(),
  flutes: z.number().int().min(1).optional(),
  /** Pointed cutters (chamfer): the included angle at the point, degrees (default 90). */
  angle: z.number().min(20).max(160).optional(),
  /** Pointed cutters: the flat at the very tip, mm across (default 0: a sharp point). */
  tipDiameter: z.number().min(0).optional(),
  /**
   * Endmill: the radius of the corners at its tip, mm (absent or 0: a flat end mill; half the
   * diameter: a ball end mill; between: a bull nose). The paths stay at the tip: a floor keeps it
   * where it meets a wall.
   */
  cornerRadius: z.number().min(0).optional().describe('End mill: corner radius at the tip, mm (0 or absent: flat; half the diameter: ball; between: bull nose). Paths stay at the tip'),
  /** Endmill can plunge straight down. */
  centerCutting: z.boolean().optional(),
  /**
   * Where this tool's tip sits against the reference tool's when it is in the machine (mm; X a
   * radius): for tools that come back to the same place (quick-change holders). Learned by
   * touching off once, applied to the work zero at tool changes; the checks do not use it.
   */
  offset: z.object({ x: z.number(), z: z.number() }).optional(),
  /** Cutting edge: HSS or carbide (default: HSS for drills, carbide otherwise). Picks the material table's speeds. */
  toolMaterial: z.enum(['hss', 'carbide']).optional(),
  /** Cutting speed, m/min (default: from the workpiece material). */
  vc: pos.optional(),
  /** Feed per tooth, mm (endmill; default: from the material). */
  chipload: pos.optional(),
  /** Feed per revolution, mm (turning, grooving, drill; default: from the material). */
  feedPerRev: pos.optional(),
  /** Largest depth of cut per pass, mm (radial on the lathe, axial on the mill); caps the material's value. */
  maxDoc: pos.optional(),
  /**
   * Mill: the holder (collet nut, chuck) as a cylinder, its length from the end of the flutes up to
   * the spindle nose. Checked against clamps and the material; absent: only the cutter is.
   */
  holder: z.object({ diameter: pos, length: pos }).optional(),
  /** Mill: how far the tip stands out of the holder (tip to the bottom face of the collet nut/chuck). Absent: not known. */
  stickOut: pos.optional().describe('Mill: how far the tip stands out of the holder, mm (tip to the bottom face of the collet nut or chuck); absent: not known'),
  functions: z
    .array(FunctionId)
    .max(4)
    .optional()
    .describe("Ids of the machine's functions this tool switches on while it cuts (flood, mist, air, … or one the machine defines; the job state lists them); absent or []: dry. Never rotary_clamp: only a turn of A switches that"),
}).superRefine((t, ctx) => {
  if (t.cornerRadius === undefined) return;
  if (t.type !== 'endmill') ctx.addIssue({ code: 'custom', path: ['cornerRadius'], message: 'a corner radius is for end mills only' });
  else if (t.diameter !== undefined && t.cornerRadius > t.diameter / 2 + 1e-9) ctx.addIssue({ code: 'custom', path: ['cornerRadius'], message: `a corner radius is at most half the diameter (${t.diameter / 2} mm: a ball end mill)` });
});
export type Tool = z.infer<typeof Tool>;

/** The job's tool with this number (undefined: there is none). */
export const toolOf = (job: { tools: Tool[] }, id: number | null | undefined): Tool | undefined => job.tools.find((t) => t.id === id);

/**
 * A pointed cutter's cone: tan of half the angle at the point, the radius of the flat at its
 * tip, and how high the cone rises from the tip to the full diameter.
 */
export function cone(tool: Tool): { tan: number; tipR: number; height: number } {
  const tan = Math.tan((((tool.angle ?? 90) / 2) * Math.PI) / 180);
  const tipR = (tool.tipDiameter ?? 0) / 2;
  return { tan, tipR, height: ((tool.diameter ?? 6) / 2 - tipR) / tan };
}

export const Stock = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('bar'),
    diameter: pos,
    /** Length sticking out of the chuck, measured from the raw front face. */
    stickout: pos,
    /** Z of the raw front face (material left to face off), default 1. */
    front: mm.default(1),
  }),
  z.object({
    kind: z.literal('block'),
    x: pos,
    y: pos,
    /** Height of the raw block. */
    z: pos,
    /** Z of the raw top (material left to face off), default 0. */
    top: mm.default(0),
  }),
  /** Mill with a rotary: a round bar in its chuck. X0 at the left end, Y0 Z0 on the axis. */
  z.object({
    kind: z.literal('round'),
    diameter: pos,
    length: pos.describe("Length out of the rotary chuck's jaws"),
  }),
]);
export type Stock = z.infer<typeof Stock>;

/** Optional overrides every operation accepts. */
const common = {
  id: z.string().min(1).optional().describe('Stable id; assigned automatically when omitted'),
  label: z.string().optional().describe('Short human-readable name'),
  tool: z.number().int().min(1).describe('Tool number from the tool table'),
  rpm: pos.optional().describe('Spindle speed override (otherwise from the tool cutting speed)'),
  feed: pos.optional().describe('Cutting feed override, mm/min'),
  functions: z
    .array(FunctionId)
    .max(4)
    .optional()
    .describe("Ids of the machine's functions for this operation instead of the tool's (flood, mist, air, …); absent: as the tool; []: dry. Never rotary_clamp: only a turn of A switches that"),
};

// ---------- lathe ----------

const LatheFace = z.object({
  type: z.literal('lathe_face'),
  ...common,
  z: mm.default(0).describe('Final face Z'),
  fromZ: mm.optional().describe('Z of the material face now (default: raw stock front)'),
  stepDown: pos.optional().describe('Z per pass (default: tool maxDoc)'),
  fromDiameter: pos.optional().describe('Diameter to start from (default: stock diameter)'),
});

const LatheTurn = z.object({
  type: z.literal('lathe_turn'),
  ...common,
  diameter: pos.describe('Finished diameter'),
  zEnd: mm.describe('Z where the turned section ends (shoulder), negative'),
  zStart: mm.default(0).describe('Z where the turned section starts (usually the face, 0)'),
  fromDiameter: pos.optional().describe('Diameter of the material now (default: stock diameter)'),
  doc: pos.optional().describe('Radial depth per roughing pass (default: tool maxDoc)'),
  finish: z.number().min(0).default(0.2).describe('Radial allowance left for one finishing pass'),
  finishBy: z.literal('measured').optional().describe("measured: cut as two programs. Program 1 ends after roughing to the allowance; the user measures; program 2 takes the finish pass corrected by the reading, then the rest of the job"),
  measured: pos.optional().describe('finishBy measured: the Ø the user measured after program 1. Only the user types this in'),
});

const LatheChamfer = z.object({
  type: z.literal('lathe_chamfer'),
  ...common,
  diameter: pos.describe('Diameter of the edge to chamfer'),
  z: mm.default(0).describe('Z of the edge (the face it meets)'),
  size: pos.describe('Chamfer leg length at 45°'),
});

const LatheGroove = z.object({
  type: z.literal('lathe_groove'),
  ...common,
  diameter: pos.describe('Groove bottom diameter'),
  z: mm.describe('Z of the groove flank nearest the face'),
  width: pos.describe('Groove width (≥ blade width)'),
  fromDiameter: pos.optional().describe('Diameter of the material there (default: stock diameter)'),
  peck: pos.optional().describe('Radial peck depth (default: none)'),
});

const LathePartoff = z.object({
  type: z.literal('lathe_partoff'),
  ...common,
  z: mm.describe('Z of the cut flank nearest the face = part length as a negative number'),
  fromDiameter: pos.optional(),
  toDiameter: z.number().min(0).default(0).describe('Stop diameter (0 = all the way through)'),
  peck: pos.optional(),
});

const ProfilePoint = z.object({
  d: z.number().min(0).describe('Diameter'),
  z: mm.describe('Z'),
  c: pos.optional().describe('Chamfer at this corner (leg length)'),
  r: pos.optional().describe('Radius at this corner'),
});

const LatheProfile = z.object({
  type: z.literal('lathe_profile'),
  ...common,
  points: z.array(ProfilePoint).min(2).optional().describe('The outline from the face towards the chuck; diameters never get smaller going towards the chuck. Start at d 0, z 0 to face as well. Or give shape instead.'),
  shape: z.string().optional().describe('Instead of points: an imported drawing of the part seen from the side, spindle axis horizontal (a full outline, or only the half above the axis)'),
  face: z.enum(['right', 'left']).default('right').describe('With shape: which end of the drawing is the front face (Z0)'),
  fromDiameter: pos.optional().describe('Diameter of the material now (default: stock diameter)'),
  doc: pos.optional().describe('Radial depth per roughing pass (default: tool maxDoc)'),
  finish: z.number().min(0).default(0.2).describe('Allowance left by roughing for the finishing pass'),
});

const LatheBore = z.object({
  type: z.literal('lathe_bore'),
  ...common,
  diameter: pos.describe('Finished bore diameter'),
  zEnd: mm.describe('Depth: Z of the bore bottom (negative)'),
  fromDiameter: pos.describe('Diameter of the hole there now (the drill size)'),
  zStart: mm.default(0).describe('Z where the bore starts (usually the face)'),
  doc: pos.optional().describe('Radial depth per pass (default: tool maxDoc)'),
  finish: z.number().min(0).default(0.15).describe('Radial allowance for one finishing pass'),
});

/**
 * ISO metric thread depth per mm of pitch (ISO 68: H = √3/2 P): a bolt's flanks are 17/24 H
 * deep, a nut's 5/8 H. Used by lathe_thread and mill_thread.
 */
export const ISO_THREAD_DEPTH = { external: 0.61343, internal: 0.54127 } as const;

const LatheThread = z.object({
  type: z.literal('lathe_thread'),
  ...common,
  side: z.enum(['external', 'internal']).default('external').describe('internal: in a bore already at the minor diameter'),
  standard: z.string().optional().describe('ISO metric thread by name: "M8" (coarse) or "M8x1" (fine); fills diameter and pitch'),
  diameter: pos.optional().describe('Nominal (major) diameter of the thread, e.g. 10 for M10 (or give standard); external: turned to it first, internal: bored to the minor diameter first'),
  pitch: pos.optional().describe('Pitch, mm: crest to crest (or give standard); with several starts the lead is pitch × starts'),
  starts: z.number().int().min(1).max(8).default(1).describe('Number of starts (multi-start thread: lead = pitch × starts, each start one pitch further along)'),
  zEnd: mm.describe('Z where the thread ends (towards the chuck); leave room, there is no pull-out'),
  zStart: mm.default(0).describe('Z where the thread starts (usually the face)'),
  depth: pos.optional().describe(`Radial thread depth (default ISO metric: external ${ISO_THREAD_DEPTH.external.toFixed(4)} × pitch, internal ${ISO_THREAD_DEPTH.internal.toFixed(4)} × pitch)`),
  firstCut: pos.default(0.25).describe('Radial depth of the first pass; later passes get shallower (constant chip area)'),
  springPasses: z.number().int().min(0).max(5).default(1).describe('Extra passes at full depth'),
  infeed: z.enum(['flank', 'radial']).default('flank').describe('flank: along the 29.5° flank like a compound slide; radial: straight in'),
}).superRefine((o, ctx) => {
  if (o.standard !== undefined && !metricThread(o.standard)) ctx.addIssue({ code: 'custom', path: ['standard'], message: `${o.standard} is not an ISO metric coarse or fine thread (like M8 or M8x1); give diameter and pitch instead` });
  else if (o.standard === undefined && (o.diameter === undefined || o.pitch === undefined)) ctx.addIssue({ code: 'custom', message: 'a thread needs a standard (like M8) or a diameter and a pitch' });
});

const LatheDrill = z.object({
  type: z.literal('lathe_drill'),
  ...common,
  depth: pos.describe('Hole depth from the face (Z0), measured at full diameter'),
  peck: pos.optional().describe('Peck depth (default: no pecking)'),
});

// ---------- mill ----------

const count = z.number().int().min(1);
/** Round stock in the rotary: the angle the part is turned to, or the same again at n angles evenly round. */
const angles = {
  a: z.number().optional().describe('Round stock: the angle (degrees, A) the part is turned to for this operation; default 0'),
  around: z
    .object({ count: count.max(360), start: z.number().default(0).describe('Degrees of the first') })
    .optional()
    .describe('Round stock: the operation again at count angles evenly round (instead of a)'),
};

const MillFace = z.object({
  type: z.literal('mill_face'),
  ...common,
  ...angles,
  x0: mm.optional().describe('Round stock: where the flat starts along the bar (X)'),
  x1: mm.optional().describe('Round stock: where the flat ends along the bar (X)'),
  z: mm.default(0).describe('Final top Z (round stock: the floor of the flat, half the size across two opposite flats)'),
  fromZ: mm.optional().describe('Top Z now (default: raw stock top)'),
  stepDown: pos.optional(),
  stepover: z.number().gt(0).max(1).default(0.6).describe('Fraction of the tool diameter'),
});

const rect = {
  x: mm.describe('Rectangle min X'),
  y: mm.describe('Rectangle min Y'),
  w: pos.describe('Width along X'),
  h: pos.describe('Height along Y'),
};
const depthFields = {
  zBottom: mm.describe('Final depth (negative; round stock: Z0 is on the axis, so the floor is the radius less the depth)'),
  zTop: mm.optional().describe('Material top here (default: the Z of the last mill_face before it in this setup, else the stock top; round stock: the bar top, its radius)'),
  stepDown: pos.optional().describe('Z per level (default: tool maxDoc)'),
};

const rampAngle = z.number().gt(0).max(30).default(3).describe('Entry ramp angle, degrees');
/** Walls: roughed to within an allowance, then finished in one pass at full depth; and which way round the cutter goes. */
const wallFinish = {
  finish: z.number().min(0).max(2).default(0).describe('Allowance (mm) the levels leave on the walls, taken off in one finishing pass at full depth. 0: no finishing pass. 0.2 is usual'),
  direction: z.enum(['climb', 'conventional']).default('climb').describe('climb: the cutter rolls along the wall (best finish on a rigid machine); conventional: against it (kinder to a machine with backlash)'),
};

/** Rest machining (rest.ts): the pocket cut only where the operations before it left metal. */
const rest = z.boolean().optional().describe('only cut metal left by earlier ops, e.g. corners after a bigger end mill');

const adaptive = {
  strategy: z.enum(['rings', 'adaptive']).default('rings').describe('rings: passes parallel to the wall, level by level. adaptive: a small bite (see load) over the whole depth of the flutes, spreading from where the cutter comes down; easier on the cutter and a small machine in deep pockets'),
  load: z.number().min(0.05).max(0.4).default(0.15).describe('adaptive: the bite beside the cutter, as a fraction of its diameter'),
};

const MillPocketRect = z.object({
  type: z.literal('mill_pocket_rect'),
  ...common,
  ...angles,
  ...rect,
  ...depthFields,
  stepover: z.number().gt(0).max(1).default(0.45),
  entry: z.enum(['ramp', 'plunge']).default('ramp').describe('How the tool gets down to each level'),
  rampAngle,
  ...wallFinish,
  ...adaptive,
  rest,
});

const circles = z.object({ shape: z.string(), diameter: pos }).optional().describe('Instead of typed centres: the circles of this Ø in an imported drawing (shape id), as its summary lists them; the operation is done at each');
const pattern = z
  .discriminatedUnion('kind', [
    z.object({ kind: z.literal('circle'), cx: mm, cy: mm, diameter: pos.describe('Pitch circle Ø'), count, startAngle: mm.default(0).describe('Degrees from +X, counter-clockwise, of the first hole') }),
    z.object({ kind: z.literal('grid'), x: mm.describe('First hole'), y: mm, nx: count, ny: count, dx: mm.default(0).describe('Pitch in X'), dy: mm.default(0).describe('Pitch in Y') }),
  ])
  .optional()
  .describe('Instead of typed centres: a bolt circle (count holes evenly on the pitch circle) or a grid (nx × ny holes, dx dy apart; ny 1 for a row); the operation is done at each');

const MillPocketCircle = z.object({
  type: z.literal('mill_pocket_circle'),
  ...common,
  ...angles,
  cx: mm.optional(),
  cy: mm.optional(),
  circles,
  pattern,
  diameter: pos,
  ...depthFields,
  stepover: z.number().gt(0).max(1).default(0.45),
  entry: z.enum(['helix', 'plunge']).default('helix').describe('How the tool gets down to each level'),
  rampAngle,
  ...wallFinish,
  ...adaptive,
  rest,
});

const MillContourRect = z.object({
  type: z.literal('mill_contour_rect'),
  ...common,
  ...rect,
  ...depthFields,
  side: z.enum(['outside', 'inside']).default('outside').describe('Which side of the line the tool runs'),
  entry: z.enum(['ramp', 'plunge']).default('ramp').describe('How the tool gets down to each level'),
  rampAngle,
  ...wallFinish,
  tabs: z.number().int().min(0).max(16).default(0).describe('Holding tabs left standing so a cut-out part stays in place'),
  tabWidth: pos.default(4).describe('Tab width along the edge'),
  tabHeight: pos.default(1).describe('Tab height above the bottom'),
});

/** Something on the mill table the tool must stay clear of (a clamp, a vise jaw): its outline in X/Y and its top, work coordinates. */
const Obstacle = z.object({
  name: z.string().default('obstacle'),
  x0: mm,
  y0: mm,
  x1: mm,
  y1: mm,
  top: mm,
});

/** Imported 2D geometry (DXF, SVG) in mm, placed on the stock by `at`. */
export const Shape = z.object({
  id: z.string().min(1),
  name: z.string(),
  /** Polylines (arcs and curves already as short segments), as drawn. */
  paths: z.array(z.object({ closed: z.boolean(), pts: z.array(z.tuple([mm, mm])).min(2) })).min(1),
  /** The closed paths that are circles (centre as drawn, diameter), found on import; one per path, so a counterbore is two. */
  circles: z.array(z.object({ x: mm, y: mm, d: pos })).optional(),
  /** Where the drawing's origin goes on the stock (X0 Y0 = front-left corner). */
  at: z.object({ x: mm, y: mm }).default({ x: 0, y: 0 }),
});
export type Shape = z.infer<typeof Shape>;

const shapeEntry = {
  entry: z.enum(['ramp', 'plunge']).default('ramp').describe('ramp: down along the path at the ramp angle; plunge: straight down'),
  rampAngle,
  ...wallFinish,
};

const MillContour = z.object({
  type: z.literal('mill_contour'),
  ...common,
  ...angles,
  shape: z.string().describe('Shape id (an imported drawing)'),
  side: z.enum(['outside', 'inside', 'on']).default('outside').describe('outside: cut the part out (holes in it are cut too); inside: run inside the outline; on: tool centre on the lines (engraving, open paths)'),
  ...depthFields,
  ...shapeEntry,
  tabs: z.number().int().min(0).max(16).default(0).describe('Holding tabs per outer loop, so a cut-out part stays in place'),
  tabWidth: pos.default(4),
  tabHeight: pos.default(1),
  follow: z.boolean().default(false).describe('Follow the top as it was measured on the machine (the probed points kept with the job): the depth is kept against the real surface, for engraving on stock that is not flat'),
});

const MillPocket = z.object({
  type: z.literal('mill_pocket'),
  ...common,
  ...angles,
  shape: z.string().describe('Shape id: its closed loops are the pocket, loops inside them islands that stay'),
  ...depthFields,
  stepover: z.number().gt(0).max(1).default(0.45),
  ...shapeEntry,
  ...adaptive,
  rest,
});

const holes = z.array(z.object({ x: mm, y: mm })).min(1);

const MillDrill = z.object({
  type: z.literal('mill_drill'),
  ...common,
  ...angles,
  points: holes.optional(),
  circles,
  pattern,
  zBottom: mm,
  zTop: mm.optional(),
  peck: pos.optional(),
});

const MillSlot = z.object({
  type: z.literal('mill_slot'),
  ...common,
  ...angles,
  x0: mm.describe('Centre of one end'),
  y0: mm,
  x1: mm.describe('Centre of the other end'),
  y1: mm,
  width: pos.optional().describe('Slot width (default: the tool diameter, one pass down the middle)'),
  ...depthFields,
  stepover: z.number().gt(0).max(1).default(0.45),
  entry: z.enum(['ramp', 'plunge']).default('ramp').describe('How the tool gets down to each level'),
  rampAngle,
  ...wallFinish,
});

const MillSpot = z.object({
  type: z.literal('mill_spot'),
  ...common,
  ...angles,
  points: holes.optional(),
  circles,
  pattern,
  diameter: pos.describe('How wide the spot is at the surface. A little more than the hole to be drilled leaves it with a chamfer'),
  zTop: mm.optional(),
});

const MillChamfer = z.object({
  type: z.literal('mill_chamfer'),
  ...common,
  ...angles,
  size: pos.describe('Chamfer width, mm (measured on the top face)'),
  shape: z.string().optional().describe('The edge to chamfer: a shape id (an imported drawing), or a rectangle (x, y, w, h), or a circle (cx, cy, diameter)'),
  x: mm.optional(),
  y: mm.optional(),
  w: pos.optional(),
  h: pos.optional(),
  cx: mm.optional(),
  cy: mm.optional(),
  diameter: pos.optional(),
  side: z.enum(['outside', 'inside']).default('outside').describe('outside: the edge of a part (the tool runs around it); inside: the edge of a pocket or hole'),
  zTop: mm.optional().describe('Height of the edge (default: the Z of the last mill_face before it in this setup, else the stock top)'),
  tipClear: z.number().min(0).max(10).default(1).describe('How far below the chamfer the point of the tool runs (its very tip does not cut well)'),
  direction: wallFinish.direction,
});

const MillEngrave = z.object({
  type: z.literal('mill_engrave'),
  ...common,
  ...angles,
  text: z.string().min(1).max(200),
  x: mm.describe('Start of the baseline'),
  y: mm,
  height: pos.default(6).describe('Height of the capitals, mm'),
  depth: pos.max(3).default(0.2).describe('How deep the strokes are cut'),
  angle: z.number().default(0).describe('Turned by this many degrees (counter-clockwise)'),
  spacing: z.number().min(0.5).max(4).default(1).describe('Letter spacing (1: normal)'),
  zTop: mm.optional(),
  follow: z.boolean().default(false).describe('Follow the top as it was measured on the machine (the probed points kept with the job): the depth is kept against the real surface, for engraving on stock that is not flat'),
});

const MillThread = z.object({
  type: z.literal('mill_thread'),
  ...common,
  ...angles,
  cx: mm.optional(),
  cy: mm.optional(),
  circles,
  pattern,
  diameter: pos.describe('Nominal thread diameter (M8: 8)'),
  pitch: pos,
  zBottom: mm.describe('Where the thread ends (negative)'),
  zTop: mm.optional(),
  side: z.enum(['internal', 'external']).default('internal').describe('internal: in a hole already drilled to the core diameter; external: on a boss already milled to the nominal diameter'),
  hand: z.enum(['right', 'left']).default('right'),
  passes: z.number().int().min(1).max(8).default(2).describe('Radial passes to full depth'),
});

export const Operation = z.discriminatedUnion('type', [
  LatheFace,
  LatheTurn,
  LatheProfile,
  LatheChamfer,
  LatheGroove,
  LathePartoff,
  LatheBore,
  LatheThread,
  LatheDrill,
  MillFace,
  MillPocketRect,
  MillPocketCircle,
  MillContourRect,
  MillContour,
  MillPocket,
  MillDrill,
  MillSlot,
  MillSpot,
  MillChamfer,
  MillEngrave,
  MillThread,
]);
export type Operation = z.infer<typeof Operation>;
export type OperationInput = z.input<typeof Operation>;
export type OpType = Operation['type'];

export const OP_MACHINE: Record<OpType, MachineKind> = {
  lathe_face: 'lathe',
  lathe_turn: 'lathe',
  lathe_profile: 'lathe',
  lathe_chamfer: 'lathe',
  lathe_groove: 'lathe',
  lathe_partoff: 'lathe',
  lathe_bore: 'lathe',
  lathe_thread: 'lathe',
  lathe_drill: 'lathe',
  mill_face: 'mill',
  mill_pocket_rect: 'mill',
  mill_pocket_circle: 'mill',
  mill_contour_rect: 'mill',
  mill_contour: 'mill',
  mill_pocket: 'mill',
  mill_drill: 'mill',
  mill_slot: 'mill',
  mill_spot: 'mill',
  mill_chamfer: 'mill',
  mill_engrave: 'mill',
  mill_thread: 'mill',
};

/** Which tool types each operation can use. */
export const OP_TOOLS: Record<OpType, ToolType[]> = {
  lathe_face: ['turning'],
  lathe_turn: ['turning'],
  lathe_profile: ['turning'],
  lathe_chamfer: ['turning'],
  lathe_groove: ['grooving'],
  lathe_partoff: ['grooving'],
  lathe_bore: ['boring'],
  lathe_thread: ['threading'],
  lathe_drill: ['drill'],
  mill_face: ['endmill'],
  mill_pocket_rect: ['endmill'],
  mill_pocket_circle: ['endmill'],
  mill_contour_rect: ['endmill'],
  mill_contour: ['endmill'],
  mill_pocket: ['endmill'],
  mill_drill: ['drill', 'endmill'],
  mill_slot: ['endmill'],
  mill_spot: ['chamfer'],
  mill_chamfer: ['chamfer'],
  mill_engrave: ['chamfer', 'endmill'],
  mill_thread: ['threadmill'],
};

/**
 * What was measured on the machine for this setup (mill), applied when the G-code is written: the
 * block as it really sits, not as it was drawn. It belongs to one clamping: forget it when the
 * block is taken out.
 */
const Measured = z.object({
  /** The block's front edge against the machine's X, degrees (counter-clockwise from above): the toolpath is turned by it about X0 Y0. */
  angle: z.number().min(-5).max(5).default(0),
  /** The top as touched, work coordinates: operations with `follow` keep their depth against it. */
  top: z.array(z.object({ x: mm, y: mm, z: mm })).max(400).default([]),
});

/**
 * How the block is turned from one setup to the next, as the operator does it standing in front
 * of the machine (X to the right, Y away, Z up):
 * over-y: flipped over left to right (the front stays the front); over-x: flipped over front to
 * back (the left stays left); front-up, back-up, left-up, right-up: stood up so that this face of
 * the block as it lay is now on top; quarter: turned a quarter counter-clockwise on the table.
 */
export const Turn = z.enum(['none', 'over-y', 'over-x', 'front-up', 'back-up', 'left-up', 'right-up', 'quarter']);
export type Turn = z.infer<typeof Turn>;

/**
 * Which piece of the setup before a setup's block is: its size there (as it lay), the place of
 * its front-left corner and of its top, in that setup's coordinates. With it the part is carried
 * over the turn as it was left, cuts and all; without it the setup starts from a plain block.
 */
export const CarriedFrom = z.object({ x: pos, y: pos, z: pos, ox: mm, oy: mm, oz: mm });
export type CarriedFrom = z.infer<typeof CarriedFrom>;

/** What belongs to one clamping of the part: the block as it lies, what is cut, what holds it. */
export const SetupPart = z.object({
  name: z.string().min(1).max(60),
  turn: Turn.default('none'),
  from: CarriedFrom.optional(),
  stock: Stock,
  operations: z.array(Operation).default([]),
  obstacles: z.array(Obstacle).default([]),
  notes: z.string().optional(),
  measured: Measured.optional(),
});
export type SetupPart = z.infer<typeof SetupPart>;

/** A dimension the user stated (the part contract), held against the finished part by the checks. Lathe only, diameters only for now. */
const Intent = z.object({
  id: z.string().optional(),
  kind: z.literal('diameter'),
  /** Where along the part (Z, mm): inside the diameter, not on its shoulder. */
  at: z.number(),
  /** The diameter asked for, mm. */
  value: pos,
  /** How far the part may be off, mm (± on the diameter); default INTENT_TOL. */
  tol: z.number().nonnegative().optional(),
  /** The words it came from ("pin Ø20 h9"). */
  source: z.string().optional(),
});

export const Job = z.object({
  name: z.string(),
  machine: Machine,
  tools: z.array(Tool),
  stock: Stock,
  operations: z.array(Operation),
  /** Imported drawings that operations refer to. */
  shapes: z.array(Shape).default([]),
  /** Clamps, vise jaws: the checks keep every move of the tool clear of them (mill). */
  obstacles: z.array(Obstacle).default([]),
  /** Workpiece material: sets speeds, feeds and depth of cut. */
  workMaterial: MaterialId.default('aluminium'),
  /** The grade or notes, free text (e.g. "6082 T6"), shown to the agent. */
  material: z.string().optional(),
  /** How the work is held and anything else to remember at the machine, free text; printed on the setup sheet. */
  notes: z.string().optional(),
  measured: Measured.optional(),
  /** The part contract: dimensions the user stated; one that the finished part misses is an error. */
  intent: z.array(Intent).default([]),
  /**
   * A part made in several clampings (mill). The job's own stock, operations, obstacles, notes and
   * measurements are those of the setup in hand; the others wait here, in order, with the place
   * of the one in hand among them. Machine, tools, material and drawings are shared.
   */
  setups: z
    .object({
      /** Where the setup in hand comes in the order (0: first). */
      at: z.number().int().min(0),
      ...SetupPart.pick({ name: true, turn: true, from: true }).shape,
      others: z.array(SetupPart).max(11),
    })
    .optional(),
});
export type Job = z.infer<typeof Job>;
export type JobInput = z.input<typeof Job>;
