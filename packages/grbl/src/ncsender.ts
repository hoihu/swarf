/**
 * A client for ncSender's REST API (https://github.com/siganberg/ncSender, the server in
 * src/NcSender.Server): ncSender is a G-code sender on the LAN that talks to the controller
 * itself, so this hands it a whole program and asks it to run, hold, resume or stop, and polls
 * its state. It is not a Transport: nothing here streams lines. The program it is given has been
 * checked by the app already; this sends that string as it is and writes no G-code of its own.
 * ncSender has no authentication: anyone on the LAN can do what this does.
 */
import type { MachineState, Status } from './status.ts';
import type { JobState } from './streamer.ts';
import type { ControllerReadout } from './readback.ts';

const DEFAULT_PORT = 8090;

/** One poll of /api/server-state. A lost link keeps the last job state: the machine may still be running. */
interface NcPoll {
  link: 'ok' | 'lost';
  job: JobState;
  status?: Status;
  /** Progress through the loaded program, from ncSender's jobLoaded. */
  line?: number;
  total?: number;
  /** Why the link is lost. */
  message?: string;
}

interface WireJob {
  filename?: string;
  status?: string | null;
  currentLine?: number;
  totalLines?: number;
}

interface WireState {
  machineState?: {
    connected?: boolean;
    status?: string;
    feedrateOverride?: number;
    rapidOverride?: number;
    spindleOverride?: number;
    Pn?: string;
    MPos?: string;
    WPos?: string;
    FS?: number[];
    Bf?: number[];
    /** From $I's [AXS:..]. */
    axes?: string | null;
  };
  jobLoaded?: WireJob | null;
}

/** GET /api/firmware (ncSender FirmwareData): the settings by id, as text. */
interface WireFirmware {
  firmwareVersion?: string | null;
  timestamp?: string | null;
  settings?: Record<string, { value?: string | null } | null>;
}

const KNOWN: MachineState[] = ['Idle', 'Run', 'Hold', 'Jog', 'Alarm', 'Door', 'Check', 'Home', 'Sleep', 'Tool'];

const JOB: Record<string, JobState> = { running: 'running', paused: 'paused', completed: 'done', stopped: 'stopped', error: 'failed' };

/** "x,y,z[,a]" → the three numbers and the fourth, if any. */
function position(s: string | undefined): { p?: [number, number, number]; a?: number } {
  if (!s) return {};
  const n = s.split(',').map((v) => (v.trim() === '' ? NaN : Number(v)));
  if (n.length < 3 || !n.slice(0, 3).every(Number.isFinite)) return {};
  return { p: [n[0]!, n[1]!, n[2]!], a: Number.isFinite(n[3]) ? n[3] : undefined };
}

function toStatus(m: NonNullable<WireState['machineState']>): Status {
  const [state, sub] = (m.status ?? '').split(':');
  const status: Status = { state: KNOWN.includes(state as MachineState) ? (state as MachineState) : 'Unknown' };
  if (sub !== undefined && sub !== '' && Number.isFinite(Number(sub))) status.sub = Number(sub);
  const mpos = position(m.MPos);
  if (mpos.p) status.mpos = mpos.p;
  if (mpos.p && mpos.a !== undefined) status.mposA = mpos.a;
  const wpos = position(m.WPos);
  if (wpos.p) status.wpos = wpos.p;
  if (wpos.p && wpos.a !== undefined) status.wposA = wpos.a;
  if (Number.isFinite(m.FS?.[0])) status.feed = m.FS![0]!;
  if (Number.isFinite(m.FS?.[1])) status.spindle = m.FS![1]!;
  const ov = [m.feedrateOverride, m.rapidOverride, m.spindleOverride];
  if (ov.every((v) => typeof v === 'number' && Number.isFinite(v))) status.ov = ov as [number, number, number];
  if (Number.isFinite(m.Bf?.[0]) && Number.isFinite(m.Bf?.[1])) status.buf = [m.Bf![0]!, m.Bf![1]!];
  if (m.Pn) status.pins = m.Pn;
  return status;
}

/** ncSender's error bodies: a bare string, { error } (ApiError) or { message }. */
function reason(body: unknown): string | undefined {
  if (typeof body === 'string' && body) return body;
  if (body && typeof body === 'object') {
    const b = body as { error?: unknown; message?: unknown };
    if (typeof b.error === 'string') return b.error;
    if (typeof b.message === 'string') return b.message;
  }
  return undefined;
}

/** ncSender answers, but has no controller connected (connect it in ncSender: this client never does). */
export class NcSenderNoController extends Error {}

export class NcSender {
  /** e.g. http://192.168.1.20:8090 */
  readonly base: string;
  readonly #timeoutMs: number;
  readonly #loadTimeoutMs: number;
  #connected = false;
  /** The filename we loaded with load-temp and have not started yet. */
  #loaded: string | null = null;
  #job: JobState = 'idle';

  /** `target`: a host ("192.168.1.20", port 8090), "host:port", or a full base URL. */
  constructor(target: string, opts: { timeoutMs?: number; loadTimeoutMs?: number } = {}) {
    const url = new URL(/^[a-z]+:\/\//i.test(target) ? target : `http://${target}`);
    if (!url.port) url.port = String(DEFAULT_PORT);
    this.base = `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
    this.#timeoutMs = opts.timeoutMs ?? 5000;
    this.#loadTimeoutMs = opts.loadTimeoutMs ?? 30000;
  }

  /** ncSender answers and has a controller connected. Does not ask ncSender to connect one. */
  async connect(): Promise<void> {
    this.#connected = false;
    const health = (await this.#request('GET', '/api/health')) as { status?: string } | undefined;
    if (health?.status !== 'ok') throw new Error(`${this.base} answered, but not as ncSender does (no health status "ok").`);
    const cnc = (await this.#request('GET', '/api/cnc/status')) as { isConnected?: boolean } | undefined;
    if (!cnc?.isConnected) throw new NcSenderNoController(`ncSender at ${this.base} is not connected to a controller. Connect it in ncSender first.`);
    this.#connected = true;
  }

  /** Hands ncSender the program (load-temp: not saved in its file library). It does not start it. */
  async load(program: string, filename: string): Promise<void> {
    this.#needConnected();
    this.#loaded = null;
    await this.#request('POST', '/api/gcode-files/load-temp', { content: program, filename }, this.#loadTimeoutMs);
    this.#loaded = filename;
  }

  /** Runs the program this client loaded, once: each run needs its own load(). */
  async start(): Promise<void> {
    this.#needConnected();
    const mine = this.#loaded;
    if (mine === null) throw new Error('Load a program first: ncSender runs only what this session loaded.');
    const st = (await this.#request('GET', '/api/gcode-job/status')) as { jobLoaded?: boolean; job?: WireJob | null } | undefined;
    const theirs = st?.jobLoaded ? st.job?.filename : undefined;
    if (theirs !== mine) {
      this.#loaded = null;
      throw new Error(`ncSender now has ${theirs ? `"${theirs}"` : 'no program'} loaded, not "${mine}": load it again.`);
    }
    this.#loaded = null;
    await this.#request('POST', '/api/gcode-job');
    this.#job = 'running';
  }

  /** Feed hold (ncSender sends !). */
  async pause(): Promise<void> {
    await this.#request('POST', '/api/gcode-job/pause');
  }

  /** Cycle start (ncSender sends ~). */
  async resume(): Promise<void> {
    await this.#request('POST', '/api/gcode-job/resume');
  }

  /** Feed hold, then soft reset, done by ncSender. */
  async stop(): Promise<void> {
    await this.#request('POST', '/api/gcode-job/stop');
  }

  /** One line to the controller through ncSender (e.g. $X). */
  async sendCommand(command: string): Promise<void> {
    const r = (await this.#request('POST', '/api/send-command', { command })) as { status?: string } | undefined;
    if (r?.status === 'error') throw new Error(`ncSender refused: ${reason(r) ?? 'the command failed'}`);
  }

  /** Polls /api/server-state. Never throws: a failure is a lost link and the job state stays as it was. */
  async poll(): Promise<NcPoll> {
    let s: WireState | undefined;
    try {
      s = (await this.#request('GET', '/api/server-state')) as WireState | undefined;
    } catch (e) {
      return { link: 'lost', job: this.#job, message: (e as Error).message };
    }
    const m = s?.machineState;
    if (!m || m.connected === false) {
      return { link: 'lost', job: this.#job, message: `ncSender at ${this.base} has lost the controller; the machine may still be moving.` };
    }
    const j = s?.jobLoaded;
    if (!j || !j.status) this.#job = 'idle';
    else if (JOB[j.status]) this.#job = JOB[j.status]!;
    const poll: NcPoll = { link: 'ok', job: this.#job, status: toStatus(m) };
    if (j && Number.isFinite(j.currentLine)) poll.line = j.currentLine;
    if (j && Number.isFinite(j.totalLines)) poll.total = j.totalLines;
    return poll;
  }

  /**
   * The controller's settings and axes as ncSender read them (`$I` and `$$`, when it connected
   * to the controller): two GETs. Not /api/firmware?refresh, which would have ncSender query the
   * controller again (with $ES/$EG/$ESH as well) in the middle of whatever it is doing.
   */
  async readController(): Promise<ControllerReadout> {
    const fw = (await this.#request('GET', '/api/firmware')) as WireFirmware | undefined;
    const st = (await this.#request('GET', '/api/server-state')) as WireState | undefined;
    const settings = new Map<number, number>();
    for (const [id, s] of Object.entries(fw?.settings ?? {})) {
      const v = s?.value?.trim() ? Number(s.value) : NaN;
      if (/^\d+$/.test(id) && Number.isFinite(v)) settings.set(Number(id), v);
    }
    const axes = st?.machineState?.axes;
    return { settings, axes: axes && /^[A-Z]+$/.test(axes) ? axes : null, version: fw?.firmwareVersion ?? undefined, readAt: fw?.timestamp ?? undefined };
  }

  #needConnected(): void {
    if (!this.#connected) throw new Error('Not connected to ncSender: connect first.');
  }

  async #request(method: 'GET' | 'POST', path: string, body?: unknown, timeoutMs = this.#timeoutMs): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(this.base + path, {
        method,
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new Error(unreachable(this.base, e, timeoutMs));
    }
    let text: string;
    try {
      text = await res.text();
    } catch (e) {
      throw new Error(unreachable(this.base, e, timeoutMs));
    }
    let parsed: unknown = text;
    try {
      parsed = text ? JSON.parse(text) : undefined;
    } catch {
      // Not JSON: keep the text for the message.
    }
    if (!res.ok) {
      const why = reason(parsed);
      throw new Error(why && res.status === 400 ? `ncSender refused: ${why}` : `ncSender answered ${method} ${path} with HTTP ${res.status}${why ? `: ${why}` : ''}.`);
    }
    return parsed;
  }
}

/** A plain sentence for a fetch that failed, not the system's error dump. */
function unreachable(base: string, e: unknown, timeoutMs: number): string {
  const err = e as { name?: string; cause?: { code?: string } };
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return `ncSender at ${base} did not answer within ${timeoutMs / 1000} s.`;
  const code = err?.cause?.code;
  const why =
    code === 'ECONNREFUSED' ? 'connection refused'
    : code === 'ENOTFOUND' || code === 'EAI_AGAIN' ? 'host not found'
    : code === 'EHOSTUNREACH' || code === 'ENETUNREACH' ? 'no route to the host'
    : code === 'ECONNRESET' ? 'the connection was dropped'
    : 'network error';
  return `Cannot reach ncSender at ${base} (${why}).`;
}
