import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES, analyze, emit, lintGcode, type Job } from '../src/index.ts';

const dir = new URL('parts/', import.meta.url);
const golden = [
  ...readdirSync(dir).filter((f) => f.endsWith('.nc')).map((f) => ({ file: f, kind: 'lathe' as const })),
  ...readdirSync(new URL('mill/', dir)).filter((f) => f.endsWith('.nc')).map((f) => ({ file: `mill/${f}`, kind: 'mill' as const })),
];
const gcode = (job: Job) => emit(job, analyze(job).program).text;
const codes = (text: string, kind: 'lathe' | 'mill' = 'lathe') => lintGcode(text, kind).map((d) => `${d.code}@${d.line}`);

const HEAD = 'G21 G90 G94 G54\nG18 G7 G97\n';
const END = 'M5\nM30\n';

describe('lintGcode', () => {
  it('passes every golden part', () => {
    expect(golden.length).toBe(14);
    // (the round bar in the rotary is read with its rotary: A turns at or above Z32, the home height)
    const round = { letter: 'A' as const, travel: 'continuous' as const, clear: 32 };
    const rotary = { 'mill/cross-drilled-pin.nc': round, 'mill/collar-set-screws.nc': round, 'mill/pin-two-angles.nc': round, 'mill/hex-flats.nc': round, 'mill/shaft-keyway.nc': round, 'mill/knob-flutes.nc': round };
    for (const { file, kind } of golden) expect(lintGcode(readFileSync(new URL(file, dir), 'utf8'), kind, { rotary: rotary[file as keyof typeof rotary] }), file).toEqual([]);
  });

  it('passes the examples (the lathe in diameter and radius mode)', () => {
    expect(lintGcode(gcode(EXAMPLES.mill()), 'mill')).toEqual([]);
    expect(lintGcode(gcode(EXAMPLES.lathe()), 'lathe')).toEqual([]);
    const radius = EXAMPLES.lathe();
    radius.machine.xMode = 'radius';
    expect(lintGcode(gcode(radius), 'lathe')).toEqual([]);
  });

  it('wants the modes before the first move', () => {
    expect(codes('G21 G90 G54\nG17\nG0 Z5\n' + END, 'mill')).toEqual(['MODE_NOT_SET@3']);
    expect(codes('G21 G90 G94 G54\nG18 G97\nG0 Z5\n' + END)).toEqual(['MODE_NOT_SET@3']);
  });

  it('wants a motion mode before the first move', () => {
    expect(codes(HEAD + 'X10 Z5\n' + END)).toEqual(['NO_MOTION_MODE@3']);
  });

  it('wants a feed before the first cut', () => {
    expect(codes(HEAD + 'S1000 M3\nG1 Z-1\n' + END)).toEqual(['NO_FEED@4']);
  });

  it('wants a pitch on every G33', () => {
    expect(codes(HEAD + 'S300 M3\nG0 X10 Z2\nG33 Z-10\n' + END)).toEqual(['NO_PITCH@5']);
  });

  it('wants the spindle on before a cut, and again after a tool change', () => {
    expect(codes(HEAD + 'G1 Z-1 F100\n' + END)).toEqual(['SPINDLE_OFF@3']);
    expect(codes(HEAD + 'M3\nG1 Z-1 F100\n' + END)).toEqual(['SPINDLE_OFF@4']);
    expect(codes(HEAD + 'S1000 M3\nG1 Z-1 F100\nM0\nG0 Z5\nG1 Z-2\n' + END)).toEqual(['SPINDLE_OFF@7']);
  });

  it('allows only the subset swarf writes', () => {
    expect(codes(HEAD + 'T1 M6\n' + END)).toEqual(['UNSUPPORTED@3', 'UNSUPPORTED@3']);
    expect(codes(HEAD + 'G96 S200\n' + END)).toEqual(['UNSUPPORTED@3']);
    expect(codes('G21 G90 G94 G54\nG17 G18\n' + END, 'mill')).toEqual(['UNSUPPORTED@2']);
    expect(codes(HEAD + 'G1 X1 oops\n' + END)).toEqual(['UNREADABLE@3']);
  });

  it('takes M7, M8, M9 and M62 to M65 with a whole-number P, within the aux outputs when their count is known', () => {
    expect(codes(HEAD + 'M8\nM7\nM9\nM64 P3\nM65 P3\nM62 P0\nG0 X10\nM63 P0\n' + END)).toEqual([]);
    expect(codes(HEAD + 'M64\n' + END)).toEqual(['AUX_P@3']);
    expect(codes(HEAD + 'M64 P1.5\n' + END)).toEqual(['AUX_P@3']);
    expect(codes(HEAD + 'M65 P-1\n' + END)).toEqual(['AUX_P@3']);
    expect(codes(HEAD + 'M64 P3 M65 P2\n' + END)).toEqual(['AUX_P@3']);
    expect(codes(HEAD + 'G4 M64 P1\n' + END)).toEqual(['AUX_P@3']);
    expect(lintGcode(HEAD + 'M64 P3\nM64 P2\nM65 P2\n' + END, 'lathe', { auxOutputs: 3 }).map((d) => `${d.code}@${d.line}`)).toEqual(['AUX_RANGE@3']);
    expect(codes(HEAD + 'M66 P1\nM10\n' + END)).toEqual(['UNSUPPORTED@3', 'UNSUPPORTED@4']);
  });

  it('wants every output off at the end', () => {
    expect(codes(HEAD + 'M8\nM64 P2\nM9\nM65 P2\n' + END)).toEqual([]);
    expect(codes(HEAD + 'M8\n' + END)).toEqual(['OUTPUT_ON_AT_END@5']);
    expect(codes(HEAD + 'M7\nM9\nM62 P1\n' + END)).toEqual(['OUTPUT_ON_AT_END@7']);
  });

  it('wants every arc to end on its circle, from a known start', () => {
    const MILL = 'G21 G90 G94 G54\nG17\nS6000 M3\n';
    // centre X10 Y0 radius 10: ends on it, then 0.1 mm inside it
    expect(codes(MILL + 'G0 X0 Y0 Z1\nG1 Z-1 F300\nG2 X10 Y10 I10 J0\nG2 X19.9 Y0 I0 J-10\n' + END, 'mill')).toEqual(['ARC_RADIUS@7']);
    // the lathe: I is a radius in G7 (X20 is a radius of 10), K along Z
    expect(codes(HEAD + 'S1000 M3\nG0 X0 Z1\nG1 Z0 F100\nG3 X20 Z-10 I0 K-10\nG3 X40.2 Z-20 I0 K-10\n' + END)).toEqual(['ARC_RADIUS@7']);
    expect(codes(MILL + 'G0 Z1\nG2 X10 Y10 I10 J0 F300\n' + END, 'mill')).toEqual(['ARC_NO_START@5']);
  });

  it('wants a G33 pass to move along Z only', () => {
    const T = HEAD + 'S300 M3\nG0 X10 Z2\n';
    expect(codes(T + 'G33 Z2 K1.5\n' + END)).toEqual(['G33_NO_Z@5']);
    expect(codes(T + 'G33 X9 Z-10 K1.5\n' + END)).toEqual(['G33_MOVES_X@5']);
  });

  it('wants sideways rapids on the mill below Z0 no lower than the last retract', () => {
    const MILL = 'G21 G90 G94 G54\nG17\nS6000 M3\nG0 X5 Y5 Z2\nG1 Z-3 F300\nG0 Z2\n';
    expect(codes(MILL + 'X20 Z-1\n' + END, 'mill')).toEqual(['RAPID_LOW@7']);
    expect(codes(MILL + 'Z-1\nY20\n' + END, 'mill')).toEqual(['RAPID_LOW@8']);
    // straight down into the cut, or sideways above Z0, is fine
    expect(codes(MILL + 'X20 Z0.5\nZ-1\n' + END, 'mill')).toEqual([]);
  });

  it('wants M5 and M30 at the end, and nothing moving after', () => {
    expect(codes(HEAD + 'G0 Z5\nM5\n')).toEqual(['NO_END@4']);
    expect(codes(HEAD + 'S1000 M3\nM30\n')).toEqual(['SPINDLE_ON_AT_END@4']);
    expect(codes(HEAD + 'M5\nM2\nG0 Z5\n')).toEqual(['MOTION_AFTER_END@5']);
  });

  describe('with a rotary', () => {
    const rotary = { letter: 'A' as const, clear: 30, travel: { min: -10, max: 270 } };
    const MILL = 'G21 G90 G94 G54\nG17\nS6000 M3\n';
    const at = (text: string, opt: Parameters<typeof lintGcode>[2] = { rotary }) =>
      lintGcode(MILL + text + END, 'mill', opt).map((d) => `${d.code}@${d.line}`);
    // an indexed program: up to the clear height, turn, drill at the angle, up, turn again
    const INDEXED = 'G0 Z30\nG0 A90\nG0 X10 Y0\nG0 Z12\nG1 Z5 F100\nG0 Z30\nG0 A180\nX20\nZ12\nG1 Z5\nG0 Z40\nA0\n';

    it('passes an indexed program', () => {
      expect(at(INDEXED)).toEqual([]);
      expect(at(INDEXED, { rotary: { ...rotary, travel: 'continuous' } })).toEqual([]);
    });

    it('keeps an A word, or another rotary letter, outside the subset', () => {
      expect(at('G0 Z30\nG0 A90\n', {})).toEqual(['UNSUPPORTED@5']);
      expect(codes(MILL + 'G0 Z30\nG0 A90\n' + END, 'mill')).toEqual(['UNSUPPORTED@5']);
      expect(at('G0 Z30\nG0 B90\n')).toEqual(['UNSUPPORTED@5']);
      expect(at('G0 Z30\nG0 B90\n', { rotary: { ...rotary, letter: 'B' } })).toEqual([]);
    });

    it('wants A alone on a G0', () => {
      expect(at('G0 Z30\nG0 X5 A90\n')).toEqual(['A_WITH_AXES@5']);
      expect(at('G0 Z30\nA90 Z35\n')).toEqual(['A_WITH_AXES@5']);
      expect(at('G0 Z30 A90\nG1 A100 F100\n')).toEqual(['A_WITH_AXES@4', 'A_WITH_AXES@5']);
      expect(at('G0 Z30 A90\nG1 Z20 F100\nA100\n')).toEqual(['A_WITH_AXES@4', 'A_WITH_AXES@6']);
    });

    it('wants Z known and at the clear height before A turns', () => {
      expect(at('G0 A90\n')).toEqual(['A_LOW@4']);
      expect(at('G0 Z29.9\nG0 A90\n')).toEqual(['A_LOW@5']);
      expect(at('G0 Z30\nG0 A90\nM0\nS6000 M3\nG0 A0\n')).toEqual(['A_LOW@8']);
    });

    it('wants A said before a cut, and again after an M0', () => {
      expect(at('G0 X10 Y0 Z12\nG1 Z5 F100\n')).toEqual(['A_UNKNOWN@5']);
      expect(at('G0 Z30\nG0 A90\nM0\nS6000 M3\nG0 X10 Y0 Z12\nG1 Z5 F100\n')).toEqual(['A_UNKNOWN@9']);
    });

    it('wants every angle inside the travel', () => {
      expect(at('G0 Z30\nG0 A-10.001\nA270\nA271\n')).toEqual(['A_RANGE@5', 'A_RANGE@7']);
    });
  });
});
