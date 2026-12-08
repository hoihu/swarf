/**
 * Proven on this setup: after one clean first run, swarf remembers that this program was run on
 * this setup. The key is everything that changes what the machine does with the program: the exact
 * text, the machine profile (all but its name), the tools the program uses, the stock, the clamps
 * and which setup of the job this is. Labels that do not reach the text (job name, notes, tools it
 * does not use) leave it as it is. Display only: a proven program gets no check, stop or gate less.
 */
import type { Job } from './schema.ts';
import type { Program } from './program.ts';

/** JSON with the keys of every object in order, so that equal values give equal text. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}

/** FNV-1a, 32 bits, from a seed. */
function fnv(text: string, seed: number): string {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(16).padStart(8, '0');
}

/** The key of `text` (the program as checked and run, after measured alignment) on the job's setup: 16 hex digits. */
export function provenKey(job: Job, program: Program, text: string): string {
  const used = new Set(program.segments.map((s) => s.tool));
  const { name: _name, ...machine } = job.machine;
  const s = canonical({
    machine,
    tools: job.tools.filter((t) => used.has(t.id)).sort((a, b) => a.id - b.id),
    stock: job.stock,
    obstacles: job.obstacles,
    setup: job.setups?.at ?? null,
    text,
  });
  return fnv(s, 0x811c9dc5) + fnv(s, 0x9747b28c);
}
