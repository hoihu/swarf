import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { NcSender, NcSenderNoController } from '../src/index.ts';

/** A few harmless lines: what the app would have checked and passed in. */
const PROGRAM = 'G21 G90\nG0 Z5\nM2\n';

/** A ServerState as ncSender serialises it (camelCase, GRBL fields keep their names). */
const runningState = () => ({
  machineState: {
    connected: true,
    status: 'Run',
    feedrateOverride: 110,
    rapidOverride: 50,
    spindleOverride: 90,
    Pn: 'P',
    MPos: '10.000,20.000,-3.000,90.000',
    WPos: '1.000,2.000,-0.500,45.000',
    WCO: '9.000,18.000,-2.500,45.000',
    FS: [600, 12000, 11980],
    Bf: [15, 1020],
    Ln: 3,
  },
  senderStatus: 'running',
  jobLoaded: { filename: 'part.nc', currentLine: 2, totalLines: 3, status: 'running', isTemporary: true },
});

/** /api/firmware as ncSender caches it from $I and $$ at connect (FirmwareData, cut down). */
const FIRMWARE = {
  version: '1.0',
  firmwareVersion: '1.1f.20240928:',
  timestamp: '2026-12-07T08:00:00.0000000Z',
  board: 'SuperLongBoard Ext',
  groups: {},
  settings: {
    '30': { id: 30, name: 'Maximum spindle speed', unit: 'RPM', dataType: 6, value: '6000.000' },
    '110': { id: 110, name: 'X-axis maximum rate', unit: 'mm/min', dataType: 6, value: '8000.000' },
    '112': { id: 112, name: 'Z-axis maximum rate', unit: 'mm/min', dataType: 6, value: '5000' },
    '341': { id: 341, name: 'Tool change mode', dataType: 3, value: '' },
    '481': { id: 481, name: 'Autoreport interval', dataType: 7 },
  },
};

/** Only the ncSender endpoints the client uses, with JobManager's refusals. */
class MockNcSender {
  requests: { method: string; path: string; body?: unknown }[] = [];
  cncConnected = true;
  loaded: { content: string; filename: string } | null = null;
  jobStatus: string | null = null;
  state: Record<string, unknown> = runningState();
  /** send-command answers 200 with status "error" and this message (as ncSender does). */
  commandError: string | null = null;
  /** Paths that never answer (a timeout). */
  hang = new Set<string>();
  server: Server;
  #open = new Set<ServerResponse>();

  constructor() {
    this.server = createServer((req, res) => void this.#handle(req, res));
  }

  async listen(): Promise<number> {
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    return (this.server.address() as AddressInfo).port;
  }

  async close(): Promise<void> {
    for (const r of this.#open) r.destroy();
    this.server.closeAllConnections();
    await new Promise((r) => this.server.close(r));
  }

  paths(): string[] {
    return this.requests.map((r) => `${r.method} ${r.path}`);
  }

  async #handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let text = '';
    for await (const chunk of req) text += chunk;
    const path = req.url ?? '/';
    const method = req.method ?? 'GET';
    this.requests.push({ method, path, body: text ? JSON.parse(text) : undefined });
    if (this.hang.has(path)) {
      this.#open.add(res);
      return;
    }
    const send = (code: number, body: unknown) => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const active = this.jobStatus === 'running' || this.jobStatus === 'paused';
    const key = `${method} ${path}`;
    switch (key) {
      case 'GET /api/health':
        return send(200, { status: 'ok', timestamp: new Date().toISOString() });
      case 'GET /api/cnc/status':
        return send(200, { isConnected: this.cncConnected, status: this.cncConnected ? 'connected' : 'disconnected' });
      case 'GET /api/server-state':
        return send(200, this.state);
      case 'GET /api/firmware':
        return send(200, FIRMWARE);
      case 'GET /api/gcode-job/status':
        return send(200, { jobLoaded: !!this.loaded, job: this.loaded ? { filename: this.loaded.filename, status: this.jobStatus } : null });
      case 'POST /api/gcode-files/load-temp': {
        const b = JSON.parse(text) as { content?: string; filename?: string };
        if (b.content == null || b.filename == null) return send(400, 'Content and filename are required');
        this.loaded = { content: b.content, filename: b.filename };
        this.jobStatus = null;
        return send(200, { success: true });
      }
      case 'POST /api/gcode-job':
        if (!this.loaded) return send(400, { error: 'No G-code file loaded' });
        if (active) return send(400, { error: 'A job is already running' });
        this.jobStatus = 'running';
        return send(200, { success: true });
      case 'POST /api/gcode-job/pause':
      case 'POST /api/gcode-job/resume':
      case 'POST /api/gcode-job/stop':
        if (!active) return send(400, { error: 'No active job' });
        this.jobStatus = path.endsWith('pause') ? 'paused' : path.endsWith('resume') ? 'running' : 'stopped';
        return send(200, { success: true });
      case 'POST /api/send-command':
        return send(200, this.commandError ? { status: 'error', error: this.commandError } : { status: 'success' });
    }
    send(404, 'Not found');
  }
}

let mock: MockNcSender;
afterEach(async () => {
  await mock?.close();
});

async function setup(timeoutMs = 300): Promise<{ client: NcSender; port: number }> {
  mock = new MockNcSender();
  const port = await mock.listen();
  return { client: new NcSender(`127.0.0.1:${port}`, { timeoutMs }), port };
}

describe('NcSender (ncSender REST client)', () => {
  it('builds the base URL from a host, host:port or a full URL', () => {
    expect(new NcSender('192.168.1.20').base).toBe('http://192.168.1.20:8090');
    expect(new NcSender('cnc.local:9000').base).toBe('http://cnc.local:9000');
    expect(new NcSender('http://10.0.0.5:8090/').base).toBe('http://10.0.0.5:8090');
  });

  it('connects: health, then the CNC status, never /api/cnc/connect', async () => {
    const { client } = await setup();
    await client.connect();
    expect(mock.paths()).toEqual(['GET /api/health', 'GET /api/cnc/status']);
  });

  it('refuses to connect when ncSender has no controller connected', async () => {
    const { client } = await setup();
    mock.cncConnected = false;
    const err = await client.connect().catch((e: Error) => e);
    // (its own kind: ncSender answers, only the controller is missing)
    expect(err).toBeInstanceOf(NcSenderNoController);
    expect((err as Error).message).toMatch(/not connected to a controller/);
    expect(mock.paths()).not.toContain('POST /api/cnc/connect');
  });

  it('says plainly when nothing answers or it is too slow', async () => {
    const { client, port } = await setup();
    mock.hang.add('/api/health');
    await expect(client.connect()).rejects.toThrow(`ncSender at http://127.0.0.1:${port} did not answer within 0.3 s`);
    await mock.close();
    const refused = new NcSender(`127.0.0.1:${port}`, { timeoutMs: 300 });
    const err = await refused.connect().catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(`Cannot reach ncSender at http://127.0.0.1:${port} (connection refused).`);
  });

  it('loads the program with load-temp, then starts it with POST /api/gcode-job', async () => {
    const { client } = await setup();
    await client.connect();
    await client.load(PROGRAM, 'part.nc');
    expect(mock.requests.find((r) => r.path === '/api/gcode-files/load-temp')?.body).toEqual({ content: PROGRAM, filename: 'part.nc' });
    await client.start();
    expect(mock.paths()).toContain('POST /api/gcode-job');
    expect(mock.paths()).not.toContain('POST /api/gcode-job/start');
    expect(mock.loaded?.content).toBe(PROGRAM);
    expect(mock.jobStatus).toBe('running');
  });

  it('pauses, resumes and stops on their own paths', async () => {
    const { client } = await setup();
    await client.connect();
    await client.load(PROGRAM, 'part.nc');
    await client.start();
    await client.pause();
    expect(mock.jobStatus).toBe('paused');
    await client.resume();
    expect(mock.jobStatus).toBe('running');
    await client.stop();
    expect(mock.jobStatus).toBe('stopped');
    expect(mock.paths().slice(-3)).toEqual(['POST /api/gcode-job/pause', 'POST /api/gcode-job/resume', 'POST /api/gcode-job/stop']);
    await expect(client.pause()).rejects.toThrow('ncSender refused: No active job');
  });

  it('never starts a job it did not load in this session', async () => {
    const { client } = await setup();
    await client.connect();
    await expect(client.start()).rejects.toThrow(/load a program first/i);
    expect(mock.paths()).not.toContain('POST /api/gcode-job');
    // Each run needs its own load.
    await client.load(PROGRAM, 'part.nc');
    await client.start();
    mock.jobStatus = 'completed';
    await expect(client.start()).rejects.toThrow(/load a program first/i);
    // Someone else loaded another file in ncSender between our load and start.
    await client.load(PROGRAM, 'part.nc');
    mock.loaded = { content: 'G0 X0\n', filename: 'other.nc' };
    const before = mock.paths().filter((p) => p === 'POST /api/gcode-job').length;
    await expect(client.start()).rejects.toThrow(/other\.nc/);
    expect(mock.paths().filter((p) => p === 'POST /api/gcode-job').length).toBe(before);
  });

  it('maps a ServerState onto Status and JobState, with a fourth axis', async () => {
    const { client } = await setup();
    await client.connect();
    const p = await client.poll();
    expect(p).toEqual({
      link: 'ok',
      job: 'running',
      line: 2,
      total: 3,
      status: {
        state: 'Run',
        mpos: [10, 20, -3],
        mposA: 90,
        wpos: [1, 2, -0.5],
        wposA: 45,
        feed: 600,
        spindle: 12000,
        ov: [110, 50, 90],
        buf: [15, 1020],
        pins: 'P',
      },
    });
    const map = async (status: string | null) => {
      mock.state = { ...runningState(), jobLoaded: status === null ? null : { ...runningState().jobLoaded, status } };
      return (await client.poll()).job;
    };
    expect(await map('paused')).toBe('paused');
    expect(await map('completed')).toBe('done');
    expect(await map('stopped')).toBe('stopped');
    expect(await map('error')).toBe('failed');
    expect(await map(null)).toBe('idle');
    mock.state = { ...runningState(), machineState: { ...runningState().machineState, status: 'Spinning' } };
    expect((await client.poll()).status?.state).toBe('Unknown');
  });

  it('a lost link is not a stopped job', async () => {
    const { client } = await setup();
    await client.connect();
    expect((await client.poll()).job).toBe('running');
    mock.hang.add('/api/server-state');
    const lost = await client.poll();
    expect(lost.link).toBe('lost');
    expect(lost.job).toBe('running');
    expect(lost.message).toMatch(/did not answer/);
    expect(lost.status).toBeUndefined();
    // ncSender answers but has lost the controller: the machine may still be moving.
    mock.hang.clear();
    mock.state = { ...runningState(), machineState: { ...runningState().machineState, connected: false }, jobLoaded: null };
    const noCnc = await client.poll();
    expect(noCnc.link).toBe('lost');
    expect(noCnc.job).toBe('running');
    expect(noCnc.message).toMatch(/controller/);
    // Back again.
    mock.state = runningState();
    expect(await client.poll()).toMatchObject({ link: 'ok', job: 'running' });
  });

  it('sendCommand posts { command } and surfaces an error answer', async () => {
    const { client } = await setup();
    await client.connect();
    await client.sendCommand('$X');
    expect(mock.requests.at(-1)).toEqual({ method: 'POST', path: '/api/send-command', body: { command: '$X' } });
    mock.commandError = 'Machine is in alarm state';
    await expect(client.sendCommand('G0 X1')).rejects.toThrow('ncSender refused: Machine is in alarm state');
  });

  it('reads the controller settings with two GETs: no refresh, no command, nothing posted', async () => {
    const { client } = await setup();
    mock.state = { ...runningState(), machineState: { ...runningState().machineState, axes: 'XYZA', axisCount: 4 } };
    const r = await client.readController();
    expect([...r.settings]).toEqual([[30, 6000], [110, 8000], [112, 5000]]);
    expect(r).toMatchObject({ axes: 'XYZA', version: '1.1f.20240928:', readAt: '2026-12-07T08:00:00.0000000Z' });
    expect(mock.paths()).toEqual(['GET /api/firmware', 'GET /api/server-state']);
    mock.state = runningState();
    expect((await client.readController()).axes).toBeNull();
  });
});
