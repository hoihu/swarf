/**
 * Holes at any angle on round stock (indexed work): `a` and `around` on mill_drill and mill_spot.
 * Goldens "collar with 3 set-screw holes" and "pin with holes at 0° and 90°"; A turns only after a
 * rise to the clear height; the positive approach only when arriving backwards; a start in the
 * middle says A before it cuts; `a` on a block job and an angle outside the travel are errors.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES, Job, RotaryMaterial, analyze, emit, lintGcode, openJobFile, runnable, simulate, type Program } from '../src/index.ts';
import { walk } from '../src/program.ts';
import { rotaryOf } from '../src/ops/context.ts';

const read = (name: string) => openJobFile(readFileSync(new URL(`parts/mill/${name}.json`, import.meta.url), 'utf8'));
const errors = (d: { severity: string; code: string }[]) => d.filter((x) => x.severity === 'error').map((x) => x.code);
/** The angles of the `G0 A…` lines, in order. */
const anglesIn = (text: string) => [...text.matchAll(/^G0 A(-?[\d.]+)$/gm)].map((m) => Number(m[1]));
const lint = (job: Job, text: string) => lintGcode(text, 'mill', { rotary: { letter: 'A', travel: job.machine.rotary!.travel, clear: rotaryOf(job)!.clear } });

describe.each([
  { name: 'collar-set-screws', labels: ['at 0°, 120°, 240°', 'at 0°, 120°, 240°'], near: ['op1', 'op2'] },
  { name: 'pin-two-angles', labels: ['at 0°', 'at 90°', 'at 0°', 'at 90°'], near: ['op1', 'op3'] },
])('golden $name', ({ name, labels, near }) => {
  const job = read(name);
  const a = analyze(job);
  const { text } = emit(job, a.program);

  it('passes the checks, lints clean and the gate passes it', () => {
    // warnings: only cuts within a collet nut of the jaws, no holder given (ROTARY_NEAR_CHUCK)
    expect(a.diagnostics.filter((d) => d.severity !== 'note').map((d) => [d.code, d.opId])).toEqual(near.map((id) => ['ROTARY_NEAR_CHUCK', id]));
    expect(lint(job, text)).toEqual([]);
    const r = runnable(job, a);
    expect(r.ok && r.text).toBe(text);
  });

  it('writes the pinned G-code', async () => {
    await expect(text).toMatchFileSnapshot(`parts/mill/${name}.nc`);
  });

  it('says the angles in the labels, within 0…360 and in order', () => {
    const said = a.program.segments.map((s) => s.label.slice(s.label.lastIndexOf(', at ') + 2));
    expect(said).toEqual(labels);
    for (const l of said) {
      const at = [...l.matchAll(/([\d.]+)°/g)].map((m) => Number(m[1]));
      for (const [i, x] of at.entries()) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThan(360);
        if (i) expect(x).toBeGreaterThan(at[i - 1]!);
      }
    }
  });

  it('turns A only standing still at or above the clear height', () => {
    const clear = rotaryOf(job)!.clear;
    let turns = 0;
    for (const { from, a: at, move } of walk(a.program))
      if (move.type === 'rapid' && move.a !== undefined && move.a !== at) {
        turns++;
        expect(move.to).toEqual(from);
        expect(from.z).toBeGreaterThanOrEqual(clear);
      }
    expect(turns).toBeGreaterThan(0);
  });
});

describe('the collar: three holes round', () => {
  const job = read('collar-set-screws');
  const a = analyze(job);
  const text = emit(job, a.program).text;

  it('turns 0 → 120 → 240, then back to 0 for the drill, arriving forwards (5° short, then on)', () => {
    // A0 at the start, the spot's turns, A240 said again at the tool change (from 235), then back round to 0
    expect(anglesIn(text)).toEqual([0, 120, 240, 235, 240, -5, 0, 120, 240]);
  });

  it('drills each hole at its own angle: the bar beside them is left', () => {
    const m = a.material as RotaryMaterial;
    for (const at of [0, 120, 240]) expect(m.topAt(15, 0, at)).toBeLessThan(3.6);
    expect(m.topAt(15, 0, 60)).toBeCloseTo(10, 1);
    expect(m.topAt(5, 0, 120)).toBeCloseTo(10, 1);
  });

  it('streams with an index low: both the checks and the lint refuse it', () => {
    // the rise before the turn to 120 made a drop to Z11, inside the bar's swing plus the clearance
    const p = structuredClone(a.program) as Program;
    const moves = p.segments[0]!.moves;
    const k = moves.findIndex((m) => m.type === 'rapid' && m.a === 120);
    const low = { ...moves[k]!.to, z: 11 };
    moves.splice(k - 1, 2, { type: 'rapid', to: low }, { type: 'rapid', to: low, a: 120 });
    expect(errors(simulate(job, p).diagnostics)).toContain('INDEX_LOW');
    expect(lint(job, emit(job, p).text).map((l) => l.code)).toContain('A_LOW');
  });
});

describe('the positive approach', () => {
  const job = read('pin-two-angles');
  const text = emit(job, analyze(job).program).text;

  it('appears only when arriving backwards', () => {
    // 0 → 90 forwards: straight there; 90 again after the tool change from 85; 90 → 0 backwards: past to -5, then on to 0
    expect(anglesIn(text)).toEqual([0, 90, 85, 90, -5, 0, 90]);
  });

  it('is off with approach direct', () => {
    const j = read('pin-two-angles');
    j.machine.rotary!.approach = 'direct';
    expect(anglesIn(emit(j, analyze(j).program).text)).toEqual([0, 90, 90, 0, 90]);
  });

  it('goes the machine’s positive way when +A turns the top to the front', () => {
    const j = read('pin-two-angles');
    j.machine.rotary!.positive = 'top-to-front';
    // written negated: 0 → -90 is backwards for the machine, so it goes to -95 first (after the tool change too)
    expect(anglesIn(emit(j, analyze(j).program).text)).toEqual([0, -95, -90, -95, -90, 0, -95, -90]);
  });
});

describe('starting in the middle', () => {
  it('at the third hole, says A before it cuts', () => {
    const job = read('collar-set-screws');
    const drill = job.operations[1] as Extract<Job['operations'][number], { type: 'mill_drill' }>;
    job.operations = [0, 120, 240].map((at, i) => ({ ...drill, id: `op${i + 1}`, around: undefined, a: at }));
    const a = analyze(job);
    const r = runnable(job, a, { fromSegment: 2 });
    expect(r.ok).toBe(true);
    const text = r.ok ? r.text : '';
    const firstCut = text.split('\n').findIndex((l) => l.startsWith('G1 '));
    const said = text.split('\n').slice(0, firstCut).filter((l) => /^G0 A/.test(l));
    expect(said.at(-1)).toBe('G0 A240');
    expect(said[0]).toBe('G0 A120');
  });
});

describe('angles that are refused', () => {
  it('a or around on a block job is OP_NEEDS_ROTARY', () => {
    const job = EXAMPLES.mill();
    const k = job.operations.findIndex((o) => o.type === 'mill_drill');
    job.operations[k] = { ...(job.operations[k] as Extract<Job['operations'][number], { type: 'mill_drill' }>), a: 90 };
    expect(errors(analyze(job).diagnostics)).toEqual(['OP_NEEDS_ROTARY']);
    job.operations[k] = { ...(job.operations[k] as Extract<Job['operations'][number], { type: 'mill_drill' }>), a: undefined, around: { count: 2, start: 0 } };
    expect(errors(analyze(job).diagnostics)).toEqual(['OP_NEEDS_ROTARY']);
  });

  it('an angle outside the rotary’s travel is A_RANGE', () => {
    const job = read('collar-set-screws');
    job.machine.rotary!.travel = { min: 0, max: 180 };
    expect(errors(analyze(job).diagnostics)).toContain('A_RANGE');
  });

  it('a and around together are refused', () => {
    const job = read('pin-two-angles');
    job.operations[0] = { ...(job.operations[0] as Extract<Job['operations'][number], { type: 'mill_spot' }>), around: { count: 2, start: 0 } };
    expect(errors(analyze(job).diagnostics)).toContain('OP_INVALID');
  });

  it('an operation left out for an error leaves the angle as it was: the next still turns', () => {
    const job = read('pin-two-angles');
    const drill = job.operations[3] as Extract<Job['operations'][number], { type: 'mill_drill' }>;
    job.operations = [{ ...drill, id: 'bad', zTop: -10 }, { ...drill, id: 'ok' }];
    const a = analyze(job);
    expect(a.diagnostics.find((d) => d.opId === 'bad')?.code).toBe('OP_INVALID');
    expect(anglesIn(emit(job, a.program).text)).toEqual([0, 90]);
  });

  it('around runs its angles rising from 0', () => {
    const job = read('collar-set-screws');
    job.operations = [{ ...job.operations[0]!, around: { count: 3, start: 300 } } as Job['operations'][number]];
    const a = analyze(job);
    expect(a.program.segments[0]!.label).toMatch(/at 60°, 180°, 300°$/);
    expect(anglesIn(emit(job, a.program).text)).toEqual([0, 60, 180, 300]);
  });

  it('angles are taken round to 0…360', () => {
    const job = read('pin-two-angles');
    job.operations = job.operations.slice(0, 1).map((o) => ({ ...o, a: -270 }) as Job['operations'][number]);
    expect(analyze(job).program.segments[0]!.label).toMatch(/at 90°$/);
  });
});

describe('after a tool change (A5b)', () => {
  /** The lines from the last M0 to the X/Y move home: what says A again. */
  const afterM0 = (text: string) => {
    const lines = text.split('\n');
    const k = lines.lastIndexOf('M0');
    const end = lines.findIndex((l, i) => i > k && /^G0 X/.test(l));
    return lines.slice(k + 4, end);
  };
  const pin = (r: Partial<NonNullable<Job['machine']['rotary']>> = {}) => {
    const j = read('pin-two-angles');
    j.machine.rotary = { ...j.machine.rotary!, ...r };
    return j;
  };
  const clean = (j: Job) => {
    const a = analyze(j);
    expect(errors(a.diagnostics)).toEqual([]);
    const text = emit(j, a.program).text;
    expect(lint(j, text)).toEqual([]);
    const r = runnable(j, a);
    expect(r.ok && r.text).toBe(text);
    return text;
  };

  it('comes back onto the angle from the positive side: 5° short, then on', () => {
    expect(afterM0(clean(pin()))).toEqual(['G0 A85', 'G0 A90']);
  });

  it('top-to-front: the signs flipped', () => {
    expect(afterM0(clean(pin({ positive: 'top-to-front' })))).toEqual(['G0 A-95', 'G0 A-90']);
  });

  it('the passing angle clamped to the travel’s min, a plain move when the angle is at min', () => {
    expect(afterM0(clean(pin({ positive: 'top-to-front', travel: { min: -92, max: 10 } })))).toEqual(['G0 A-92', 'G0 A-90']);
    expect(afterM0(clean(pin({ positive: 'top-to-front', travel: { min: -90, max: 10 } })))).toEqual(['G0 A-90']);
  });

  it('approach direct: the text as before, one plain move', () => {
    const j = pin({ approach: 'direct' });
    const text = clean(j);
    expect(afterM0(text)).toEqual(['G0 A90']);
    // the first load is as it was too
    expect(text.split('\n').slice(14, 16)).toEqual(['G0 A0', 'G0 X25 Y0']);
  });
});
