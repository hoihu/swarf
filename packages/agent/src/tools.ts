/**
 * The agent's tools: read the job, edit stock / tools / operations, look at the G-code, ask the
 * user. Every edit is validated with the job schema and answered with the fresh check results,
 * so the model sees the consequences of each step.
 */
import { z } from 'zod';
import {
  Job,
  MATERIALS,
  MaterialId,
  Operation,
  Stock,
  Tool,
  analyze,
  bbox,
  errorsOf,
  opLabel,
  runnable,
  suggest,
  withIds,
  type Diagnostic,
  type Program,
  type Runnable,
  Turn,
  addSetup,
  faceAfter,
  leftBy,
  mapPoint,
  setupList,
  switchSetup,
} from '@swarf/cam';
import type { ToolDefinition } from './types.ts';

/** Where the job lives (the app's store, or a plain variable in tests). */
export interface JobPort {
  get(): Job;
  set(job: Job): void;
  /** The pictures the user attached to the message being answered (for agents that cannot be handed them directly). */
  pictures?(): { data: string; mimeType: string }[];
  /** Keep a problem the assistant reports for the user to read (report_problem); 'duplicate': that title is already kept. */
  report?(r: ProblemReport): 'noted' | 'duplicate';
}

export interface ToolOutcome {
  /** What the model reads. */
  content: string;
  isError: boolean;
  /** For the chat's activity list. */
  label: string;
  detail: string;
  /** Pictures for the model to look at (base64). */
  images?: { data: string; mimeType: string }[];
}

export const TOOL_NAMES = {
  getJob: 'get_job',
  setStock: 'set_stock',
  addOp: 'add_operation',
  updateOp: 'update_operation',
  removeOp: 'remove_operation',
  moveOp: 'move_operation',
  setTool: 'set_tool',
  gcode: 'get_gcode',
  placeShape: 'place_shape',
  ask: 'ask_user',
  addSetup: 'add_setup',
  switchSetup: 'switch_setup',
  report: 'report_problem',
} as const;

/** A problem or an idea the assistant notes for the user about swarf itself (plain text; changes nothing). */
export const ProblemReport = z.object({
  kind: z.enum(['bug', 'missing_feature', 'confusing', 'idea']).describe('bug: swarf did something wrong; missing_feature: a capability the job needed; confusing: a tool or message that was unclear; idea: an improvement'),
  title: z.string().min(1).max(120).describe('Short, one line; the same title again counts as the same problem'),
  tried: z.string().max(1000).optional().describe('What you tried: the tool and its key inputs'),
  happened: z.string().min(1).max(1000).describe('What happened'),
  helped: z.string().max(1000).optional().describe('What would have helped'),
});
export type ProblemReport = z.infer<typeof ProblemReport>;

const AddSetupInput = z.object({
  turn: Turn.describe('How the block is turned from the setup in hand: over-y (flipped over left to right, the front stays the front), over-x (flipped over front to back), front-up / back-up / left-up / right-up (that face of the block as it lies now comes on top), quarter (a quarter turn counter-clockwise on the table), none'),
  name: z.string().max(60).optional().describe('What the setup is for, e.g. "Side holes"'),
});
const SwitchSetupInput = z.object({ setup: z.number().int().min(1).describe('Its number in the order, from 1') });

export const AskUser = z.object({
  question: z.string().min(1),
  options: z.array(z.string()).min(2).max(5),
});

const SetStockInput = z.object({
  stock: Stock.optional().describe('The raw stock (leave out to change only the material): bar on the lathe, block on the mill, round (a bar in the rotary\'s chuck) on a mill with a rotary'),
  workMaterial: MaterialId.optional().describe('Workpiece material class: sets speeds, feeds and depth per pass'),
  material: z.string().optional().describe('The grade or notes as the user said it, e.g. "6082", "C45", "POM"'),
  notes: z.string().optional().describe('How the work is held and what to remember at the machine, as the user said it; printed on the setup sheet'),
});
const AddOpInput = z.object({
  operation: Operation,
  before: z.string().optional().describe('Insert before this operation id (default: at the end)'),
});
const UpdateOpInput = z.object({
  id: z.string(),
  changes: z.record(z.string(), z.unknown()).describe('Fields to change; null removes an optional field. The type cannot change.'),
});
const RemoveOpInput = z.object({ id: z.string() });
const MoveOpInput = z.object({ id: z.string(), before: z.string().optional().describe('Move before this id (default: to the end)') });
const PlaceShapeInput = z.object({
  id: z.string(),
  x: z.number().describe('X of the drawing\'s left edge on the stock'),
  y: z.number().describe('Y of the drawing\'s bottom edge on the stock'),
});
const SetToolInput = z.object({ tool: Tool.describe('Adds the tool, or replaces the one with the same number') });
const GcodeInput = z.object({ opId: z.string().optional().describe('Only this operation'), maxLines: z.number().int().positive().max(400).default(120) });

function schemaOf(t: z.ZodType): Record<string, unknown> {
  const s = z.toJSONSchema(t, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  delete s.$schema;
  return s;
}

export const CAM_TOOLS: ToolDefinition[] = [
  {
    name: TOOL_NAMES.getJob,
    description: 'The whole job as JSON (machine, tools, stock, operations) plus the current check results. The per-turn job state already has a summary; call this for exact values.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: TOOL_NAMES.setStock,
    description: 'Set the raw stock (a bar on the lathe, a block on the mill, round stock in the rotary on a mill with one) and/or the workpiece material. The material sets speeds, feeds and depth per pass for every operation.',
    input_schema: schemaOf(SetStockInput),
  },
  {
    name: TOOL_NAMES.addOp,
    description:
      'Add an operation. Lathe: lathe_face, lathe_turn, lathe_profile (a whole outline with chamfers and radii, from points or from an imported side-view drawing, roughed and finished with nose radius compensation), lathe_chamfer, lathe_groove, lathe_bore (boring bar, in a drilled hole), lathe_thread (G33 passes, external or internal), lathe_partoff, lathe_drill (all sizes are diameters, Z0 = finished face, negative Z towards the chuck). ' +
      'Mill: mill_face, mill_pocket_rect, mill_pocket_circle, mill_contour_rect, mill_contour and mill_pocket (an imported drawing, by shape id), mill_drill, mill_slot (between two points, as wide as the tool or wider), mill_spot (a pointed cutter marks hole positions; a spot a little wider than the hole leaves it chamfered), mill_chamfer (along an edge: a shape, a rectangle or a circle; needs a chamfer tool with its angle), mill_engrave (a line of text in a single-line font), mill_thread (thread milling with a single-form thread mill, internal in a drilled hole or external on a boss) (X0 Y0 = stock front-left corner, Z0 = top after facing). ' +
      'Speeds and feeds come from the tool table unless you override rpm/feed. Answers with the check results.',
    input_schema: schemaOf(AddOpInput),
  },
  {
    name: TOOL_NAMES.updateOp,
    description: 'Change fields of an operation (e.g. {"diameter": 19.8} or {"stepDown": 1.5}).',
    input_schema: schemaOf(UpdateOpInput),
  },
  { name: TOOL_NAMES.removeOp, description: 'Remove an operation.', input_schema: schemaOf(RemoveOpInput) },
  { name: TOOL_NAMES.moveOp, description: 'Reorder: move an operation before another one, or to the end.', input_schema: schemaOf(MoveOpInput) },
  {
    name: TOOL_NAMES.setTool,
    description: 'Add a tool to the tool table or replace one. Only when the user describes a tool they have; never invent tools silently.',
    input_schema: schemaOf(SetToolInput),
  },
  {
    name: TOOL_NAMES.placeShape,
    description: 'Move an imported drawing on the stock: its extents\' lower-left corner goes to (x, y).',
    input_schema: schemaOf(PlaceShapeInput),
  },
  { name: TOOL_NAMES.gcode, description: 'The generated G-code (one operation, or the start of the program). Refused while the job has errors (check or G-code lint): the answer is then the errors, not G-code.', input_schema: schemaOf(GcodeInput) },
  {
    name: TOOL_NAMES.addSetup,
    description:
      'Mill: add another clamping of the same part after the setup in hand, with the block turned, and take it in hand (stock, operations, clamps and notes are then that setup\'s; tools, material and drawings are shared). Use it when a feature is on a face the tool cannot reach from above. The new stock is what the setup in hand leaves, lying the new way, with X0 Y0 at its front-left corner and Z0 on its top; the result says where the corners and the old top went, so positions can be carried over without mirroring them.',
    input_schema: schemaOf(AddSetupInput),
  },
  { name: TOOL_NAMES.switchSetup, description: 'Take another setup of the job in hand (see the setups line in the job state).', input_schema: schemaOf(SwitchSetupInput) },
  {
    name: TOOL_NAMES.ask,
    description: 'Ask the user one question with 2–5 concrete options when a decision has a real trade-off you cannot settle yourself (e.g. which tool, material unknown and it matters). Ends your turn.',
    input_schema: schemaOf(AskUser),
  },
  {
    name: TOOL_NAMES.report,
    description: 'Note a problem with swarf itself for the user to read under Assistant feedback: a tool that refused unexpectedly, a message that was unclear, a capability that is missing, something you had to work around. Once per problem. It changes nothing in the job and does not ask the user anything.',
    input_schema: schemaOf(ProblemReport),
  },
];

/** The checks for the model; with the job, an error that works out its own fix (cam's suggest) says it. */
export function formatDiagnostics(d: Diagnostic[], job?: Job, limit = 12): string {
  if (!d.length) return 'checks: clean';
  const fix = (x: Diagnostic) => {
    const s = job && suggest(job, x);
    return s ? ` Fix: ${s.text} (${s.opId} ${Object.entries(s.set).map(([k, v]) => `${k} ${v}`).join(', ')})` : '';
  };
  const lines = d.slice(0, limit).map((x) => `  ${x.severity.toUpperCase()} ${x.code}${x.opId ? ` [${x.opId}]` : ''}: ${x.message}${fix(x)}`);
  if (d.length > limit) lines.push(`  … ${d.length - limit} more`);
  return `checks: ${errorsOf(d).length} error(s), ${d.filter((x) => x.severity === 'warning').length} warning(s)\n${lines.join('\n')}`;
}

/** One operation's lines of the whole program: from the line after the operation before it to its last move. */
function linesOf(r: Runnable, program: Program, opId: string): string[] {
  let n = 0;
  let from = 0;
  let to = -1;
  for (const s of program.segments)
    for (let k = 0; k < s.moves.length; k++, n++) {
      const line = r.lineOfMove[n] ?? -1;
      if (line < 0) continue;
      if (s.opId === opId) to = Math.max(to, line);
      else if (to < 0) from = Math.max(from, line + 1);
    }
  return r.text.split('\n').slice(from, to + 1);
}

function after(job: Job, what: string): string {
  const a = analyze(job);
  return `${what}\n${formatDiagnostics(a.diagnostics, job)}\nestimated time: ${Math.round(a.seconds / 6) / 10} min`;
}

const zodMessage = (e: z.ZodError) => e.issues.map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; ');

/** Run one CAM tool against the job. Unknown tools return null (the loop handles ask_user itself). */
export function runCamTool(port: JobPort, name: string, input: unknown): ToolOutcome | null {
  const fail = (label: string, msg: string): ToolOutcome => ({ content: msg, isError: true, label, detail: msg });
  const commit = (label: string, next: unknown, what: string): ToolOutcome => {
    const parsed = Job.safeParse(next);
    if (!parsed.success) return fail(label, `Rejected: ${zodMessage(parsed.error)}`);
    const job = { ...parsed.data, operations: withIds(parsed.data.operations) };
    port.set(job);
    return { content: after(job, what), isError: false, label, detail: what };
  };
  const job = port.get();

  switch (name) {
    case TOOL_NAMES.getJob: {
      const a = analyze(job);
      return {
        // drawings as a summary: their points would swamp the answer
        content: JSON.stringify({
          job: { ...job, shapes: job.shapes.map((sh) => ({ id: sh.id, name: sh.name, at: sh.at, paths: sh.paths.map((p) => ({ closed: p.closed, points: p.pts.length })), circles: sh.circles })) },
          checks: a.diagnostics,
          seconds: Math.round(a.seconds),
        }),
        isError: false,
        label: 'read job',
        detail: `${job.operations.length} operation(s)`,
      };
    }
    case TOOL_NAMES.setStock: {
      const p = SetStockInput.safeParse(input);
      if (!p.success) return fail('stock', `Invalid input: ${zodMessage(p.error)}`);
      const { stock: s, workMaterial, material, notes } = p.data;
      if (!s && !workMaterial && material === undefined && notes === undefined) return fail('stock', 'Give the stock, the material or both.');
      if (s?.kind === 'round' && !(job.machine.kind === 'mill' && job.machine.rotary))
        return fail('stock', `Round stock needs a mill with a rotary (4th axis) set up; this ${job.machine.kind} has none. Use ${job.machine.kind === 'lathe' ? 'a bar' : 'a block'}, or ask the user to switch on the rotary in the machine settings.`);
      const parts: string[] = [];
      if (s) parts.push(s.kind === 'bar' ? `stock: bar Ø${s.diameter}, ${s.stickout} mm out` : s.kind === 'round' ? `stock: round bar Ø${s.diameter}, ${s.length} mm out of the rotary's chuck` : `stock: block ${s.x}×${s.y}×${s.z}`);
      if (notes !== undefined) parts.push('setup notes');
      if (workMaterial || material) parts.push(`material: ${MATERIALS[workMaterial ?? job.workMaterial].name.toLowerCase()}${material ? ` ${material}` : ''}`);
      return commit('stock', { ...job, ...(s ? { stock: s } : {}), ...(workMaterial ? { workMaterial } : {}), ...(material !== undefined ? { material: material || undefined } : {}), ...(notes !== undefined ? { notes: notes || undefined } : {}) }, parts.join('; '));
    }
    case TOOL_NAMES.addOp: {
      const p = AddOpInput.safeParse(input);
      if (!p.success) return fail('add operation', `Invalid input: ${zodMessage(p.error)}`);
      const ops = withIds([...job.operations, p.data.operation]);
      const added = ops.at(-1)!;
      if (job.operations.some((o) => o.id === added.id)) return fail('add operation', `Id ${added.id} is taken.`);
      const rest = ops.slice(0, -1);
      const at = p.data.before ? rest.findIndex((o) => o.id === p.data.before) : -1;
      if (p.data.before && at < 0) return fail('add operation', `No operation ${p.data.before}.`);
      if (at >= 0) rest.splice(at, 0, added);
      else rest.push(added);
      return commit(`add · ${added.id}`, { ...job, operations: rest }, `added ${added.id}: ${opLabel(added)}`);
    }
    case TOOL_NAMES.updateOp: {
      const p = UpdateOpInput.safeParse(input);
      if (!p.success) return fail('update operation', `Invalid input: ${zodMessage(p.error)}`);
      const i = job.operations.findIndex((o) => o.id === p.data.id);
      if (i < 0) return fail('update operation', `No operation ${p.data.id}.`);
      const old = job.operations[i]!;
      const merged: Record<string, unknown> = { ...old };
      for (const [k, val] of Object.entries(p.data.changes)) {
        if (k === 'type' || k === 'id') continue;
        if (val === null) delete merged[k];
        else merged[k] = val;
      }
      const op = Operation.safeParse(merged);
      if (!op.success) return fail('update operation', `Rejected: ${zodMessage(op.error)}`);
      const ops = [...job.operations];
      ops[i] = op.data;
      return commit(`update · ${old.id}`, { ...job, operations: ops }, `updated ${old.id}: ${opLabel(op.data)}`);
    }
    case TOOL_NAMES.removeOp: {
      const p = RemoveOpInput.safeParse(input);
      if (!p.success) return fail('remove operation', `Invalid input: ${zodMessage(p.error)}`);
      if (!job.operations.some((o) => o.id === p.data.id)) return fail('remove operation', `No operation ${p.data.id}.`);
      return commit(`remove · ${p.data.id}`, { ...job, operations: job.operations.filter((o) => o.id !== p.data.id) }, `removed ${p.data.id}`);
    }
    case TOOL_NAMES.moveOp: {
      const p = MoveOpInput.safeParse(input);
      if (!p.success) return fail('move operation', `Invalid input: ${zodMessage(p.error)}`);
      const op = job.operations.find((o) => o.id === p.data.id);
      if (!op) return fail('move operation', `No operation ${p.data.id}.`);
      const rest = job.operations.filter((o) => o !== op);
      const at = p.data.before ? rest.findIndex((o) => o.id === p.data.before) : -1;
      if (p.data.before && at < 0) return fail('move operation', `No operation ${p.data.before}.`);
      if (at >= 0) rest.splice(at, 0, op);
      else rest.push(op);
      return commit(`move · ${op.id}`, { ...job, operations: rest }, `order: ${rest.map((o) => o.id).join(', ')}`);
    }
    case TOOL_NAMES.setTool: {
      const p = SetToolInput.safeParse(input);
      if (!p.success) return fail('tool', `Invalid input: ${zodMessage(p.error)}`);
      const t = p.data.tool;
      const tools = [...job.tools.filter((x) => x.id !== t.id), t].sort((a, b) => a.id - b.id);
      return commit(`tool · T${t.id}`, { ...job, tools }, `T${t.id}: ${t.name}`);
    }
    case TOOL_NAMES.placeShape: {
      const p = PlaceShapeInput.safeParse(input);
      if (!p.success) return fail('place drawing', `Invalid input: ${zodMessage(p.error)}`);
      const sh = job.shapes.find((x) => x.id === p.data.id);
      if (!sh) return fail('place drawing', `No drawing ${p.data.id}.`);
      const b = bbox(sh.paths.map((q) => q.pts))!;
      const at = { x: p.data.x - b.minX, y: p.data.y - b.minY };
      return commit(`place · ${sh.id}`, { ...job, shapes: job.shapes.map((x) => (x.id === sh.id ? { ...x, at } : x)) }, `${sh.id} now at X${p.data.x} Y${p.data.y}`);
    }
    case TOOL_NAMES.gcode: {
      const p = GcodeInput.safeParse(input ?? {});
      if (!p.success) return fail('G-code', `Invalid input: ${zodMessage(p.error)}`);
      const a = analyze(job);
      if (p.data.opId && !a.program.segments.some((s) => s.opId === p.data.opId)) return fail('G-code', `No generated operation ${p.data.opId}.`);
      const r = runnable(job, a);
      if (!r.ok) return { content: `No G-code while the job has errors (none of it, not even one operation's). Fix them first:\n${formatDiagnostics(r.errors, job)}`, isError: true, label: 'G-code', detail: `${r.errors.length} error(s)` };
      const lines = p.data.opId ? linesOf(r, a.program, p.data.opId) : r.text.split('\n');
      const shown = lines.slice(0, p.data.maxLines);
      const more = lines.length - shown.length;
      return { content: shown.join('\n') + (more > 0 ? `\n… ${more} more lines` : ''), isError: false, label: `G-code${p.data.opId ? ` · ${p.data.opId}` : ''}`, detail: `${lines.length} lines` };
    }
    case TOOL_NAMES.addSetup: {
      const p = AddSetupInput.safeParse(input);
      if (!p.success) return fail('setup', `Invalid input: ${zodMessage(p.error)}`);
      try {
        const before = job.stock;
        const size = leftBy(job, analyze(job));
        const next = addSetup(job, p.data.turn, p.data.name, size);
        const out = commit('setup', next, `added setup ${next.setups!.at + 1}: ${next.setups!.name}`);
        if (out.isError || before.kind !== 'block' || next.stock.kind !== 'block') return out;
        // where things went, so that positions are carried over and not mirrored
        const to = next.stock;
        const from = { ...before, x: size.x, y: size.y, z: size.z, top: size.oz };
        const at = (x: number, y: number, z: number) => {
          const q = mapPoint(p.data.turn, from, to, { x: x - size.ox, y: y - size.oy, z });
          return `X${+q.x.toFixed(2)} Y${+q.y.toFixed(2)} Z${+q.z.toFixed(2)}`;
        };
        const faces = (['top', 'front', 'left'] as const).map((f) => `the old ${f} is now the ${faceAfter(p.data.turn, f)}`).join(', ');
        out.content += `\nThe block now lies ${to.x}×${to.y}×${to.z} (X×Y×Z); ${faces}. In the new setup's coordinates: the part's front-left top corner in the setup before (X${size.ox} Y${size.oy} Z0 there) is at ${at(size.ox, size.oy, 0)}, its back-right top corner (X${size.ox + size.x} Y${size.oy + size.y} Z0 there) at ${at(size.ox + size.x, size.oy + size.y, 0)}. Positions from the setup before must be converted the same way. The part comes over as that setup leaves it (its pockets and holes are in the new stock; what is cut there again is air).`;
        return out;
      } catch (e) {
        return fail('setup', e instanceof Error ? e.message : String(e));
      }
    }
    case TOOL_NAMES.switchSetup: {
      const p = SwitchSetupInput.safeParse(input);
      if (!p.success) return fail('setup', `Invalid input: ${zodMessage(p.error)}`);
      try {
        const next = switchSetup(job, p.data.setup - 1);
        return commit('setup', next, `setup ${p.data.setup} in hand: ${setupList(next).setups[p.data.setup - 1]!.name}`);
      } catch (e) {
        return fail('setup', e instanceof Error ? e.message : String(e));
      }
    }
    case TOOL_NAMES.report: {
      const p = ProblemReport.safeParse(input);
      if (!p.success) return fail('report', `Invalid input: ${zodMessage(p.error)}`);
      if (!port.report) return fail('report', 'Reporting problems is not available here; mention it in your reply instead.');
      const dup = port.report(p.data) === 'duplicate';
      return { content: dup ? 'Already noted for the user under Assistant feedback (counted again). Carry on with the job.' : 'Noted for the user under Assistant feedback. Carry on with the job.', isError: false, label: 'noted feedback', detail: p.data.title };
    }
    default:
      return null;
  }
}
