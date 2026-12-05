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

const TEMPLATES: MachineTemplate[] = [
  {
    id: 'generic-mill',
    name: 'Generic hobby mill',
    summary: 'A small grblHAL mill with cautious limits: 330 × 230 × 140 mm of travel, 500–6000 rpm, feed up to 2000 mm/min. Type in your own.',
    machine: {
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
    },
    sources: [],
    verify: [],
  },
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
