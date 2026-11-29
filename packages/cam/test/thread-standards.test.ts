import { describe, expect, it } from 'vitest';
import { withOps } from './support/fixtures.ts';
import { EXAMPLES, Job, Operation, analyze, emit, type OperationInput } from '../src/index.ts';
import { metricThread } from '../src/standards.ts';

describe('ISO metric thread table', () => {
  it('has the ISO 261 / ISO 262 pitches', () => {
    // coarse, ISO 261 / ISO 262
    const coarse: [string, number, number][] = [
      ['M3', 3, 0.5],
      ['M4', 4, 0.7],
      ['M5', 5, 0.8],
      ['M6', 6, 1],
      ['M8', 8, 1.25],
      ['M10', 10, 1.5],
      ['M12', 12, 1.75],
      ['M16', 16, 2],
      ['M20', 20, 2.5],
      ['M24', 24, 3],
    ];
    for (const [s, diameter, pitch] of coarse) expect(metricThread(s), s).toEqual({ diameter, pitch });
    // fine, ISO 262
    const fine: [string, number, number][] = [
      ['M8x1', 8, 1],
      ['M10x1.25', 10, 1.25],
      ['M10x1', 10, 1],
      ['M12x1.5', 12, 1.5],
      ['M12x1.25', 12, 1.25],
      ['M16x1.5', 16, 1.5],
      ['M20x1.5', 20, 1.5],
      ['M20x2', 20, 2],
    ];
    for (const [s, diameter, pitch] of fine) expect(metricThread(s), s).toEqual({ diameter, pitch });
    expect(metricThread('M8×1')).toEqual({ diameter: 8, pitch: 1 });
  });

  it('knows nothing else', () => {
    for (const s of ['M7x3', 'UNC1/4', 'M8x3', 'G1/2', '', 'M']) expect(metricThread(s), s).toBeUndefined();
  });
});

describe('lathe_thread with a standard', () => {
  const threadJob = (op: Partial<OperationInput>) => {
    const base = EXAMPLES.lathe();
    return withOps('lathe', [{ type: 'lathe_turn', tool: 1, diameter: 8, zEnd: -20 }, { type: 'lathe_thread', tool: 4, zEnd: -15, ...op } as OperationInput], {
      machine: { ...base.machine, spindleSync: true },
    });
  };
  const moves = (job: Job) => analyze(job).program.segments.map((s) => s.moves);

  it('M8 cuts exactly what pitch 1.25 on Ø8 typed by hand cuts', () => {
    const named = threadJob({ standard: 'M8' });
    const typed = threadJob({ diameter: 8, pitch: 1.25, depth: 0.61343 * 1.25 });
    expect(analyze(named).diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(moves(named)).toEqual(moves(typed));
    expect(analyze(named).diagnostics.map((d) => d.code)).not.toContain('THREAD_NOT_STANDARD');
  });

  it('a fine thread takes its pitch from the name', () => {
    expect(moves(threadJob({ standard: 'M8x1' }))).toEqual(moves(threadJob({ diameter: 8, pitch: 1 })));
  });

  it('says in the label what was filled', () => {
    const job = threadJob({ standard: 'M8' });
    expect(analyze(job).program.segments[1]!.label).toBe('Thread M8 (pitch 1.25) to Z-15');
    expect(emit(job, analyze(job).program).text).toContain('Thread M8 pitch 1.25 to Z-15');
  });

  it('an unknown standard is a validation error, not a crash', () => {
    for (const standard of ['M7x3', 'UNC1/4']) {
      const r = Operation.safeParse({ type: 'lathe_thread', tool: 4, zEnd: -15, standard });
      expect(r.success, standard).toBe(false);
      expect(r.error!.issues[0]!.message).toMatch(/ISO metric/);
    }
    // neither a standard nor a pitch
    expect(Operation.safeParse({ type: 'lathe_thread', tool: 4, diameter: 8, zEnd: -15 }).success).toBe(false);
  });

  it('a typed pitch that contradicts the size is a note, and the typed pitch is cut', () => {
    const job = threadJob({ standard: 'M8', pitch: 1 });
    const d = analyze(job).diagnostics;
    const note = d.find((x) => x.code === 'THREAD_NOT_STANDARD');
    expect(note?.severity).toBe('note');
    expect(note?.message).toMatch(/1\.25/);
    expect(d.filter((x) => x.severity === 'error')).toEqual([]);
    expect(moves(job)).toEqual(moves(threadJob({ diameter: 8, pitch: 1 })));
  });
});
