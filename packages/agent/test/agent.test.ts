import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES, analyze, emit, emptyJob, errorsOf, openJobFile, Operation, type Job } from '@swarf/cam';
import { toApi as anthropicApi } from '../src/providers/anthropic.ts';
import { toApi as openaiApi } from '../src/providers/openai.ts';
import { MCP_INSTRUCTIONS, SYSTEM_PROMPT, Agent, CAM_TOOLS, formatDiagnostics, formatJobContext, DEMO_FALLBACK, DEMO_SCRIPTS, ScriptedProvider, runCamTool, type AgentEvent, type Block, type JobPort, type Script } from '../src/index.ts';

function port(job: Job): JobPort & { job: Job } {
  const p = { job, get: () => p.job, set: (j: Job) => (p.job = j) };
  return p;
}

async function turn(agent: Agent, text: string): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  await agent.run(text, (e) => events.push(e));
  return events;
}

const use = (name: string, input: unknown): Block => ({ type: 'tool_use', id: '', name, input });
/** A rotary part from the CAM package's goldens. */
const rotaryPart = (name: string): Job => openJobFile(readFileSync(new URL(`../../cam/test/parts/mill/${name}.json`, import.meta.url), 'utf8'));

describe('tools', () => {
  it('have plain object schemas', () => {
    for (const t of CAM_TOOLS) expect(t.input_schema.type).toBe('object');
  });

  it('send the model the same schemas as before (refactors of the job schema must not change them)', () => {
    const expected = readFileSync(new URL('./tool-schemas.json', import.meta.url), 'utf8');
    expect(JSON.stringify(CAM_TOOLS, null, 1) + '\n').toBe(expected);
  });

  it('give an error that works out its own fix with the checks, and nothing more for a clean job', () => {
    const p = port({ ...emptyJob('mill'), obstacles: [{ name: 'clamp 1', x0: 45, y0: 15, x1: 60, y1: 30, top: 5 }] });
    const out = runCamTool(p, 'add_operation', { operation: { type: 'mill_pocket_rect', tool: 1, x: 10, y: 10, w: 40, h: 30, zBottom: -2 } })!;
    expect(out.content).toMatch(/ERROR OBSTACLE \[op1\]: .* Fix: Ends at X44.5 instead of X50: clears clamp 1 by 0\.50 mm\. \(op1 w 34.5\)/);
    const clean = EXAMPLES.mill();
    expect(formatDiagnostics(analyze(clean).diagnostics, clean)).toBe(formatDiagnostics(analyze(clean).diagnostics));
  });

  it('validate edits and answer with the checks', () => {
    const p = port(emptyJob('lathe'));
    const bad = runCamTool(p, 'add_operation', { operation: { type: 'lathe_turn', tool: 1, diameter: -3, zEnd: -10 } })!;
    expect(bad.isError).toBe(true);
    expect(p.job.operations).toHaveLength(0);

    const ok = runCamTool(p, 'add_operation', { operation: { type: 'lathe_turn', tool: 1, diameter: 20, zEnd: -10 } })!;
    expect(ok.isError).toBe(false);
    expect(ok.content).toMatch(/checks: clean/);
    expect(p.job.operations[0]!.id).toBe('op1');

    const upd = runCamTool(p, 'update_operation', { id: 'op1', changes: { zEnd: -80 } })!;
    expect(upd.content).toMatch(/CHUCK/);

    runCamTool(p, 'add_operation', { operation: { type: 'lathe_face', tool: 1 }, before: 'op1' });
    expect(p.job.operations.map((o) => o.id)).toEqual(['op2', 'op1']);
    runCamTool(p, 'move_operation', { id: 'op2' });
    expect(p.job.operations.map((o) => o.id)).toEqual(['op1', 'op2']);
    runCamTool(p, 'remove_operation', { id: 'op1' });
    expect(p.job.operations.map((o) => o.id)).toEqual(['op2']);

    const g = runCamTool(p, 'get_gcode', { opId: 'op2' })!;
    expect(g.content).toMatch(/G18 G7/);
  });
});

describe('get_gcode', () => {
  /** The mill example with a hole far outside the machine's travel. */
  function broken(): Job {
    const job = EXAMPLES.mill();
    job.operations.push({ id: 'far', type: 'mill_drill', tool: 3, points: [{ x: 500, y: 10 }], zBottom: -5 } as Job['operations'][number]);
    return job;
  }

  it('refuses while the job has errors, whole or one operation, with the errors and no G-code', () => {
    for (const input of [{}, { opId: 'op1' }, { opId: 'far' }]) {
      const g = runCamTool(port(broken()), 'get_gcode', input)!;
      expect(g.isError, JSON.stringify(input)).toBe(true);
      expect(g.content).toMatch(/OUT_OF_RANGE/);
      expect(g.content).not.toMatch(/^\s*[GM]\d/m);
    }
  });

  it("gives one operation's lines of the whole program", () => {
    const job = EXAMPLES.mill();
    const whole = emit(job, analyze(job).program).text;
    const op1 = runCamTool(port(job), 'get_gcode', { opId: 'op1', maxLines: 400 })!;
    expect(op1.isError).toBe(false);
    expect(op1.content).not.toMatch(/more lines/);
    expect(whole).toContain(op1.content);
    expect(op1.content).not.toMatch(/M30/);
  });
});

describe('material', () => {
  it('set_stock can change only the material, and the context shows the cutting data', () => {
    const p = port(EXAMPLES.lathe());
    const stock = p.job.stock;
    expect(runCamTool(p, 'set_stock', {})!.isError).toBe(true);
    const r = runCamTool(p, 'set_stock', { workMaterial: 'steel', material: 'C45' })!;
    expect(r.isError).toBeFalsy();
    expect(p.job.stock).toEqual(stock);
    expect(p.job.workMaterial).toBe('steel');
    const ctx = formatJobContext(p.job);
    expect(ctx).toContain('material: steel (Steel, C45)');
    expect(ctx).toMatch(/T1 turning: .*vc 120 m\/min, 0\.08 mm\/rev, 0\.5 mm\/pass/);
  });
});

describe('pictures', () => {
  const pic = { data: 'aGVsbG8=', mimeType: 'image/jpeg' };

  it('a picture attached to a message reaches the model with the words, and the prompt says how to read it', async () => {
    let seen: Block[] = [];
    const script: Script = { name: 'look', match: /sketch/, steps: [({ messages }) => { seen = messages.at(-1)!.content; return [{ type: 'text', text: 'I read Ø20 × 30.' }]; }] };
    const agent = new Agent({ provider: new ScriptedProvider([script]), job: port(emptyJob('lathe')) });
    const events: AgentEvent[] = [];
    await agent.run('Make the part in this sketch', (e) => events.push(e), undefined, [pic]);
    expect(seen[0]).toEqual({ type: 'image', ...pic });
    const text = seen.find((b) => b.type === 'text') as Extract<Block, { type: 'text' }>;
    expect(text.text).toMatch(/Make the part in this sketch\n\n\[A picture is attached to this message\.\]$/);
    expect(events.at(-1)).toMatchObject({ type: 'done', reason: 'complete' });
    expect(SYSTEM_PROMPT).toMatch(/never take a size by measuring the picture/);
  });

  it('goes to Claude as an image block and to OpenAI-style APIs as an image_url, with the text', () => {
    const messages = [{ role: 'user' as const, content: [{ type: 'image' as const, ...pic }, { type: 'text' as const, text: 'this part' }] }];
    expect(anthropicApi(messages)[0]!.content).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: pic.data } }, { type: 'text', text: 'this part' }]);
    const o = openaiApi('sys', messages);
    expect(o[1]).toEqual({ role: 'user', content: [{ type: 'text', text: 'this part' }, { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,aGVsbG8=' } }] });
    expect(o).toHaveLength(2);
  });

  it('after a question was asked, the answer may carry a picture: tool results first', async () => {
    let seen: Block[] = [];
    const script: Script = {
      name: 'ask',
      match: /bracket/,
      steps: [[{ type: 'tool_use', id: 'q1', name: 'ask_user', input: { question: 'Which side up?', options: ['A', 'B'] } }], ({ messages }) => { seen = messages.at(-1)!.content; return [{ type: 'text', text: 'ok' }]; }],
    };
    const agent = new Agent({ provider: new ScriptedProvider([script]), job: port(emptyJob('mill')) });
    await agent.run('a bracket', () => {});
    await agent.run('A, as in this photo', () => {}, undefined, [pic]);
    expect(seen.map((b) => b.type)).toEqual(['tool_result', 'image', 'text']);
  });
});

describe('setups', () => {
  it('adds a setup with the block turned, says where the corners went, and switches back', () => {
    let job = EXAMPLES.mill();
    const p = { get: () => job, set: (j: Job) => (job = j) };
    const r = runCamTool(p, 'add_setup', { turn: 'front-up', name: 'Side hole' })!;
    expect(r.isError).toBe(false);
    expect(job.setups).toMatchObject({ at: 1, name: 'Side hole', turn: 'front-up' });
    expect(job.stock).toMatchObject({ x: 80, y: 14.5, z: 50 });
    expect(job.operations).toEqual([]);
    // the old top faces the back now; the old front-left top corner is at the back of the new top
    expect(r.content).toMatch(/the old top is now the back, the old front is now the top, the old left is now the left/);
    expect(r.content).toMatch(/\(X0 Y0 Z0 there\) is at X0 Y14\.5 Z0/);
    expect(r.content).toMatch(/\(X80 Y50 Z0 there\) at X80 Y14\.5 Z-50/);
    const ctx = formatJobContext(job);
    expect(ctx).toMatch(/setups: 1 Setup 1, 3 op\(s\); 2 Side hole \(front-up\) \[IN HAND\]/);
    // a hole into the old front face, then back to the first setup
    expect(runCamTool(p, 'add_operation', { operation: { type: 'mill_drill', tool: 3, points: [{ x: 40, y: 7 }], zBottom: -10, zTop: 0, peck: 3 } })!.isError).toBe(false);
    expect(runCamTool(p, 'switch_setup', { setup: 1 })!.isError).toBe(false);
    expect(job.operations).toHaveLength(3);
    expect(job.setups!.others[0]!.operations).toHaveLength(1);
    expect(runCamTool(p, 'switch_setup', { setup: 5 })!.isError).toBe(true);
    expect(runCamTool({ get: () => EXAMPLES.lathe(), set: () => {} }, 'add_setup', { turn: 'over-y' })!.content).toMatch(/for the mill/);
  });
});

describe('the rotary in the job state', () => {
  it('one line when the mill has one, none without', () => {
    const job = EXAMPLES.mill();
    expect(formatJobContext(job)).not.toMatch(/rotary/);
    const ctx = formatJobContext({ ...job, machine: { ...job.machine, rotary: { letter: 'A', along: 'x', chuckSide: 'left', positive: 'top-to-back', chuckDiameter: 80, chuckLength: 40, maxRate: 3600, accel: 720, travel: 'continuous', holding: 'motor', approach: 'positive' } } });
    expect(ctx).toMatch(/^rotary: A along X, chuck on the left Ø80 × 40 mm, \+A turns the top to the back; no operation uses it yet$/m);
  });

  it('a rotary job names the rotary and the angle of every operation', () => {
    const job = rotaryPart('pin-two-angles');
    const ctx = formatJobContext({ ...job, operations: [...job.operations, Operation.parse({ id: 'op5', type: 'mill_face', tool: 3, z: 5, x0: 30, x1: 40, around: { count: 6 } }), Operation.parse({ id: 'op6', type: 'mill_spot', tool: 4, points: [{ x: 20, y: 0 }], diameter: 3 })] });
    expect(ctx).toMatch(/^rotary: A along X, chuck on the left Ø60 × 40 mm, \+A turns the top to the back; the round stock turns to each operation's angle$/m);
    expect(ctx).toMatch(/^ {2}op2 mill_spot \(A90°\): /m);
    expect(ctx).toMatch(/^ {2}op5 mill_face \(A 6 × round from 0°\): /m);
    expect(ctx).toMatch(/^ {2}op6 mill_spot \(A0°\): /m);
  });

  it('a block job lists its operations as before', () => {
    expect(formatJobContext(EXAMPLES.mill())).toMatch(/^ {2}op1 mill_face: /m);
  });
});

describe('tools in the job state', () => {
  it('a mill tool shows its holder and stick-out when given, nothing more without', () => {
    const job = EXAMPLES.mill();
    const t = job.tools.find((x) => x.type === 'endmill')!;
    const line = (j: Job) => formatJobContext(j).split('\n').find((l) => l.startsWith(`  T${t.id} `))!;
    const before = line(job);
    expect(before).not.toMatch(/holder|stick-out/);
    const ctx = line({ ...job, tools: job.tools.map((x) => (x === t ? { ...x, holder: { diameter: 50, length: 40 }, stickOut: 35 } : x)) });
    expect(ctx).toBe(`${before}; holder Ø50 × 40 mm; stick-out 35 mm`);
  });
});

describe('the rotary in the prompt', () => {
  it('the in-app prompt and the MCP instructions say the same of it', () => {
    for (const text of [SYSTEM_PROMPT, MCP_INSTRUCTIONS]) {
      expect(text).toContain('round stock in a rotary: X0 the bar\'s left end, Y0 Z0 on the axis');
      expect(text).toMatch(/- Rotary \(4th axis\): .*around \{ count, start \}.*then flats, then the holes/);
    }
  });
});

describe('set_stock with round stock', () => {
  const round = { stock: { kind: 'round', diameter: 20, length: 40 } };

  it('takes a round bar on a mill with a rotary', () => {
    const p = port({ ...rotaryPart('hex-flats'), stock: { kind: 'round', diameter: 12, length: 30 } });
    const r = runCamTool(p, 'set_stock', round)!;
    expect(r.isError).toBe(false);
    expect(r.content).toMatch(/^stock: round bar Ø20, 40 mm out of the rotary's chuck/);
    expect(p.job.stock).toEqual({ kind: 'round', diameter: 20, length: 40 });
  });

  it('refuses it on a lathe and on a mill without a rotary, and leaves the job alone', () => {
    for (const job of [emptyJob('lathe'), EXAMPLES.mill()]) {
      const p = port(job);
      const r = runCamTool(p, 'set_stock', round)!;
      expect(r.isError).toBe(true);
      expect(r.content).toMatch(/needs a mill with a rotary/);
      expect(p.job).toBe(job);
    }
  });
});

describe('review', () => {
  it('the job state carries what is worth a look, for a review to start from', () => {
    const job = { ...EXAMPLES.mill(), operations: [...EXAMPLES.mill().operations].reverse() };
    const ctx = formatJobContext(job);
    expect(ctx).toMatch(/worth a look \(computed; not errors\):\n {2}ORDER_FACE op1: /);
    expect(ctx).toContain('HOLDING_UNKNOWN: Nothing is entered about how the block is held');
    expect(formatJobContext(EXAMPLES.lathe())).not.toContain('worth a look');
  });
});

describe('drawings', () => {
  it('summarises drawings for the model and moves them with place_shape', () => {
    const shape = { id: 's1', name: 'plate.dxf', at: { x: 0, y: 0 }, paths: [{ closed: true, pts: [[0, 0], [40, 0], [40, 30], [0, 30]] as [number, number][] }, { closed: false, pts: [[5, 5], [10, 5]] as [number, number][] }] };
    const p = port({ ...EXAMPLES.mill(), shapes: [shape] });
    const ctx = formatJobContext(p.job);
    expect(ctx).toMatch(/s1 plate\.dxf: 40\.0 × 30\.0 mm, on the stock at X0\.0–40\.0 Y0\.0–30\.0; 1 closed outline\(s\) \(largest 1200 mm²\), 1 open path/);
    const r = runCamTool(p, 'place_shape', { id: 's1', x: 10, y: 5 })!;
    expect(r.isError).toBe(false);
    expect(p.job.shapes[0]!.at).toEqual({ x: 10, y: 5 });
    const got = JSON.parse(runCamTool(p, 'get_job', {})!.content);
    expect(got.job.shapes[0].paths).toEqual([{ closed: true, points: 4 }, { closed: false, points: 2 }]);
  });

  it('lists the circles of a drawing grouped by diameter', () => {
    const shape = {
      id: 's1', name: 'flange.dxf', at: { x: 0, y: 0 }, paths: [{ closed: true, pts: [[0, 0], [40, 0], [40, 30], [0, 30]] as [number, number][] }],
      circles: [...Array.from({ length: 8 }, (_, i) => ({ x: 5 + 4 * i, y: 5, d: 5.5 })), { x: 10, y: 20, d: 8 }, { x: 30, y: 20, d: 8 }],
    };
    expect(formatJobContext({ ...EXAMPLES.mill(), shapes: [shape] })).toMatch(/s1 flange\.dxf: .*; circles: 8 × Ø5\.5, 2 × Ø8\n/);
  });
});

describe('outputs', () => {
  /** Every property of a JSON schema, with its path. */
  function props(s: unknown, path = ''): [string, Record<string, unknown>][] {
    if (!s || typeof s !== 'object') return [];
    const o = s as Record<string, unknown>;
    const own = Object.entries((o.properties ?? {}) as Record<string, Record<string, unknown>>).map(([k, v]) => [`${path}.${k}`, v] as [string, Record<string, unknown>]);
    return [...own, ...Object.entries(o).flatMap(([k, v]) => props(v, `${path}${k === 'properties' ? '' : `/${k}`}`))];
  }

  it('the tool schemas take functions as a list of ids, and nothing that takes an output or G-code', () => {
    for (const t of CAM_TOOLS) {
      for (const [path, p] of props(t.input_schema)) {
        expect(path, `${t.name} ${path}`).not.toMatch(/output|gcode|mcode|\.m\d|\.aux\b/i);
        if (!path.endsWith('.functions')) continue;
        expect(p).toMatchObject({ type: 'array', items: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,23}$' } });
        expect(p.description, `${t.name} ${path}`).toMatch(/ids of the machine's functions/i);
        expect(p.description).toMatch(/rotary_clamp/);
      }
      expect(t.name).not.toMatch(/machine|output/);
    }
    const tool = props(CAM_TOOLS.find((t) => t.name === 'set_tool')!.input_schema).filter(([k]) => k.endsWith('.functions'));
    expect(tool).toHaveLength(1);
    expect(props(CAM_TOOLS.find((t) => t.name === 'add_operation')!.input_schema).filter(([k]) => k.endsWith('.functions')).length).toBeGreaterThan(10);
  });

  it('the job state lists the machine\'s functions, wired or not, and what a tool switches', () => {
    const job = EXAMPLES.mill();
    const ctx = formatJobContext({ ...job, tools: job.tools.map((t, i) => (i ? t : { ...t, functions: ['flood'] })) });
    expect(ctx).toMatch(/^functions: flood, mist, air \(not wired\), vacuum \(not wired\), laser \(not wired\)$/m);
    expect(ctx).toMatch(/^ {2}T1 .*; switches flood$/m);
    expect(ctx).not.toMatch(/M8|M7|aux/);
    const clamp = formatJobContext({ ...job, machine: { ...job.machine, functions: [...job.machine.functions, { id: 'rotary_clamp', name: 'Rotary clamp', output: { kind: 'aux', p: 0, sync: false }, wait: 0.5 }] } });
    expect(clamp).toMatch(/^functions: .*, rotary_clamp \(only a turn of A switches it\)$/m);
  });

  it('the prompt says to set functions and not to drop an unwired one', () => {
    for (const text of [SYSTEM_PROMPT, MCP_INSTRUCTIONS]) {
      expect(text).toContain('Outputs: set functions on the tool (flood, mist, air, …, or one the machine defines) when the user asks for them; if a check says one is not wired, tell the user, do not drop it to silence the check.');
      expect(text).toMatch(/rotary_clamp/);
    }
  });

  it('the demo sets flood on the tool and the check passes', async () => {
    const p = port(emptyJob('lathe'));
    const agent = new Agent({ provider: new ScriptedProvider(DEMO_SCRIPTS), job: p });
    await turn(agent, 'turn a pin Ø12 x 30');
    await turn(agent, 'flood on the turning tool please');
    expect(p.job.tools.find((t) => t.id === 1)!.functions).toEqual(['flood']);
    expect(p.job.tools.filter((t) => t.functions?.length)).toHaveLength(1);
    const a = analyze(p.job);
    expect(errorsOf(a.diagnostics)).toEqual([]);
    expect(a.diagnostics.filter((d) => d.code.startsWith('OUTPUT_'))).toEqual([]);
    expect(emit(p.job, a.program).text).toMatch(/^M8$/m);
  });
});

describe('agent loop', () => {
  it('runs the offline pin demo to a clean job', async () => {
    const p = port(emptyJob('lathe'));
    const agent = new Agent({ provider: new ScriptedProvider(DEMO_SCRIPTS, { fallback: DEMO_FALLBACK }), job: p });
    const events = await turn(agent, 'turn a pin Ø12 x 30');
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'complete' });
    expect(events.filter((e) => e.type === 'tool')).toHaveLength(4);
    expect(p.job.operations.map((o) => o.type)).toEqual(['lathe_face', 'lathe_turn', 'lathe_chamfer', 'lathe_partoff']);
    expect(errorsOf(analyze(p.job).diagnostics)).toEqual([]);
  });

  it('runs the pocket demo on the mill', async () => {
    const p = port(EXAMPLES.mill());
    const agent = new Agent({ provider: new ScriptedProvider(DEMO_SCRIPTS), job: p });
    await turn(agent, 'pocket 30 x 20 x 4');
    const last = p.job.operations.at(-1)!;
    expect(last).toMatchObject({ type: 'mill_pocket_rect', w: 30, h: 20, zBottom: -4, x: 25, y: 15 });
  });

  it('runs the hex demo on round stock in the rotary', async () => {
    const p = port({ ...rotaryPart('hex-flats'), operations: [] });
    const agent = new Agent({ provider: new ScriptedProvider(DEMO_SCRIPTS), job: p });
    await turn(agent, 'hex 17 across flats, 15 long');
    expect(p.job.operations).toMatchObject([{ type: 'mill_face', tool: 2, z: 8.5, x0: 15, x1: 30, around: { count: 6 } }]);
    expect(errorsOf(analyze(p.job).diagnostics)).toEqual([]);
  });

  it('does not finish while the job has errors', async () => {
    const script: Script = {
      name: 'chuck',
      match: /long/,
      steps: [
        [use('add_operation', { operation: { id: 'op1', type: 'lathe_turn', tool: 1, diameter: 20, zEnd: -80 } })],
        [{ type: 'text', text: 'Done.' }],
        [use('update_operation', { id: 'op1', changes: { zEnd: -40 } })],
        [{ type: 'text', text: 'Shortened it to stay clear of the chuck.' }],
      ],
    };
    const p = port(emptyJob('lathe'));
    const agent = new Agent({ provider: new ScriptedProvider([script]), job: p });
    const events = await turn(agent, 'a long shaft');
    const verify = events.filter((e) => e.type === 'verify');
    expect(verify).toHaveLength(1);
    expect((verify[0] as Extract<AgentEvent, { type: 'verify' }>).message).toMatch(/CHUCK/);
    expect(events.at(-1)).toEqual({ type: 'done', reason: 'complete' });
    expect(p.job.operations[0]).toMatchObject({ zEnd: -40 });
  });

  it('asks the user and continues with the answer', async () => {
    const script: Script = {
      name: 'ask',
      match: /chamfer/,
      steps: [
        [use('ask_user', { question: 'Which edge?', options: ['front', 'shoulder'] })],
        ({ messages }) => {
          const answer = JSON.stringify(messages.at(-1));
          return [{ type: 'text', text: answer.includes('The user answered: front') ? 'Front it is.' : 'no answer' }];
        },
      ],
    };
    const agent = new Agent({ provider: new ScriptedProvider([script]), job: port(emptyJob('lathe')) });
    const first = await turn(agent, 'add a chamfer');
    expect(first).toContainEqual({ type: 'question', question: 'Which edge?', options: ['front', 'shoulder'] });
    expect(first.at(-1)).toEqual({ type: 'done', reason: 'question' });
    const second = await turn(agent, 'front');
    const text = second.filter((e) => e.type === 'text').map((e) => (e as { delta: string }).delta).join('');
    expect(text).toBe('Front it is.');
  });
});
