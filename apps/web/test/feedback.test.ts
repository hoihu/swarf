/** Assistant feedback: kept in this browser, deduplicated by title, and opened as a prefilled GitHub issue. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { addFeedback, issueUrl, loadFeedback, saveFeedback, type Feedback } from '../src/lib/feedback.ts';

function fakeStorage(): Map<string, string> {
  const m = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  });
  return m;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

const R = { kind: 'bug' as const, title: 'Groove refused', tried: 'add_operation lathe_groove', happened: 'GROOVE_WIDTH with a 3 mm blade', helped: 'say the blade width' };

describe('assistant feedback', () => {
  it('is kept and loaded back', () => {
    fakeStorage();
    const { list, result } = addFeedback([], R, 'Pin', '2026-12-12T10:00:00.000Z');
    expect(result).toBe('noted');
    saveFeedback(list);
    expect(loadFeedback()).toEqual([{ ...R, job: 'Pin', at: '2026-12-12T10:00:00.000Z', count: 1 }]);
  });

  it('counts the same title again instead of adding it twice', () => {
    const a = addFeedback([], R, 'Pin', '2026-12-12T10:00:00.000Z').list;
    const { list, result } = addFeedback(a, { kind: 'confusing', title: '  groove REFUSED ', happened: 'again' }, 'Bolt', '2026-12-12T11:00:00.000Z');
    expect(result).toBe('duplicate');
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ kind: 'confusing', happened: 'again', job: 'Bolt', at: '2026-12-12T11:00:00.000Z', count: 2 });
    expect(list[0]!.tried).toBeUndefined();
  });

  it('keeps the last 100', () => {
    let list: Feedback[] = [];
    for (let i = 0; i < 101; i++) list = addFeedback(list, { ...R, title: `t${i}` }, 'Pin', '2026-12-12T10:00:00.000Z').list;
    expect(list).toHaveLength(100);
    expect(list[0]!.title).toBe('t1');
    expect(list.at(-1)!.title).toBe('t100');
  });

  it('loads unreadable data as nothing, and drops unreadable entries', () => {
    const m = fakeStorage();
    m.set('swarf.feedback', '{not json');
    expect(loadFeedback()).toEqual([]);
    m.set('swarf.feedback', '{"a":1}');
    expect(loadFeedback()).toEqual([]);
    const good = { kind: 'idea', title: 'x', happened: 'y', at: '2026-12-12T10:00:00.000Z', job: 'Pin', count: 1 };
    m.set('swarf.feedback', JSON.stringify([good, { ...good, kind: 'rant' }, { ...good, count: 'two' }, null, 7]));
    expect(loadFeedback()).toEqual([good]);
  });

  it('opens a prefilled GitHub issue with everything encoded', () => {
    const f = addFeedback([], { kind: 'bug', title: 'Ø & #3 drill', happened: 'Zähne\nbroke & stuck #1', helped: '100% sure?' }, 'Flansch', '2026-12-12T10:00:00.000Z').list[0]!;
    const url = issueUrl(f);
    expect(url.startsWith('https://github.com/hoihu/swarf/issues/new?')).toBe(true);
    expect(url).not.toMatch(/[ \n#Øä]/);
    const q = new URL(url).searchParams;
    expect(q.get('title')).toBe('Assistant: Ø & #3 drill');
    const body = q.get('body')!;
    expect(body).toContain('Zähne\nbroke & stuck #1');
    expect(body).toContain('100% sure?');
    expect(body).toContain('Flansch');
    expect(body).toContain('2026-12-12');
    expect(body).toMatch(/reported by swarf's assistant/i);
    expect([...url.matchAll(/&/g)]).toHaveLength(1);
  });

  it('keeps a long report under 6000 characters with a note that it was cut', () => {
    const f = addFeedback([], { kind: 'bug', title: 'ü'.repeat(120), tried: 'ä&#'.repeat(333), happened: '€'.repeat(1000), helped: '😀'.repeat(500) }, 'Pin', '2026-12-12T10:00:00.000Z').list[0]!;
    const url = issueUrl(f);
    expect(url.length).toBeLessThanOrEqual(6000);
    expect(new URL(url).searchParams.get('body')!.endsWith('[truncated; see Assistant feedback in swarf]')).toBe(true);
  });
});
