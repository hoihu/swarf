/**
 * Offline demo scenarios for the scripted provider: the whole loop (tools, checks, verification)
 * runs without an API key. Numbers in the request are picked up, so "pin Ø12 x 30" works.
 */
import type { Block, Message } from './types.ts';
import type { Script } from './providers/scripted.ts';

const nums = (s: string) => [...s.matchAll(/(\d+(?:[.,]\d+)?)/g)].map((m) => Number(m[1]!.replace(',', '.')));
const use = (name: string, input: unknown): Block => ({ type: 'tool_use', id: '', name, input });
const say = (text: string): Block => ({ type: 'text', text });

/** The stock as the job state shows it to the model. */
function stockFrom(messages: Message[]): { bar?: { d: number; out: number }; block?: { x: number; y: number; z: number }; round?: { d: number; len: number; left: boolean; endmill?: number } } {
  const first = messages.findLast((m) => m.role === 'user' && m.content.some((b) => b.type === 'text' && b.text.includes('<job_state>')));
  const text = first?.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n') ?? '';
  const round = text.match(/stock: round bar Ø([\d.]+), ([\d.]+) mm out/);
  if (round) {
    const endmill = text.match(/^ {2}T(\d+) endmill/m);
    return { round: { d: Number(round[1]), len: Number(round[2]), left: !/chuck on the right/.test(text), ...(endmill ? { endmill: Number(endmill[1]) } : {}) } };
  }
  const bar = text.match(/stock: bar Ø([\d.]+), ([\d.]+) mm out/);
  if (bar) return { bar: { d: Number(bar[1]), out: Number(bar[2]) } };
  const block = text.match(/stock: block ([\d.]+)×([\d.]+)×([\d.]+)/);
  if (block) return { block: { x: Number(block[1]), y: Number(block[2]), z: Number(block[3]) } };
  return {};
}

export const DEMO_SCRIPTS: Script[] = [
  {
    name: 'pin',
    match: /\b(pin|shaft|bolt|turn|drehen|welle|stift)\b/i,
    steps: [
      ({ userText, messages }) => {
        const s = stockFrom(messages);
        if (!s.bar) return [say('This demo turns pins on the lathe; switch the machine to the lathe example first.')];
        const [d = Math.min(16, s.bar.d - 2), len = 25] = nums(userText);
        if (d >= s.bar.d) return [say(`Ø${d} does not fit in the Ø${s.bar.d} bar.`)];
        return [
          say(`Plan: face, turn Ø${d} over ${len} mm, chamfer the end, part off with 3 mm extra for the face of the next part.`),
          use('add_operation', { operation: { type: 'lathe_face', tool: 1, z: 0 } }),
          use('add_operation', { operation: { type: 'lathe_turn', tool: 1, diameter: d, zEnd: -len } }),
          use('add_operation', { operation: { type: 'lathe_chamfer', tool: 1, diameter: d, z: 0, size: 0.5 } }),
          use('add_operation', { operation: { type: 'lathe_partoff', tool: 2, z: -(len + 3) } }),
        ];
      },
      [say('Done: faced, turned and chamfered, then parted off. Check the tool change to the parting blade (M0 pause) and the stickout before you run it.')],
    ],
  },
  {
    name: 'pocket',
    match: /\b(pocket|tasche)\b/i,
    steps: [
      ({ userText, messages }) => {
        const s = stockFrom(messages);
        if (!s.block) return [say('This demo mills pockets; switch the machine to the mill example first.')];
        const [w = 30, h = 20, depth = 5] = nums(userText);
        if (w + 4 > s.block.x || h + 4 > s.block.y) return [say(`A ${w}×${h} pocket does not fit in the ${s.block.x}×${s.block.y} block with walls left.`)];
        return [
          say(`Plan: a ${w}×${h} pocket, ${depth} mm deep, centred in the block.`),
          use('add_operation', {
            operation: { type: 'mill_pocket_rect', tool: 1, x: (s.block.x - w) / 2, y: (s.block.y - h) / 2, w, h, zBottom: -depth },
          }),
        ];
      },
      [say('Added the pocket. The endmill ramps into each level at 3°, so it does not need to be centre-cutting.')],
    ],
  },
  {
    name: 'hex',
    match: /\b(hex|sechskant)\b/i,
    steps: [
      ({ userText, messages }) => {
        const s = stockFrom(messages).round;
        if (!s) return [say('This demo mills a hex on round stock in the rotary; set up a mill with a rotary and a round bar first.')];
        if (!s.endmill) return [say('The tool table has no end mill for the flats.')];
        const [across = Math.floor(s.d * 0.85), len = Math.min(15, s.len - 5)] = nums(userText);
        if (across >= s.d) return [say(`A hex ${across} across flats does not come out of the Ø${s.d} bar.`)];
        if (len > s.len) return [say(`${len} mm is longer than the ${s.len} mm out of the chuck.`)];
        const [x0, x1] = s.left ? [s.len - len, s.len] : [0, len];
        return [
          say(`Plan: six flats, ${across} across, over the ${len} mm at the free end of the bar, the part turned 60° between them.`),
          use('add_operation', { operation: { type: 'mill_face', tool: s.endmill, z: across / 2, x0, x1, around: { count: 6 } } }),
        ];
      },
      [say('Added the hex: the tool rises to the clear height before each turn of A. Check which way +A turns and that the bar runs true before you run it.')],
    ],
  },
  {
    name: 'flood',
    match: /\b(flood|coolant|kühlung|kühlmittel)\b/i,
    steps: [
      [use('get_job', {})],
      ({ messages }) => {
        // the job as get_job answered: the tool the first operation uses, as it is, with flood on
        const result = messages.at(-1)?.content.find((b) => b.type === 'tool_result');
        const job = result?.type === 'tool_result' ? (JSON.parse(result.content) as { job: { tools: { id: number; name: string; functions?: string[] }[]; operations: { tool: number }[] } }).job : undefined;
        const tool = job?.tools.find((t) => t.id === (job.operations[0]?.tool ?? 1));
        if (!tool) return [say('The tool table is empty: there is no tool to put flood on.')];
        return [say(`Flood on T${tool.id} ${tool.name}.`), use('set_tool', { tool: { ...tool, functions: [...new Set([...(tool.functions ?? []), 'flood'])] } })];
      },
      [say('Flood is on with that tool: the program switches it on before the first cut and off at the tool change and the end. If the check says flood is not wired, wire it in Machine settings → Outputs.')],
    ],
  },
];

export const DEMO_FALLBACK =
  'This is the offline demo: it only knows four requests, e.g. "turn a pin Ø16 x 25" (lathe), "pocket 30 x 20 x 5" (mill), "hex 17 across" (round stock in the rotary) or "flood on" (on the tool of the first operation). Add an API key in Settings to talk to a real model.';
