/**
 * The agent loop: model ↔ tools ↔ job, plus a verification step that refuses to finish a
 * turn while the job has errors (within a fix budget). Ported from 4k7's loop
 * (packages/agent/src/loop.ts) with the kernel replaced by the CAM job.
 */
import { analyze, runnable } from '@swarf/cam';
import { SYSTEM_PROMPT, formatJobContext, formatVerification } from './prompt.ts';
import { AskUser, CAM_TOOLS, TOOL_NAMES, formatDiagnostics, runCamTool, type JobPort, type ToolOutcome } from './tools.ts';
import type { AgentEvent, Block, Message, Picture, Provider } from './types.ts';

export interface AgentOptions {
  provider: Provider;
  job: JobPort;
  /** Model calls per user turn. */
  maxSteps?: number;
  /** Verification rounds before giving up and reporting the remaining errors. */
  fixBudget?: number;
}

interface PendingQuestion {
  askId: string;
  otherResults: Block[];
}

const MAX_RESULT_CHARS = 16000;

export class Agent {
  readonly messages: Message[] = [];
  private pending: PendingQuestion | null = null;

  private opts: AgentOptions;

  constructor(opts: AgentOptions) {
    this.opts = opts;
  }

  setProvider(p: Provider): void {
    this.opts.provider = p;
  }

  get provider(): Provider {
    return this.opts.provider;
  }

  /** Forget the conversation (the job is unaffected). */
  reset(): void {
    this.messages.length = 0;
    this.pending = null;
  }

  /** `pictures`: what the user attached to this message (a photo of a part, a sketch), base64. */
  async run(userText: string, emit: (e: AgentEvent) => void, signal?: AbortSignal, pictures: Picture[] = []): Promise<void> {
    const maxSteps = this.opts.maxSteps ?? 30;
    const fixBudget = this.opts.fixBudget ?? 4;

    const context = formatJobContext(this.opts.job.get());
    const content: Block[] = [];
    // (after any tool results, which must come first; before the words about them)
    const shown: Block[] = pictures.map((p) => ({ type: 'image' as const, data: p.data, mimeType: p.mimeType }));
    if (pictures.length) userText = `${userText}\n\n[${pictures.length === 1 ? 'A picture is' : `${pictures.length} pictures are`} attached to this message.]`;
    if (this.pending) {
      content.push(...this.pending.otherResults, { type: 'tool_result', tool_use_id: this.pending.askId, content: `The user answered: ${userText}` });
      this.pending = null;
      content.push(...shown, { type: 'text', text: context });
    } else {
      content.push(...shown, { type: 'text', text: `${context}\n\n${userText}` });
    }
    this.messages.push({ role: 'user', content });

    let fixRounds = 0;
    for (let step = 0; ; step++) {
      if (signal?.aborted) return this.abort(emit);
      if (step >= maxSteps) {
        emit({ type: 'done', reason: 'budget', message: `Stopped after ${maxSteps} model calls.` });
        return;
      }

      let res;
      try {
        res = await this.opts.provider.step({
          system: SYSTEM_PROMPT,
          tools: CAM_TOOLS,
          messages: this.messages,
          ...(signal ? { signal } : {}),
          onText: (delta) => emit({ type: 'text', delta }),
          onThinking: (delta) => emit({ type: 'thinking', delta }),
        });
      } catch (e) {
        if (signal?.aborted) return this.abort(emit);
        emit({ type: 'done', reason: 'error', message: errorMessage(e) });
        return;
      }
      if (res.usage) emit({ type: 'usage', usage: res.usage, ...(res.model ? { model: res.model } : {}) });
      this.messages.push({ role: 'assistant', content: res.content, raw: res.raw });

      if (res.stop === 'refusal') {
        emit({ type: 'done', reason: 'refusal', message: res.detail ?? 'The model declined this request.' });
        this.closeDanglingToolUses('The request was declined.');
        return;
      }
      if (res.stop === 'max_tokens') {
        this.closeDanglingToolUses('Output was cut off (max_tokens); the tool call was not executed.');
        emit({ type: 'done', reason: 'max_tokens', message: 'The response hit the output limit.' });
        return;
      }
      if (res.stop === 'pause_turn') continue;

      const uses = res.content.filter((b): b is Extract<Block, { type: 'tool_use' }> => b.type === 'tool_use');
      if (uses.length) {
        const results: Block[] = [];
        let question: { id: string; q: { question: string; options: string[] } } | null = null;
        for (const u of uses) {
          if (signal?.aborted) {
            results.push({ type: 'tool_result', tool_use_id: u.id, content: 'Aborted by the user before execution.', is_error: true });
            continue;
          }
          if (u.name === TOOL_NAMES.ask) {
            const parsed = AskUser.safeParse(u.input);
            if (parsed.success && !question) {
              question = { id: u.id, q: parsed.data };
              continue;
            }
            results.push({ type: 'tool_result', tool_use_id: u.id, content: parsed.success ? 'Only one question per turn.' : `Invalid input: ${parsed.error.message}`, is_error: true });
            continue;
          }
          const r = this.execTool(u.name, u.input);
          emit({ type: 'tool', id: u.id, name: u.name, label: r.label, ok: !r.isError, detail: r.detail });
          results.push({ type: 'tool_result', tool_use_id: u.id, content: truncate(r.content), ...(r.isError ? { is_error: true } : {}) });
        }
        if (question) {
          this.pending = { askId: question.id, otherResults: results };
          emit({ type: 'question', question: question.q.question, options: question.q.options });
          emit({ type: 'done', reason: 'question' });
          return;
        }
        this.messages.push({ role: 'user', content: results });
        if (signal?.aborted) return this.abort(emit);
        continue;
      }

      // the model considers itself done: verify
      const job = this.opts.job.get();
      const done = runnable(job, analyze(job));
      const errors = done.ok ? [] : done.errors;
      if (errors.length && fixRounds < fixBudget) {
        fixRounds++;
        const message = formatVerification(formatDiagnostics(errors, job));
        emit({ type: 'verify', round: fixRounds, errors: errors.length, message });
        this.messages.push({ role: 'user', content: [{ type: 'text', text: message }] });
        continue;
      }
      emit({
        type: 'done',
        reason: 'complete',
        ...(errors.length ? { message: `${errors.length} error(s) remain after ${fixRounds} fix round(s).` } : {}),
      });
      return;
    }
  }

  private abort(emit: (e: AgentEvent) => void): void {
    this.closeDanglingToolUses('Aborted by the user.');
    emit({ type: 'done', reason: 'aborted' });
  }

  /** Keep the history valid: every tool_use needs a tool_result in the next user message. */
  private closeDanglingToolUses(reason: string): void {
    const last = this.messages.at(-1);
    if (last?.role !== 'assistant') return;
    const uses = last.content.filter((b) => b.type === 'tool_use') as Extract<Block, { type: 'tool_use' }>[];
    if (!uses.length) return;
    this.messages.push({ role: 'user', content: uses.map((u) => ({ type: 'tool_result', tool_use_id: u.id, content: reason, is_error: true })) });
  }

  private execTool(name: string, input: unknown): ToolOutcome {
    try {
      return runCamTool(this.opts.job, name, input) ?? { content: `Unknown tool ${name}`, isError: true, label: name, detail: 'unknown tool' };
    } catch (e) {
      const msg = errorMessage(e);
      return { content: `Tool failed: ${msg}`, isError: true, label: name, detail: msg };
    }
  }
}

function truncate(s: string): string {
  return s.length > MAX_RESULT_CHARS ? `${s.slice(0, MAX_RESULT_CHARS)}… [truncated]` : s;
}

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
