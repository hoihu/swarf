/**
 * Machine templates: the mills a new job can start from. A template is a `Machine` as typed in
 * (parsed with the real schema, so its defaults apply), where its numbers come from (`sources`)
 * and which of them nobody has measured yet (`verify`: to read from the machine, `$$` / `$I`).
 * A number that is not the generic mill's needs a source (test/templates.test.ts enforces it).
 */
import { z } from 'zod';
import { Machine, type Job } from './schema.ts';

export interface MachineTemplate {
  id: string;
  name: string;
  /** One line under the choice. */
  summary: string;
  /** The machine without what only the user can know (`KEPT`), so a template cannot carry them. */
  machine: Omit<z.input<typeof Machine>, Kept> & { kind: 'mill' };
  sources: { label: string; url: string }[];
  /** Values to check on the machine, as plain sentences. */
  verify: string[];
}

/** Kept from the job's machine when a template is applied: the hardware and wiring the user typed in. */
const KEPT = ['rotary', 'functions', 'controller', 'spindleNose'] as const;
type Kept = (typeof KEPT)[number];

/** The generic hobby mill as typed in; the Richner mills keep what their makers do not publish. */
const TEMPLATE_BASE = {
  kind: 'mill' as const,
  name: 'grblHAL mill',
  envelope: { min: { x: -30, y: -30, z: -80 }, max: { x: 300, y: 200, z: 60 } },
  minRpm: 500,
  maxRpm: 6000,
  maxFeed: 2000,
  rapidRate: 3000,
  xMode: 'diameter' as const,
  spindleSync: false,
  clearance: 2,
  accel: 300,
  junctionDeviation: 0.01,
  arcTolerance: 0.005,
};

/**
 * A Richner Precision BLOQ mill (richner-precision.ch, read 2026-12-05) with one of its two
 * spindles. Only travel, feed and spindle rpm are published; the rest stays the generic mill's.
 * The envelope is the generic mill's work-zero convention (X/Y 30 mm in from the travel's min
 * end, Z0 80 mm above the bottom of Z) cut to the published travel, so it is never larger.
 */
function richner(key: string, model: string, url: string, [tx, ty, tz]: [number, number, number], gantry: number, spindle: 'steel' | 'standard'): MachineTemplate {
  const steel = spindle === 'steel';
  const maxRpm = steel ? 6000 : 18000;
  const m = TEMPLATE_BASE;
  return {
    id: `richner-${key}-${spindle}`,
    name: `Richner ${model}, ${steel ? 'steel spindle 6000 rpm' : 'standard spindle 18000 rpm'}`,
    summary: `${tx} × ${ty} × ${tz} mm travel, ${gantry} mm under the gantry, feed up to 8 m/min, ` +
      (steel ? '1 kW servo steel spindle up to 6000 rpm, ER32.' : '1.5 kW spindle up to 18000 rpm, ER20.') +
      (key === 'bloq53' ? ' The optional 70 mm harmonic-drive rotary: type its chuck Ø and length in Rotary settings.' : ''),
    machine: {
      ...m,
      name: `Richner ${model}`,
      envelope: { min: { ...m.envelope.min }, max: { x: m.envelope.min.x + tx, y: m.envelope.min.y + ty, z: m.envelope.min.z + tz } },
      maxRpm,
      maxFeed: 8000,
      // published: 1.0 kW servo; 1.5 kW on an Eaton frequency inverter, fan-cooled. No base rpm.
      spindlePower: steel ? { kw: 1, constantTorque: true } : { kw: 1.5, constantTorque: false },
    },
    sources: [{ label: `Richner Precision, ${model}`, url }],
    verify: [
      `Travel: the envelope assumes work zero ${-m.envelope.min.x} mm in from X and Y min and Z0 ${-m.envelope.min.z} mm above the bottom of Z; set it to where your zero sits ($130–$132, soft limits $20).`,
      `Rapid rate (${m.rapidRate} mm/min, generic) and acceleration (${m.accel} mm/s², generic) are not published: read $110–$112 and $120–$122.`,
      `Lowest spindle speed: the site says 0 rpm; the generic ${m.minRpm} rpm is kept, check $31.`,
      `Spindle base rpm is not published: until it is typed in Machine settings, the ${steel ? '1 kW' : '1.5 kW'} is taken as reached only at ${maxRpm} rpm, so feeds at low rpm are lowered more than the spindle may need${steel ? ' (the site says up to 14× the standard spindle\'s torque: ask Richner for the servo\'s rated torque and speed)' : ''}.`,
      'Which outputs drive flood, mist and aux, and the spindle-nose Ø, are not published: set them in Outputs and Machine settings.',
      'Rigidity stays Standard: the cast frame is stiff, but the axis drives are small servos and nothing has been cut on this machine yet; choose Rigid in Machine settings once test cuts are clean.',
      ...(key === 'bloq53' ? ['The rotary (harmonic drive, 70 mm, optional 3-jaw chuck) is not taken from a template: type the chuck diameter and length in Rotary settings.'] : []),
    ],
  };
}

const TEMPLATES: MachineTemplate[] = [
  {
    id: 'generic-mill',
    name: 'Generic hobby mill',
    summary: 'A small grblHAL mill with cautious limits: 330 × 230 × 140 mm of travel, 500–6000 rpm, feed up to 2000 mm/min. Type in your own.',
    machine: TEMPLATE_BASE,
    sources: [],
    verify: [],
  },
  richner('bloq53', 'BLOQ 5³', 'https://www.richner-precision.ch/BLOQ-Mills/BLOQ53/', [350, 200, 150], 140, 'steel'),
  richner('bloq53', 'BLOQ 5³', 'https://www.richner-precision.ch/BLOQ-Mills/BLOQ53/', [350, 200, 150], 140, 'standard'),
  richner('bloq43', 'BLOQ 4³', 'https://richner-precision.ch/BLOQ-Mills/BLOQ43/', [250, 162, 150], 120, 'steel'),
  richner('bloq43', 'BLOQ 4³', 'https://richner-precision.ch/BLOQ-Mills/BLOQ43/', [250, 162, 150], 120, 'standard'),
];

export const listTemplates = (): readonly MachineTemplate[] => TEMPLATES;

/** The machine a new mill job starts with: the generic template. */
export const MILL: Machine = Machine.parse(TEMPLATES[0]!.machine);

/**
 * The job on the template's machine. What a template cannot know is kept from the job's machine
 * as it is (`KEPT`: the rotary or none, the outputs wiring, the controller, the spindle nose or
 * none); every other field is the template's. The rest of the job is untouched. Throws on an
 * unknown id, a lathe job or a machine the schema refuses; the checks judge the result as usual.
 */
export function applyTemplate(job: Job, id: string, from: readonly Pick<MachineTemplate, 'id' | 'machine'>[] = TEMPLATES): Job {
  const t = from.find((x) => x.id === id);
  if (!t) throw new Error(`No machine template "${id}".`);
  if (job.machine.kind !== 'mill') throw new Error('Machine templates are for a mill job only.');
  const kept = Object.fromEntries(KEPT.filter((k) => job.machine[k] !== undefined).map((k) => [k, job.machine[k]]));
  const rest = Object.fromEntries(Object.entries(t.machine).filter(([k]) => !(KEPT as readonly string[]).includes(k)));
  return { ...job, machine: Machine.parse({ ...rest, ...kept }) };
}
