/**
 * Assistant feedback: problems and ideas about swarf itself that the assistant noted with
 * report_problem, kept in this browser for the user to read, dismiss or open as a GitHub issue
 * (prefilled; nothing is sent until the user submits it there). Display only: changes no job.
 */
import { ProblemReport } from '@swarf/agent';
import { load, save } from './persist.ts';

const KEY = 'swarf.feedback';
const MOST = 100;
const ISSUE = 'https://github.com/hoihu/swarf/issues/new?';
const URL_MAX = 6000;
const CUT = '\n\n[truncated; see Assistant feedback in swarf]';

export type Feedback = ProblemReport & {
  /** When it was last reported (ISO). */
  at: string;
  /** The job's name at the time. */
  job: string;
  /** How often it was reported. */
  count: number;
};

const readable = (f: unknown): f is Feedback => {
  const e = f as Partial<Feedback> | null;
  return ProblemReport.safeParse(e).success && typeof e?.at === 'string' && typeof e.job === 'string' && Number.isInteger(e.count) && e.count! >= 1;
};

export function loadFeedback(): Feedback[] {
  const l = load<unknown>(KEY, []);
  return Array.isArray(l) ? l.filter(readable).slice(-MOST) : [];
}

export const saveFeedback = (list: Feedback[]): void => save(KEY, list);

const sameTitle = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The list with the report last (a title already there is replaced and counted again); at most 100. */
export function addFeedback(list: Feedback[], r: ProblemReport, job: string, at: string): { list: Feedback[]; result: 'noted' | 'duplicate' } {
  const had = list.find((f) => sameTitle(f.title, r.title));
  const entry: Feedback = { ...ProblemReport.parse(r), at, job, count: (had?.count ?? 0) + 1 };
  return { list: [...list.filter((f) => f !== had), entry].slice(-MOST), result: had ? 'duplicate' : 'noted' };
}

const KINDS: Record<Feedback['kind'], string> = { bug: 'Bug', missing_feature: 'Missing feature', confusing: 'Confusing', idea: 'Idea' };
export const kindLabel = (k: Feedback['kind']): string => KINDS[k];

const query = (title: string, body: string) => `${ISSUE}title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;

/** A new GitHub issue prefilled with the report, under 6000 characters (the body cut short when it must be). */
export function issueUrl(f: Feedback): string {
  const part = (h: string, t?: string) => (t ? `**${h}**\n${t}\n\n` : '');
  const body =
    `Reported by swarf's assistant (${kindLabel(f.kind).toLowerCase()}).\n\n` +
    part('What it tried', f.tried) +
    part('What happened', f.happened) +
    part('What would have helped', f.helped) +
    `Job: ${f.job}\nDate: ${f.at.slice(0, 10)}${f.count > 1 ? `\nReported ${f.count} times` : ''}`;
  const title = `Assistant: ${f.title}`;
  const full = query(title, body);
  if (full.length <= URL_MAX) return full;
  // whole characters (an emoji is two code units), as many as fit
  const chars = Array.from(body);
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (query(title, chars.slice(0, mid).join('') + CUT).length <= URL_MAX) lo = mid;
    else hi = mid - 1;
  }
  return query(title, chars.slice(0, lo).join('') + CUT);
}
