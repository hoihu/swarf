import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { importFusionTools, libraryFile, openLibraryFile } from '../src/index.ts';

const fixture = readFileSync(new URL('./fixtures/fusion-tools.json', import.meta.url), 'utf8');
const lib = (data: unknown[]) => JSON.stringify({ data });

describe('Fusion 360 tool library import', () => {
  it('takes the mill cutters swarf can draw, geometry only, inches in mm', () => {
    const r = importFusionTools(fixture);
    expect(r.tools.every((e) => e.kind === 'mill')).toBe(true);
    expect(r.tools.map((e) => e.tool)).toEqual([
      { id: 3, name: '6mm 3FL alu Sorotec VHM-6-3', type: 'endmill', diameter: 6, flutes: 3, fluteLength: 18, toolMaterial: 'carbide' },
      { id: 4, name: 'Ball 4mm Sorotec', type: 'endmill', diameter: 4, flutes: 2, fluteLength: 10, cornerRadius: 2, toolMaterial: 'carbide' },
      { id: 5, name: 'Bull 8mm R1', type: 'endmill', diameter: 8, flutes: 4, fluteLength: 20, cornerRadius: 1, toolMaterial: 'carbide' },
      { id: 6, name: 'Drill 8.5 Guehring 651', type: 'drill', diameter: 8.5, flutes: 2, fluteLength: 75, toolMaterial: 'hss' },
      { id: 7, name: 'Spot drill 90', type: 'chamfer', diameter: 6, flutes: 2, fluteLength: 8, angle: 90, tipDiameter: 0, toolMaterial: 'carbide' },
      { id: 8, name: 'Chamfer 10 90deg', type: 'chamfer', diameter: 10, flutes: 4, fluteLength: 5, angle: 90, tipDiameter: 1, toolMaterial: 'carbide' },
      { id: 9, name: '1/4 inch 2FL Harvey 50425', type: 'endmill', diameter: 6.35, flutes: 2, fluteLength: 19.05, toolMaterial: 'carbide' },
    ]);
    // no speeds or feeds from the vendor
    for (const { tool } of r.tools) for (const k of ['vc', 'chipload', 'feedPerRev', 'maxDoc']) expect(tool).not.toHaveProperty(k);
    expect(r.skipped.map((s) => s.name)).toEqual(['ER32 collet chuck', 'CNMG 12 04 08']);
    expect(r.skipped[0]!.reason).toMatch(/holder/);
    expect(r.skipped[1]!.reason).toMatch(/lathe/);
  });

  it('a file that is not a Fusion library is refused with a sentence', () => {
    expect(() => importFusionTools('not json')).toThrow(/not JSON/);
    expect(() => importFusionTools('{"tools": []}')).toThrow(/Fusion 360 tool library/);
    expect(() => importFusionTools('[1,2]')).toThrow(/Fusion 360 tool library/);
  });

  it('one broken tool is skipped with the reason, the rest come in', () => {
    const r = importFusionTools(
      lib([
        { description: 'no size', type: 'flat end mill', unit: 'millimeters', geometry: {} },
        { description: 'odd unit', type: 'flat end mill', unit: 'furlongs', geometry: { DC: 6 } },
        { description: 'half a flute', type: 'flat end mill', unit: 'millimeters', geometry: { DC: 6, NOF: 2.5 } },
        { description: 'too pointed', type: 'chamfer mill', unit: 'millimeters', geometry: { DC: 6, TA: 5 } },
        { description: 'not even a type', unit: 'millimeters', geometry: 'round' },
        'a string',
        { description: 'good', type: 'flat end mill', unit: 'millimeters', geometry: { DC: 3, NOF: 2 } },
      ]),
    );
    expect(r.tools.map((e) => e.tool.name)).toEqual(['good']);
    expect(r.tools[0]!.tool.id).toBe(1);
    expect(r.tools[0]!.tool.toolMaterial).toBe('hss'); // not given: the slower speeds
    expect(r.skipped.map((s) => s.name)).toEqual(['no size', 'odd unit', 'half a flute', 'too pointed', 'not even a type', 'tool 6']);
    expect(r.skipped[0]!.reason).toMatch(/diameter/);
    expect(r.skipped[1]!.reason).toMatch(/furlongs/);
    expect(r.skipped[2]!.reason).toMatch(/flutes/);
    expect(r.skipped[3]!.reason).toMatch(/angle/);
  });

  it('ball, bull nose and a flat end mill with RE come in as end mills with that corner radius', () => {
    const mm = { unit: 'millimeters' };
    const r = importFusionTools(
      lib([
        { description: 'ball no RE', type: 'ball end mill', ...mm, geometry: { DC: 6 } },
        { description: 'flat R0.5', type: 'flat end mill', ...mm, geometry: { DC: 6, RE: 0.5 } },
        { description: 'flat RE 0', type: 'flat end mill', ...mm, geometry: { DC: 6, RE: 0 } },
        { description: 'bull inch', type: 'bull nose end mill', unit: 'inches', geometry: { DC: 0.25, RE: 0.03 } },
        { description: 'bull no RE', type: 'bull nose end mill', ...mm, geometry: { DC: 8 } },
        { description: 'RE too big', type: 'bull nose end mill', ...mm, geometry: { DC: 8, RE: 5 } },
      ]),
    );
    expect(r.tools.map((e) => [e.tool.name, e.tool.type, e.tool.cornerRadius])).toEqual([
      ['ball no RE', 'endmill', 3],
      ['flat R0.5', 'endmill', 0.5],
      ['flat RE 0', 'endmill', undefined],
      ['bull inch', 'endmill', 0.762],
    ]);
    expect(r.skipped.map((s) => s.name)).toEqual(['bull no RE', 'RE too big']);
    expect(r.skipped[0]!.reason).toMatch(/corner radius \(RE\)/);
    expect(r.skipped[1]!.reason).toMatch(/half the diameter/);
  });

  it('imported tools go through the library file and back', () => {
    const { tools } = importFusionTools(fixture);
    expect(openLibraryFile(libraryFile(tools))).toEqual(tools);
  });
});
