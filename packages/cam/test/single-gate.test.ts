// G-code text leaves swarf (Run, download, save_gcode, get_gcode, the agent finishing) only from
// `runnable` (pipeline.ts), which refuses it on a check error or a lint finding. So no code outside
// packages/cam/src may call `emit` itself, except what is listed here with its reason.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('../../../', import.meta.url).pathname;
const ALLOWED: Record<string, string> = {
  'apps/web/src/lib/store.svelte.ts': 'the G-code tab shows the text and maps lines to moves; Run and download take store.ready (runnable)',
};
const SOURCES = ['apps', 'tools', 'packages', 'scripts'];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (name === 'node_modules' || name === 'dist' || name === 'test' || name.startsWith('.')) return [];
    if (statSync(p).isDirectory()) return files(p);
    return /\.(ts|svelte|mjs|cjs|js)$/.test(name) ? [p] : [];
  });
}

/** Whether the file takes `emit` from the cam package (named, dynamic or by its path). */
function importsEmit(text: string): boolean {
  const named = /\{([^}]*)\}\s*(?:from\s*|=\s*await\s+import\(\s*)['"]@swarf\/cam['"]/g;
  for (const m of text.matchAll(named)) if (m[1]!.split(',').some((b) => /^\s*(?:type\s+)?emit\b/.test(b))) return true;
  const ns = /import\s*\*\s*as\s+(\w+)\s+from\s*['"]@swarf\/cam['"]/.exec(text);
  if (ns && new RegExp(`\\b${ns[1]}\\.emit\\b`).test(text)) return true;
  return /from\s*['"][^'"]*cam\/src\/emit(?:\.ts)?['"]/.test(text);
}

describe('one gate for G-code text', () => {
  it('nothing outside packages/cam/src calls emit, except the allow-list', () => {
    const found = SOURCES.flatMap((d) => files(join(ROOT, d)))
      .map((p) => relative(ROOT, p))
      .filter((p) => !p.startsWith('packages/cam/src/') && importsEmit(readFileSync(join(ROOT, p), 'utf8')));
    expect(found.filter((p) => !(p in ALLOWED))).toEqual([]);
    // an entry that no longer imports emit is dropped from the list
    expect(Object.keys(ALLOWED).filter((p) => !found.includes(p))).toEqual([]);
  });
});
