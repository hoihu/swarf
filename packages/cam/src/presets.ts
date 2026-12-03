/**
 * Starting points: a small grblHAL lathe and mill with a basic tool table, and an example job
 * for each. The tools carry no cutting data of their own: speeds, feeds and depth of cut come
 * from the job's workpiece material (materials.ts); set a tool's values to override.
 */
import { Job, Rotary, STARTING_FUNCTIONS, type JobInput, type Machine, type Tool } from './schema.ts';

const LATHE: Machine = {
  kind: 'lathe',
  name: 'grblHAL lathe',
  envelope: { min: { x: -1, y: 0, z: -200 }, max: { x: 70, y: 0, z: 60 } },
  minRpm: 80,
  maxRpm: 2500,
  maxFeed: 1500,
  rapidRate: 3000,
  xMode: 'diameter',
  spindleSync: false,
  chuckDiameter: 100,
  clearance: 2,
  accel: 200,
  junctionDeviation: 0.01,
  arcTolerance: 0.005,
  functions: STARTING_FUNCTIONS(),
  controller: { m7: true, unmapped: 'warning' },
};

export const MILL: Machine = {
  kind: 'mill',
  name: 'grblHAL mill',
  envelope: { min: { x: -30, y: -30, z: -80 }, max: { x: 300, y: 200, z: 60 } },
  minRpm: 500,
  maxRpm: 6000,
  maxFeed: 2000,
  rapidRate: 3000,
  xMode: 'diameter',
  spindleSync: false,
  clearance: 2,
  accel: 300,
  junctionDeviation: 0.01,
  arcTolerance: 0.005,
  functions: STARTING_FUNCTIONS(),
  controller: { m7: true, unmapped: 'warning' },
};

/** The mill with a rotary of the chuck size typed in: Z may go down to minus the chuck radius (below the axis). */
export function millWithRotary(chuckDiameter: number, chuckLength: number): Machine {
  const rotary = Rotary.parse({ chuckDiameter, chuckLength });
  return { ...MILL, name: 'grblHAL mill with rotary', envelope: { ...MILL.envelope, min: { ...MILL.envelope.min, z: -chuckDiameter / 2 } }, rotary };
}

const LATHE_TOOLS: Tool[] = [
  { id: 1, name: 'Turning, CCMT 09 R0.4 carbide', type: 'turning', edgeLength: 3, noseRadius: 0.4 },
  { id: 2, name: 'Parting blade 2 mm', type: 'grooving', width: 2 },
  { id: 3, name: 'Drill Ø6 HSS', type: 'drill', diameter: 6, fluteLength: 50 },
  { id: 4, name: 'Threading insert 60°, 16ER', type: 'threading', edgeLength: 1.5 },
  { id: 5, name: 'Boring bar, min. bore Ø10', type: 'boring', internal: true, diameter: 10, fluteLength: 30, noseRadius: 0.2, edgeLength: 2 },
  { id: 6, name: 'Internal threading bar 60°, min. bore Ø12', type: 'threading', internal: true, diameter: 12, fluteLength: 25, edgeLength: 1.5 },
];

export const MILL_TOOLS: Tool[] = [
  { id: 1, name: 'Endmill Ø6 3F carbide', type: 'endmill', diameter: 6, flutes: 3, fluteLength: 15, centerCutting: true },
  { id: 2, name: 'Endmill Ø10 3F carbide', type: 'endmill', diameter: 10, flutes: 3, fluteLength: 22, centerCutting: true },
  { id: 3, name: 'Drill Ø5 HSS', type: 'drill', diameter: 5, fluteLength: 40 },
  { id: 4, name: 'Chamfer mill Ø6 90° carbide', type: 'chamfer', diameter: 6, flutes: 2, angle: 90 },
];

const latheExample: JobInput = {
  name: 'Pin Ø20',
  machine: LATHE,
  tools: LATHE_TOOLS,
  stock: { kind: 'bar', diameter: 25, stickout: 60, front: 1 },
  workMaterial: 'aluminium',
  material: '6082',
  operations: [
    { id: 'op1', type: 'lathe_face', tool: 1, z: 0 },
    { id: 'op2', type: 'lathe_turn', tool: 1, diameter: 20, zEnd: -30 },
    { id: 'op3', type: 'lathe_chamfer', tool: 1, diameter: 20, z: 0, size: 1 },
    { id: 'op4', type: 'lathe_partoff', tool: 2, z: -38 },
  ],
};

const millExample: JobInput = {
  name: 'Plate with pocket',
  machine: MILL,
  tools: MILL_TOOLS,
  stock: { kind: 'block', x: 80, y: 50, z: 15, top: 0.5 },
  workMaterial: 'aluminium',
  material: '6082',
  operations: [
    { id: 'op1', type: 'mill_face', tool: 2, z: 0 },
    { id: 'op2', type: 'mill_pocket_rect', tool: 1, x: 20, y: 15, w: 40, h: 20, zBottom: -5, zTop: 0, finish: 0.2 },
    { id: 'op3', type: 'mill_drill', tool: 3, points: [{ x: 8, y: 8 }, { x: 72, y: 8 }, { x: 72, y: 42 }, { x: 8, y: 42 }], zBottom: -16, zTop: 0, peck: 4 },
  ],
};

export const EXAMPLES = { lathe: () => Job.parse(latheExample), mill: () => Job.parse(millExample) };

/** An empty job for a machine kind (its tools and example stock, no operations). */
export function emptyJob(kind: 'lathe' | 'mill'): Job {
  const j = EXAMPLES[kind]();
  return { ...j, name: 'New job', operations: [] };
}
