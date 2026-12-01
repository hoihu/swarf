/**
 * The Machine tab's link to ncSender (src/lib/ncsender.ts) against a pretend client: connecting,
 * running only a checked program, polling, and a lost link that is not a stop.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { EXAMPLES, analyze, runnable, type Runnable } from '@swarf/cam';
import { NcSenderNoController, type JobState, type Status } from '@swarf/grbl';
import { openNcSender, type NcClient } from '../src/lib/ncsender.ts';

type Poll = Awaited<ReturnType<NcClient['poll']>>;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Records every call; `next` is what the next poll answers. */
class FakeClient implements NcClient {
  readonly base = 'http://192.168.1.20:8090';
  calls: string[] = [];
  loaded: { program: string; filename: string } | null = null;
  next: Poll = { link: 'ok', job: 'idle', status: { state: 'Idle', wpos: [0, 0, 5] } };
  noController = false;
  async connect() {
    this.calls.push('connect');
    if (this.noController) throw new NcSenderNoController(`ncSender at ${this.base} is not connected to a controller. Connect it in ncSender first.`);
  }
  async load(program: string, filename: string) {
    this.calls.push('load');
    this.loaded = { program, filename };
  }
  async start() {
    this.calls.push('start');
  }
  async pause() {
    this.calls.push('pause');
  }
  async resume() {
    this.calls.push('resume');
  }
  async stop() {
    this.calls.push('stop');
  }
  async sendCommand(command: string) {
    this.calls.push(`send ${command}`);
  }
  async poll(): Promise<Poll> {
    return this.next;
  }
}

function events() {
  const seen = { jobs: [] as JobState[], status: null as Status | null, progress: [] as number[][], links: [] as [boolean, string | undefined][], notes: [] as string[] };
  return {
    seen,
    ev: {
      status: (s: Status) => (seen.status = s),
      progress: (a: number, t: number, src: number) => seen.progress.push([a, t, src]),
      job: (s: JobState) => seen.jobs.push(s),
      link: (lost: boolean, why?: string) => seen.links.push([lost, why]),
      note: (text: string) => seen.notes.push(text),
    },
  };
}

/** The mill example cut down to the operations of its first tool: one tool, no tool change. */
function oneTool(): { name: string; run: Runnable } {
  const job = EXAMPLES.mill();
  const t = job.operations[0]!.tool;
  job.operations = job.operations.filter((o) => o.tool === t);
  const r = runnable(job, analyze(job));
  if (!r.ok) throw new Error('the example should pass its checks');
  return { name: job.name, run: r };
}

let close: (() => Promise<void>) | null = null;
afterEach(async () => {
  await close?.();
  close = null;
});

async function open(c = new FakeClient()) {
  const { seen, ev } = events();
  const link = await openNcSender(c, ev, { pollMs: 5 });
  close = () => link.close();
  return { c, seen, link };
}

describe('the Machine tab through ncSender', () => {
  it('connects and polls the machine state', async () => {
    const { c, seen, link } = await open();
    expect(c.calls).toEqual(['connect']);
    expect(link.label).toBe('ncSender 192.168.1.20:8090');
    await wait(30);
    expect(seen.status?.state).toBe('Idle');
  });

  it('ncSender up, controller not connected: its own error, nothing asked of ncSender', async () => {
    const c = new FakeClient();
    c.noController = true;
    const err = await openNcSender(c, events().ev, { pollMs: 5 }).catch((e: Error) => e);
    expect(err).toBeInstanceOf(NcSenderNoController);
    expect(c.calls).toEqual(['connect']);
  });

  it('Run: load-temp named after the job, then start; the first tool already in', async () => {
    const { c, link } = await open();
    const { name, run } = oneTool();
    await link.run(run, { name, firstToolLoaded: true });
    expect(c.calls).toEqual(['connect', 'load', 'start']);
    expect(c.loaded?.filename).toBe(`${name.replace(/[^\w.-]+/g, '-')}.nc`);
    // the pause for loading the first tool is passed over, as over USB; nothing else changes
    const lines = run.text.split('\n');
    const m0 = lines.indexOf('M0');
    expect(c.loaded?.program).toBe([...lines.slice(0, m0), ...lines.slice(m0 + 1)].join('\n'));
    // only a checked program: a string is not a Runnable
    // @ts-expect-error a raw string never reaches ncSender
    await expect(link.run('G0 X0', { name })).rejects.toThrow();
  });

  it('a program with tool changes is refused before anything is sent', async () => {
    const { c, link } = await open();
    const job = EXAMPLES.mill();
    const r = runnable(job, analyze(job));
    expect(r.ok).toBe(true);
    await expect(link.run(r as Runnable, { name: job.name, firstToolLoaded: true })).rejects.toThrow(/tool change/);
    expect(c.calls).toEqual(['connect']);
  });

  it('a running job polled: its state and progress, lines counted as in the whole program', async () => {
    const { c, seen, link } = await open();
    const { name, run } = oneTool();
    await link.run(run, { name, firstToolLoaded: true });
    const m0 = run.text.split('\n').indexOf('M0');
    c.next = { link: 'ok', job: 'running', status: { state: 'Run' }, line: m0 + 5, total: 400 };
    await wait(30);
    expect(seen.jobs).toContain('running');
    // (line m0+5 of what was sent is line m0+6 of the program: the M0 was left out)
    expect(seen.progress.at(-1)).toEqual([m0 + 5, 400, m0 + 5]);
  });

  it('just after Run, an idle report from before the start is not taken as the end', async () => {
    const { c, seen, link } = await open();
    const { name, run } = oneTool();
    await link.run(run, { name, firstToolLoaded: true });
    c.next = { link: 'ok', job: 'idle', status: { state: 'Idle' } };
    await wait(30);
    expect(seen.jobs.at(-1)).toBe('running');
  });

  it('a failed poll is a lost link, not a stopped job', async () => {
    const { c, seen, link } = await open();
    const { name, run } = oneTool();
    await link.run(run, { name, firstToolLoaded: true });
    c.next = { link: 'ok', job: 'running', status: { state: 'Run' }, line: 3, total: 400 };
    await wait(30);
    c.next = { link: 'lost', job: 'running', message: 'ncSender at http://192.168.1.20:8090 did not answer within 5 s.' };
    await wait(30);
    expect(seen.links).toEqual([[true, expect.stringMatching(/did not answer[\s\S]*may still be running/)]]);
    expect(seen.jobs).not.toContain('stopped');
    expect(seen.jobs.at(-1)).toBe('running');
    c.next = { link: 'ok', job: 'running', status: { state: 'Run' }, line: 9, total: 400 };
    await wait(30);
    expect(seen.links.at(-1)).toEqual([false, undefined]);
  });

  it('Hold, Resume and Stop go to ncSender; commands through send-command; routines are refused', async () => {
    const { c, seen, link } = await open();
    await link.send('$X');
    await link.hold();
    await link.resume();
    await link.stop();
    expect(c.calls).toEqual(['connect', 'send $X', 'pause', 'resume', 'stop']);
    expect(await link.request('G38.2 Z-10 F50')).toMatchObject({ ok: false });
    expect(c.calls).not.toContain('send G38.2 Z-10 F50');
    await link.override('\x90');
    expect(seen.notes.at(-1)).toMatch(/override/i);
  });
});
