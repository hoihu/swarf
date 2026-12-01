/**
 * The Machine tab through ncSender (a G-code sender on the LAN, packages/grbl NcSender): it gets
 * the checked program whole, runs, holds, resumes and stops it, and is polled for the machine and
 * job state. Shaped like the Streamer for machine.svelte.ts. What needs the controller's own answer
 * line by line (jogging, probing, setting zeros) or real-time bytes (overrides) is left to ncSender.
 */
import type { Runnable } from '@swarf/cam';
import type { JobState, NcSender, Reply, Status } from '@swarf/grbl';

export type NcClient = Pick<NcSender, 'base' | 'connect' | 'load' | 'start' | 'pause' | 'resume' | 'stop' | 'sendCommand' | 'poll'>;

export interface NcEvents {
  status?: (s: Status) => void;
  progress?: (acked: number, total: number, sourceLine: number) => void;
  job?: (state: JobState, message?: string) => void;
  /** ncSender stopped answering or lost the controller (true, and why), or is back (false). */
  link?: (lost: boolean, why?: string) => void;
  log?: (dir: 'in' | 'out', text: string) => void;
  /** Something the user should read (a refusal, a request that did not get through). */
  note?: (text: string) => void;
}

/** A pause of the program's own (as the Streamer has it). */
const PAUSE = /^M0*[01]$/i;
/** After Run, ncSender may still report the state from before the start for a moment. */
const START_GRACE_MS = 5000;
const NOT_HERE = 'Through ncSender, swarf runs, holds and stops programs only: jog, probe and set zeros in ncSender.';

/**
 * Checks ncSender answers and has a controller, then polls it. Throws NcSenderNoController when
 * ncSender is up without one (never asks it to connect one), an Error when it cannot be reached.
 */
export async function openNcSender(client: NcClient, ev: NcEvents, opts: { pollMs?: number } = {}): Promise<NcLink> {
  if (typeof location !== 'undefined' && location.protocol === 'https:' && client.base.startsWith('http:'))
    throw new Error(`This page came over https, and the browser does not let it talk to ncSender over plain http (${client.base}). Open swarf over http (e.g. npm run dev on this computer).`);
  try {
    await client.connect();
  } catch (e) {
    if (e instanceof Error && /\(network error\)/.test(e.message))
      e.message += ' Is the address right and ncSender running? If its own page opens at that address, the browser may be refusing the request (ncSender must allow other pages to call it: CORS).';
    throw e;
  }
  return new NcLink(client, ev, opts.pollMs ?? 400);
}

class NcLink {
  readonly label: string;
  #c: NcClient;
  #ev: NcEvents;
  #closed = false;
  #lost = false;
  #job: JobState = 'idle';
  /** When Run last started a job (0: not since connecting). */
  #startedAt = 0;
  /** Line (0-based) of the program left out when it was sent (the pause for the first tool), or -1. */
  #skipped = -1;
  #overrideNoted = false;

  constructor(client: NcClient, ev: NcEvents, pollMs: number) {
    this.#c = client;
    this.#ev = ev;
    this.label = `ncSender ${new URL(client.base).host}`;
    void this.#loop(pollMs);
  }

  get #busy(): boolean {
    return this.#job === 'running' || this.#job === 'paused';
  }

  /**
   * Hands ncSender the checked program (load-temp, named after the job) and starts it. A program
   * that pauses for a tool change is refused: at its M0 the controller would hold with no way to
   * set the new tool's length from here.
   */
  async run(program: Runnable, o: { name: string; firstToolLoaded?: boolean }): Promise<void> {
    if (typeof program !== 'object' || program?.ok !== true || typeof program.text !== 'string') throw new Error('Only a checked program runs.');
    if (this.#busy) throw new Error('A job is already running in ncSender.');
    if (this.#lost) throw new Error('ncSender does not answer.');
    const lines = program.text.split('\n');
    const bare = (l: string) => l.replace(/\([^)]*\)/g, '').replace(/;.*/, '').trim();
    let skip = -1;
    if (o.firstToolLoaded) {
      const p = lines.findIndex((l) => PAUSE.test(bare(l)));
      if (p >= 0 && !lines.slice(0, p).some((l) => /[XYZ]/i.test(bare(l)))) skip = p;
    }
    const pauses = lines.filter((l, i) => i !== skip && PAUSE.test(bare(l))).length;
    if (pauses > 0)
      throw new Error(`This program has ${pauses === 1 ? 'a tool change' : `${pauses} tool changes`}. Through ncSender the controller would hold there with no way to set the new tool's length from here: run it over USB or the network, or one job per tool.`);
    const text = skip >= 0 ? [...lines.slice(0, skip), ...lines.slice(skip + 1)].join('\n') : program.text;
    const filename = `${o.name.trim().replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '') || 'swarf'}.nc`;
    this.#ev.log?.('out', `(load ${filename} into ncSender: ${text.split('\n').length} lines)`);
    await this.#c.load(text, filename);
    this.#ev.log?.('out', '(start the job in ncSender)');
    await this.#c.start();
    this.#skipped = skip;
    this.#startedAt = Date.now();
    this.#setJob('running');
  }

  /** One line to the controller through ncSender, while no job runs. Its answer is not seen here. */
  async send(line: string): Promise<void> {
    const text = line.trim();
    if (!text) return;
    if (this.#busy) throw new Error('Not while a job runs.');
    this.#ev.log?.('out', text);
    await this.#c.sendCommand(text);
  }

  /** Routines that must see the controller's answer (jogging, probing, zeros) are not run through ncSender. */
  async request(_line: string): Promise<Reply> {
    return { ok: false, message: NOT_HERE };
  }

  async hold(): Promise<void> {
    await this.#tell('Hold', () => this.#c.pause());
  }

  async resume(): Promise<void> {
    await this.#tell('Resume', () => this.#c.resume());
  }

  /** ncSender holds the feed, then resets the controller. */
  async stop(): Promise<void> {
    const was = this.#busy;
    if (await this.#tell('Stop', () => this.#c.stop()))
      if (was) this.#setJob('stopped', 'Stopped through ncSender: feed hold, then the controller reset (spindle off).');
  }

  /** Overrides are real-time bytes: ncSender's REST API has none, so they are set in ncSender. */
  async override(_cmd: string): Promise<void> {
    if (this.#overrideNoted) return;
    this.#overrideNoted = true;
    this.#ev.note?.('Feed, rapid and spindle overrides are set in ncSender, not from here.');
  }

  async close(): Promise<void> {
    this.#closed = true;
  }

  /** Sends one of the job requests; a failure is said, not thrown (a Stop that did not get through must be seen). */
  async #tell(what: string, f: () => Promise<void>): Promise<boolean> {
    this.#ev.log?.('out', `(${what} through ncSender)`);
    try {
      await f();
      return true;
    } catch (e) {
      this.#ev.note?.(`${what} did not get through: ${e instanceof Error ? e.message : String(e)}${what === 'Stop' ? " If the machine is moving, use ncSender's screen or the machine's emergency stop." : ''}`);
      return false;
    }
  }

  #setJob(s: JobState, message?: string): void {
    if (s === this.#job && !message) return;
    this.#job = s;
    this.#ev.job?.(s, message);
  }

  async #loop(ms: number): Promise<void> {
    while (!this.#closed) {
      const p = await this.#c.poll();
      if (this.#closed) return;
      if (p.link === 'lost') {
        if (!this.#lost) {
          this.#lost = true;
          this.#ev.link?.(true, `${p.message ?? 'ncSender does not answer.'} ncSender, and the machine with it, may still be running: this is not a stop.`);
        }
      } else {
        if (this.#lost) {
          this.#lost = false;
          this.#ev.link?.(false);
        }
        if (p.status) this.#ev.status?.(p.status);
        if (p.line !== undefined && p.total !== undefined && p.line > 0) {
          const sent = p.line - 1;
          this.#ev.progress?.(p.line, p.total, this.#skipped >= 0 && sent >= this.#skipped ? sent + 1 : sent);
        }
        this.#onJob(p.job);
      }
      await new Promise((r) => setTimeout(r, ms));
    }
  }

  #onJob(j: JobState): void {
    if (j === this.#job) {
      // ncSender has taken up the job we started
      if (j !== 'idle') this.#startedAt = 0;
      return;
    }
    if (j === 'idle') {
      // the state from before our start, or a finished job's file unloaded: neither is news
      if (this.#startedAt && Date.now() - this.#startedAt < START_GRACE_MS) return;
      if (this.#job === 'done' || this.#job === 'stopped' || this.#job === 'failed') return;
    }
    this.#startedAt = 0;
    const why: Partial<Record<JobState, string>> = { done: 'Program finished (ncSender).', failed: 'ncSender reports the job failed: see its screen.' };
    this.#setJob(j, why[j]);
  }
}
