/**
 * Proven on this setup: the programs that had a clean first run here (keys: provenKey), kept in
 * this browser, and the watch over a run that says whether it was one. Display only: being proven
 * turns no check, stop, gate or first-run rapid off.
 */
import type { JobState } from '@swarf/grbl';
import { load, save } from './persist.ts';

const KEY = 'swarf.proven';
const MOST = 200;

export interface Proven {
  key: string;
  /** When its first clean first run ended (ISO). */
  at: string;
}

export function loadProven(): Proven[] {
  const l = load<unknown>(KEY, []);
  return Array.isArray(l) ? l.filter((p): p is Proven => typeof p?.key === 'string' && typeof p?.at === 'string').slice(-MOST) : [];
}

export const saveProven = (list: Proven[]): void => save(KEY, list);

/** The list with `key` in it (last: the most recent), keeping the date of its first proving; at most 200. */
export function addProven(list: Proven[], key: string, at: string): Proven[] {
  const had = list.find((p) => p.key === key);
  return [...list.filter((p) => p.key !== key), had ?? { key, at }].slice(-MOST);
}

export const provenOf = (list: Proven[], key: string | null): Proven | undefined => (key ? list.find((p) => p.key === key) : undefined);

/**
 * One run, watched: clean only when it was a first run, through the streamer, from the start, every
 * stop reached and gone on from, and it ended done with no error, alarm, hold or lost link on the
 * way. Anything else, or anything unsure, and it is not.
 */
export class FirstRunWatch {
  #key: string | null = null;
  #stops: number[] = [];
  #reached = -1;

  begin(key: string | null, o: { firstRun: { line: number }[] | null; streamer: boolean; lineMap: unknown }): void {
    this.#key = o.firstRun && o.streamer && !o.lineMap ? key : null;
    this.#stops = (o.firstRun ?? []).map((s) => s.line);
    this.#reached = -1;
  }

  spoil(): void {
    this.#key = null;
  }

  /** An answer from the controller: an error or alarm spoils the run. */
  log(dir: 'in' | 'out', text: string): void {
    if (dir === 'in' && /^(error|alarm)/i.test(text.trim())) this.spoil();
  }

  /** The run's state (`stop`: the first-run stop it waits at). Gives the key once, when it ends as a clean first run. */
  job(state: JobState, stop: number | null): string | null {
    if (state === 'paused') {
      // held by hand (or the door) rather than at a stop
      if (stop === null) this.spoil();
      else this.#reached = Math.max(this.#reached, stop);
    }
    if (state === 'failed' || state === 'stopped' || state === 'idle') this.spoil();
    if (state !== 'done') return null;
    const key = this.#stops.every((l) => l <= this.#reached) ? this.#key : null;
    this.#key = null;
    return key;
  }
}
