// README "What works", G-code: the list of G and M words there is the lint's (lint-gcode.ts), no more, no less.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { subsetWords } from '../src/lint-gcode.ts';

const readme = readFileSync(new URL('../../../README.md', import.meta.url), 'utf8');
const row = readme.split('\n').find((l) => l.startsWith('| G-code |'))!;
// the words the row says are written; its "No G96/G95, ..." sentence names what is not
const named = new Set([...row.replace(/No G\d+.*$/, '').matchAll(/\b[GM]\d+\b/g)].map((m) => m[0]));

describe('README G-code row', () => {
  it('names exactly the G and M words the lint accepts', () => {
    const accepted = new Set(subsetWords());
    expect([...accepted].filter((w) => !named.has(w)), 'accepted by the lint, missing in README').toEqual([]);
    expect([...named].filter((w) => !accepted.has(w)), 'in README, refused by the lint').toEqual([]);
  });
});
