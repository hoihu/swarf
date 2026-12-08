/**
 * The connected controller: one streamer over Web Serial or a WebSocket, or ncSender on the LAN
 * (ncsender.ts), its live status and the console.
 */
import { Recorder, recorded } from './record.ts';
import { provenKey, type FirstRunStop, type Runnable } from '@swarf/cam';
import { NcSender, NcSenderNoController, RT, SimGrbl, Streamer, readController, type ControllerReadout, type JobState, type ProbeResult, type Reply, type RunSample, type Status, type StreamerEvents, type Transport } from '@swarf/grbl';
import { simWorld } from './simworld.ts';
import type { SetupName } from './sim/setups.ts';
import { store } from './store.svelte.ts';
import { loadText, saveText } from './persist.ts';
import { openSerial, serialSupported } from './serial.ts';
import { openWebSocket } from './websocket.ts';
import { openNcSender } from './ncsender.ts';
import { rotaryGate } from './rotarygate.ts';
import { stopLines } from './switches.ts';
import { FirstRunWatch, addProven, loadProven, saveProven, type Proven } from './proven.ts';

const URL_KEY = 'swarf.grblUrl';
const NC_KEY = 'swarf.ncsenderUrl';

interface ConsoleLine {
  dir: 'in' | 'out' | 'note';
  text: string;
}

class Machine {
  connected = $state(false);
  label = $state('');
  status = $state<Status | null>(null);
  job = $state<JobState>('idle');
  message = $state('');
  acked = $state(0);
  total = $state(0);
  /** Program line (0-based) of the last acknowledged block. */
  line = $state(-1);
  console = $state<ConsoleLine[]>([]);
  readonly supported = serialSupported();
  /** Network address of a grblHAL board (ws://host:81), remembered. */
  url = $state<string>(loadText(URL_KEY) ?? '');
  /** ncSender's address (host, host:port or http://host:port; port 8090 if none), remembered. */
  ncUrl = $state<string>(loadText(NC_KEY) ?? '');
  /** Connected through ncSender: it runs the program; jogging, probing and overrides stay in ncSender. */
  ncsender = $state(false);
  /** Why the last try to reach ncSender failed: it does not answer, or it has no controller connected. */
  ncProblem = $state<'' | 'unreachable' | 'no-controller'>('');
  /** A connection is being made. */
  connecting = $state(false);
  /** Why the link is lost, when it is ncSender's. */
  lostWhy = $state('');
  #s: Streamer | Awaited<ReturnType<typeof openNcSender>> | null = null;
  /** The ncSender client while connected through it (to read the controller's settings). */
  #nc: NcSender | null = null;
  /** The simulated controller, while it is the one connected. */
  #sim: SimGrbl | null = null;
  /** What holds the block on the simulated mill's table (sim/setups.ts). */
  simSetup = $state<SetupName>(simWorld.setup);
  /** How fast the simulated machine runs against real time (1: real time). */
  simSpeed = $state(simWorld.speed);
  /** The last probing result (machine coordinates as the controller reports them). */
  probe = $state<ProbeResult | null>(null);
  /** Connected to the simulated controller (the simulated camera and probe world go with it). */
  simulated = $state(false);
  /** The simulated machine ran into something (the last time, in words). */
  crash = $state('');
  /**
   * The probe input has been seen closed since connecting: the circuit works. (Probing with a
   * broken wire drives the cutter into the plate.) The simulated one always works.
   */
  probeTested = $state(false);
  /** The controller stopped answering (cable, power, network). */
  lost = $state(false);
  /** Its axis letters ($I's [AXS:..]) and settings ($$), as said at connect: what the Run gate reads for a rotary. */
  axes = $state<string | null>(null);
  settings = $state.raw<ReadonlyMap<number, number>>(new Map());
  /** A first run waits at a stop before an operation's first cut: what comes next ('' when not). */
  atStop = $state('');
  /** …and where the run's checked text has the tool tip there (work coordinates, lathe: x a radius); null when not at a stop. */
  stopAt = $state.raw<FirstRunStop['at'] | null>(null);
  #stops: FirstRunStop[] = [];
  /** The last run as the streamer saw it, once it has ended (for its diary); null while it runs, through ncSender, or before any run. */
  diary = $state.raw<RunSample[] | null>(null);
  /** The programs proven on this setup by a clean first run (proven.ts), kept in this browser. Display only. */
  proven = $state.raw<Proven[]>(loadProven());
  #watch = new FirstRunWatch();

  #log(l: ConsoleLine): void {
    this.console = [...this.console.slice(-199), l];
  }

  /** Connect over USB (Web Serial), to `url` over the network, to ncSender at `ncUrl`, or to a simulated controller. */
  async connect(how: boolean | 'sim' | 'ncsender' = false, kind: 'lathe' | 'mill' = 'mill'): Promise<void> {
    if (this.#s || this.connecting) return;
    const network = how === true;
    this.ncProblem = '';
    this.connecting = true;
    try {
      let t: (Transport & { label: string }) | null = null;
      if (how === 'ncsender') {
        const address = this.ncUrl.trim();
        if (!address) throw new Error("Give ncSender's address, e.g. 192.168.1.20:8090");
        saveText(NC_KEY, address);
        let client: NcSender;
        try {
          client = new NcSender(address);
        } catch {
          throw new Error(`"${address}" is not an address: give host:port, e.g. 192.168.1.20:8090`);
        }
        this.message = '';
        try {
          this.#s = await openNcSender(client, { ...this.#events(), note: (text) => {
            this.message = text;
            this.note(text);
          } });
        } catch (e) {
          this.ncProblem = e instanceof NcSenderNoController ? 'no-controller' : 'unreachable';
          throw e;
        }
        this.ncsender = true;
        this.#nc = client;
        this.label = this.#s.label;
      } else if (how === 'sim') {
        // work zero somewhere in the travel, the tool waiting above the work
        const sim =
          kind === 'lathe'
            ? new SimGrbl({ lathe: true, wco: [-60, 0, -150], mpos: [-60 + 20, 0, -150 + 15], speed: simWorld.speed })
            : new SimGrbl({ wco: [-200, -120, -80], mpos: [-200 + 40, -120 + 25, -80 + 30], speed: simWorld.speed, axes: store.job.machine.rotary ? 4 : 3 });
        // the simulated reality sits where this work zero was at the start
        simWorld.origin = [...sim.wco] as [number, number, number];
        sim.contact = (p) => simWorld.contact(store.job, p, sim.a);
        // the simulated machine runs into things instead of stopping at them: say so
        simWorld.crashes = [];
        if (kind === 'mill')
          sim.onStep = (p, m) => {
            const n = simWorld.crashes.length;
            simWorld.watch(store.job, p, m.jog ? 'jog' : m.rapid ? 'rapid' : 'feed');
            const c = simWorld.crashes[n];
            if (c) {
              this.#watch.spoil();
              this.crash = `Simulated crash: the tool ran into the ${c.what} on a ${c.move} at X${(c.at[0] - sim.wco[0]).toFixed(1)} Y${(c.at[1] - sim.wco[1]).toFixed(1)} Z${(c.at[2] - sim.wco[2]).toFixed(1)}.`;
              this.record.ev(this.crash);
              this.#log({ dir: 'note', text: this.crash });
            }
          };
        // what the simulated camera sees: the machine where it really is (not the last status report), the laser as switched
        simWorld.truth = { pos: () => [...sim.pos] as [number, number, number], laser: () => {
          // the simulated line laser is lit by whatever output its function is wired to
          const o = store.job.machine.functions.find((f) => f.id === 'laser')?.output;
          return !!o && (o.kind === 'aux' ? !!sim.aux[o.p] : o.kind === 'm8' ? sim.flood : sim.mist);
        } };
        this.simulated = true;
        this.#sim = sim;
        t = sim;
      } else if (network) {
        const [address, protocol] = this.url.trim().split(/\s+/);
        if (!address) throw new Error('Give the controller\'s address, e.g. ws://192.168.1.50:81');
        saveText(URL_KEY, this.url.trim());
        t = await openWebSocket(/^wss?:\/\//.test(address) ? address : `ws://${address}`, protocol);
      } else t = await openSerial();
      if (t) {
        this.label = t.label;
        this.#s = new Streamer(recorded(t, this.record), this.#events());
      }
      this.record.ev(`connected: ${this.label}`);
      this.connected = true;
      this.probeTested = how === 'sim';
      // ask for build info: the OPT line tells the receive buffer size, AXS the axes; with a fourth, $$ says whether it is rotary
      if (t) void this.#askAxes(this.#s as Streamer);
    } catch (e) {
      this.message = e instanceof Error ? e.message : String(e);
    } finally {
      this.connecting = false;
    }
  }

  /** (Not awaited: a controller slow to answer holds nothing up; until it has, a rotary program is not run.) */
  async #askAxes(s: Streamer): Promise<void> {
    try {
      await s.request('$I');
      this.axes = s.axes;
      if ((s.axes?.length ?? 0) > 3 && (await s.request('$$')).ok) this.settings = new Map(s.settings);
    } catch {
      // not read: the Run gate refuses a rotary program and says so
    }
  }

  /** What the streamer (or the link to ncSender) reports, onto this. */
  #events() {
    return {
      status: (s: Status) => {
        // (the overrides come only with some reports: keep the last ones)
        this.status = s.ov || !this.status?.ov ? s : { ...s, ov: this.status.ov };
        if (s.pins?.includes('P')) this.probeTested = true;
      },
      probe: (p: ProbeResult) => (this.probe = p),
      progress: (a: number, total: number, src: number) => {
        this.acked = a;
        this.total = total;
        // (a program started in the middle: its lines as numbered in the whole program)
        this.line = this.#lineMap ? (this.#lineMap[src] ?? src) : src;
      },
      job: (state: JobState, message?: string) => {
        this.record.ev(`program: ${state}${message ? ` (${message})` : ''}`);
        this.job = state;
        if ((state === 'done' || state === 'stopped' || state === 'failed') && this.#s instanceof Streamer) this.diary = [...this.#s.diary];
        const stop = state === 'paused' && this.#s instanceof Streamer ? this.#s.atStop : null;
        this.atStop = stop?.text ?? '';
        this.stopAt = (stop && this.#stops.find((x) => x.line === stop.line)?.at) ?? null;
        const proven = this.#watch.job(state, stop?.line ?? null);
        if (proven) saveProven((this.proven = addProven(this.proven, proven, new Date().toISOString())));
        if (message) {
          this.message = message;
          this.#log({ dir: 'note', text: message });
        } else if (state === 'running') this.message = '';
        if (state === 'paused' && !this.atStop) this.message = 'Held. Resume goes on; Stop ends the program.';
        if (state === 'waiting') this.message = 'Tool change: the program waits and the machine is free. Change the tool, carry the zero over to it ("Tool changes" under Setting up: a stored offset, the tool setter, or touch it off by hand), then Resume. The tool then rises straight up to the travel height before it goes anywhere.';
        if (state === 'done') this.message = 'Program finished.';
      },
      link: (lost: boolean, why?: string) => {
        this.lost = lost;
        this.lostWhy = why ?? '';
        if (lost) this.#watch.spoil();
        this.record.ev(lost ? `the controller stopped answering${why ? `: ${why}` : ''}` : 'the controller answers again');
        if (lost) this.#log({ dir: 'note', text: why ?? 'The controller does not answer any more.' });
      },
      log: (dir: 'in' | 'out', text: string) => {
        this.#watch.log(dir, text);
        this.#log({ dir, text });
      },
    } satisfies StreamerEvents;
  }

  /** One line and the controller's answer to it (for routines that must know it went through). */
  async request(line: string): Promise<Reply> {
    if (!this.#s) return { ok: false, message: 'Not connected.' };
    try {
      return await this.#s.request(line);
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : String(e) };
    }
  }

  /**
   * The controller's settings and axes, only read: `$I` and `$$` over USB or the network (when it
   * is idle), two GETs of what ncSender read at its connect.
   */
  async readController(): Promise<ControllerReadout> {
    if (this.#nc) return this.#nc.readController();
    if (!(this.#s instanceof Streamer)) throw new Error('Not connected.');
    if (this.status?.state !== 'Idle' || this.job === 'running' || this.job === 'paused' || this.job === 'waiting') throw new Error('The controller must be idle to be asked for its settings.');
    return readController(this.#s);
  }

  /** Put another way of holding the block on the simulated table. */
  setSimSetup(v: SetupName): void {
    simWorld.setup = v;
    this.simSetup = v;
  }

  /** Let the simulated machine run faster or slower than real time (also while it moves). */
  setSimSpeed(v: number): void {
    simWorld.speed = v;
    this.simSpeed = v;
    if (this.#sim) this.#sim.speed = v;
    this.record.ev(`Simulator speed: ${v}×`);
  }

  async disconnect(): Promise<void> {
    this.record.ev('disconnected');
    this.#watch.spoil();
    await this.#s?.close();
    this.#s = null;
    this.#nc = null;
    this.#sim = null;
    this.connected = false;
    this.simulated = false;
    this.ncsender = false;
    this.lost = false;
    this.lostWhy = '';
    this.crash = '';
    this.probeTested = false;
    this.axes = null;
    this.settings = new Map();
    simWorld.truth = null;
    this.status = null;
    this.job = 'idle';
  }

  #lineMap: number[] | null = null;
  /**
   * `program`: only what `runnable` let through. `firstToolLoaded`: the user has just confirmed it, so the program's pause for loading it is
   * passed over. `lineMap`: for a program that is the rest of a longer one, each of its lines'
   * number in the whole one (so the G-code tab and the preview show the right place).
   */
  async run(program: Runnable, firstToolLoaded = false, lineMap: number[] | null = null, firstRun: FirstRunStop[] | null = null): Promise<void> {
    if (!this.#s) return;
    // (ncSender streams the program itself: swarf cannot hold it between lines)
    if (firstRun && !(this.#s instanceof Streamer)) {
      this.message = 'A first run needs the USB or network connection: through ncSender swarf cannot hold the program.';
      return;
    }
    // a program that turns the rotary: only on a controller that said it has it (rotarygate.ts)
    const no = rotaryGate(store.job, store.analysis.program, this);
    if (no) {
      this.message = no.message;
      this.record.ev(`run refused: ${no.code}`);
      return;
    }
    try {
      this.acked = 0;
      this.line = -1;
      this.diary = null;
      this.#lineMap = lineMap;
      this.#stops = firstRun ?? [];
      this.#watch.begin(lineMap ? null : provenKey(store.job, store.analysis.program, program.text), { firstRun, streamer: this.#s instanceof Streamer, lineMap });
      this.record.ev(`Run pressed: ${program.text.split('\n').length} lines${lineMap ? ', starting in the middle' : ''}${firstToolLoaded ? ', first tool already in' : ''}${firstRun ? `, first run (${firstRun.length} stops, rapids 25 %)` : ''}; job "${store.job.name}"${this.ncsender ? ', through ncSender' : ''}`);
      if (this.#s instanceof Streamer) await this.#s.run(program.text, { skipLeadingPause: firstToolLoaded, ...(firstRun && { firstRun }) });
      else await this.#s.run(program, { name: store.job.name, firstToolLoaded });
    } catch (e) {
      this.message = e instanceof Error ? e.message : String(e);
      this.record.ev(`run refused: ${this.message}`);
    }
  }

  async send(line: string): Promise<void> {
    try {
      await this.#s?.send(line);
    } catch (e) {
      this.message = e instanceof Error ? e.message : String(e);
    }
  }

  /** A line for the console that is neither sent nor received. */
  note(text: string): void {
    this.record.ev(text);
    this.#log({ dir: 'note', text });
  }
  hold = () => this.#s?.hold();
  async resume(): Promise<void> {
    try {
      await this.#s?.resume();
    } catch (e) {
      this.message = e instanceof Error ? e.message : String(e);
    }
  }
  /** A first run waits at a stop: on to the operation's first cut. */
  async go(): Promise<void> {
    this.record.ev('Go on pressed');
    try {
      if (this.#s instanceof Streamer) await this.#s.go();
    } catch (e) {
      this.message = e instanceof Error ? e.message : String(e);
    }
  }
  /** Stop everything: nothing more is sent, motion is held, then the controller reset (spindle off) and every output the machine maps switched off (switches.ts). */
  stop = () => {
    this.record.ev('Stop pressed');
    return this.#s?.stop(stopLines(store.job.machine));
  };

  feed = (cmd: 'feed100' | 'feedPlus10' | 'feedMinus10') => this.#s?.override(RT[cmd]);
  /** Rapid override: 100, 50 or 25 %. */
  rapid = (pct: 100 | 50 | 25) => this.#s?.override(RT[`rapid${pct}`]);
  jogCancel = () => this.#s?.override(RT.jogCancel);

  /** Everything sent and received since the page was opened, with times (record.ts). */
  record = new Recorder();

  /**
   * The record as a text file's contents: what build and browser this is, the session, and at the
   * end the controller's settings and state (asked for now, when it is idle) and the job, so that
   * what happened can be followed and tried again elsewhere.
   */
  async logText(): Promise<string> {
    // (through ncSender the answers would not come back here)
    const idle = this.connected && !this.ncsender && this.status?.state === 'Idle' && this.job !== 'running' && this.job !== 'paused';
    if (idle) {
      this.record.ev('asked for the log: build info, settings, offsets and modes follow');
      for (const q of ['$I', '$$', '$#', '$G']) {
        try {
          await this.#s?.send(q);
        } catch {
          // whatever it answers is in the record
        }
      }
      await new Promise((r) => setTimeout(r, 700));
    } else this.record.ev(this.ncsender ? 'asked for the log: connected through ncSender, which keeps the controller\'s answers' : this.connected ? 'asked for the log while the controller was busy: its settings were not asked for' : 'asked for the log while not connected');
    const job = $state.snapshot(store.job);
    const head = [
      'swarf session log',
      `saved: ${new Date().toISOString()}`,
      `build: ${typeof __SWARF_BUILD__ === 'string' ? __SWARF_BUILD__ : 'dev'}`,
      `browser: ${navigator.userAgent}`,
      `connection: ${this.connected ? this.label : 'not connected'}${this.simulated ? ' (simulated)' : ''}`,
      `job: ${job.name} (${job.machine.kind}), ${job.operations.length} operations; checks: ${store.analysis.diagnostics.map((d) => d.code).join(' ') || 'clean'}`,
      'lines: seconds since the page was opened, > sent, < received, # what the app did. Status polls are left out; a status report repeated unchanged is counted.',
    ];
    return this.record.text(head, ['---- the job (File > Open a job reads this, saved on its own as .json) ----', JSON.stringify({ swarf: 'job', version: 1, job })]);
  }
  /** Spindle speed override (the controller keeps it between 10 and 200 %). */
  spindleOv = (cmd: 'spindle100' | 'spindlePlus10' | 'spindleMinus10' | 'spindlePlus1' | 'spindleMinus1') => this.#s?.override(RT[cmd]);
}

export const machine = new Machine();
if (import.meta.env.DEV && typeof window !== "undefined") (window as unknown as { __swarfMachine?: Machine }).__swarfMachine = machine;
