/**
 * Round stock in the rotary (A12): the tailstock check, the overhang note, and the setup sheet's
 * rotary page (where the zero is, which way A turns, the angles in order, the clear height).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { analyze, openJobFile, reviewJob, setupSheet, type Job } from '../src/index.ts';
import { rotaryOf } from '../src/ops/context.ts';

const read = (name: string) => openJobFile(readFileSync(new URL(`parts/mill/${name}.json`, import.meta.url), 'utf8'));
const errors = (job: Job) => analyze(job).diagnostics.filter((d) => d.severity === 'error').map((d) => d.code);
const notes = (job: Job) => reviewJob(job, analyze(job)).filter((n) => n.code === 'ROTARY_OVERHANG');
const withTailstock = (job: Job, diameter = 30, length = 50): Job => ({ ...job, machine: { ...job.machine, rotary: { ...job.machine.rotary!, tailstock: { diameter, length } } } });

describe('the tailstock', () => {
  /** The pin with its hole drilled past the bar's free end (X40), on the axis: where the centre is. */
  const intoCentre = (): Job => {
    const job = read('cross-drilled-pin');
    const drill = job.operations[1] as Extract<Job['operations'][number], { type: 'mill_drill' }>;
    return { ...job, operations: [{ ...drill, points: [{ x: 41, y: 0 }] }] };
  };

  it('a cut into the tailstock centre is TAILSTOCK; the same job without a tailstock is not an error', () => {
    expect(errors(withTailstock(intoCentre()))).toContain('TAILSTOCK');
    expect(errors(intoCentre())).toEqual([]);
  });

  it('the pin as drawn, on the bar, is clear of the tailstock', () => {
    expect(errors(withTailstock(read('cross-drilled-pin')))).toEqual([]);
  });

  it('the tool turns A and waits above the tailstock when it is the largest', () => {
    const job = withTailstock(read('cross-drilled-pin'), 80);
    expect(rotaryOf(job)!.clear).toBe(42);
    expect(analyze(job).program.home.z).toBeGreaterThanOrEqual(42);
  });
});

describe('review: the bar out of the jaws', () => {
  const long = (length: number): Job => {
    const job = read('cross-drilled-pin');
    return { ...job, stock: { kind: 'round', diameter: 12, length } };
  };

  it('more than 4 diameters out with no tailstock gets a note with the numbers', () => {
    const n = notes(long(60));
    expect(n.length).toBe(1);
    expect(n[0]!.message).toMatch(/60 mm out of the jaws, 5\.0 times its Ø12/);
  });

  it('stays quiet at 4 diameters or less, or with a tailstock', () => {
    expect(notes(long(48))).toEqual([]);
    expect(notes(read('cross-drilled-pin'))).toEqual([]);
    expect(notes(withTailstock(long(60)))).toEqual([]);
  });
});

describe('setup sheet: the rotary page', () => {
  it('the hex: zero, which way A turns, the angles in order, the clear height', () => {
    const job = read('hex-flats');
    const s = setupSheet(job, analyze(job));
    expect(s.zero).toEqual(["X0: the bar's left end, at the jaw face", 'Y0 Z0: on the axis of rotation (find it by touching the bar)', 'A0: where you set it']);
    expect(s.rotary).toEqual({
      letter: 'A',
      direction: '+A turns the top of the part to the back (away from you)',
      angles: [0, 60, 120, 180, 240, 300],
      clear: 32,
    });
  });

  it('the angles as the machine is told them when +A turns the top to the front', () => {
    const job = read('hex-flats');
    job.machine.rotary = { ...job.machine.rotary!, positive: 'top-to-front' };
    const s = setupSheet(job, analyze(job));
    expect(s.rotary!.angles).toEqual([0, -60, -120, -180, -240, -300]);
    expect(s.rotary!.direction).toBe('+A turns the top of the part to the front (towards you)');
  });

  it('block and lathe jobs have no rotary page', async () => {
    const { EXAMPLES } = await import('../src/index.ts');
    expect(setupSheet(EXAMPLES.mill(), analyze(EXAMPLES.mill())).rotary).toBeNull();
    expect(setupSheet(EXAMPLES.lathe(), analyze(EXAMPLES.lathe())).rotary).toBeNull();
  });
});

describe('setup sheet: how far the tool sticks out on round stock', () => {
  /** "goes to Z…: at least N mm out of the holder" → [Z, N] */
  const reach = (s: string) => {
    const m = /goes to Z([+-]?[\d.]+): at least (-?[\d.]+) mm out of the holder/.exec(s);
    if (!m) throw new Error(`no reach in "${s}"`);
    return [Number(m[1]), Number(m[2])] as const;
  };

  it('the holder clears the top of the bar, the chuck and a tailstock: never a negative stick-out', () => {
    for (const name of ['cross-drilled-pin', 'collar-set-screws', 'hex-flats', 'knob-flutes', 'pin-two-angles', 'shaft-keyway']) {
      for (const job of [read(name), withTailstock(read(name), 90)]) {
        const rot = rotaryOf(job)!;
        const top = Math.max(rot.bar.r, rot.chuck.r, rot.tail?.r ?? 0);
        for (const t of setupSheet(job, analyze(job)).tools) {
          const [zMin, out] = reach(t.reach);
          expect(out, `${name} T${t.id}`).toBeGreaterThan(0);
          expect(out, `${name} T${t.id}`).toBeGreaterThanOrEqual(top - zMin);
        }
      }
    }
  });

  it('the pin: the chamfer mill must stand out past the Ø60 chuck, not just to the axis', () => {
    const s = setupSheet(read('cross-drilled-pin'), analyze(read('cross-drilled-pin')));
    // the chuck's top at Z+30, the chamfer down to Z+3.25: 26.75, rounded up, and 2 mm to spare
    expect(s.tools.map((t) => t.reach)).toEqual([
      'goes to Z+3.25: at least 29 mm out of the holder',
      'goes to Z-7: at least 39 mm out of the holder',
    ]);
  });

  it('a block job asks for the same stick-out as before', () => {
    const job = read('tapped-block');
    expect(setupSheet(job, analyze(job)).tools.map((t) => t.reach)).toEqual([
      'goes to Z0: at least 2.5 mm out of the holder',
      'goes to Z-3: at least 5.5 mm out of the holder',
      'goes to Z-13: at least 15.5 mm out of the holder',
      'goes to Z-10: at least 12.5 mm out of the holder',
    ]);
  });
});
