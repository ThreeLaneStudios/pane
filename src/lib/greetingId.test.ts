// #902: greeting ids are an enforced contract (the backend's has_messages rule trusts them).
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  GREETING_ID_PREFIX,
  PROJECT_GREETING_ID_PREFIX,
  newGreetingId,
  isGreetingId,
} from './constants';

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

const nonTestSources = () =>
  walk(join(process.cwd(), 'src/lib')).filter(
    (p) => /\.(ts|svelte)$/.test(p) && !/\.(test|spec)\.ts$/.test(p),
  );

describe('newGreetingId returns the documented prefixes', () => {
  it('uses greeting- for home and project-greeting- for project', () => {
    expect(GREETING_ID_PREFIX).toBe('greeting-');
    expect(PROJECT_GREETING_ID_PREFIX).toBe('project-greeting-');
    expect(newGreetingId('home')).toMatch(/^greeting-\d+$/);
    expect(newGreetingId('project')).toMatch(/^project-greeting-\d+$/);
  });

  it('isGreetingId accepts both shapes and rejects real message ids', () => {
    expect(isGreetingId(newGreetingId('home'))).toBe(true);
    expect(isGreetingId(newGreetingId('project'))).toBe(true);
    expect(isGreetingId('msg-1700000000000-abc')).toBe(false);
    expect(isGreetingId('ext-123')).toBe(false);
    expect(isGreetingId('')).toBe(false);
  });
});

describe('save_chat_message writers take greeting ids from newGreetingId', () => {
  it('the string greeting- appears only in constants.ts', () => {
    const offenders = nonTestSources()
      .filter((p) => !p.endsWith('/constants.ts'))
      .filter((p) => readFileSync(p, 'utf8').includes('greeting-'));
    expect(offenders).toEqual([]);
  });

  it('every raw invoke(save_chat_message) outside api.ts takes id from a newGreetingId variable', () => {
    for (const p of nonTestSources().filter((f) => !f.endsWith('/api.ts'))) {
      const src = readFileSync(p, 'utf8');
      const re = /invoke\(\s*'save_chat_message'\s*,\s*\{([\s\S]*?)\}\s*\)/g;
      for (const m of src.matchAll(re)) {
        const idMatch = m[1].match(/\bid:\s*([A-Za-z_$][\w$]*)/);
        expect(idMatch, `${p}: save_chat_message call without an id variable`).not.toBeNull();
        const v = idMatch![1].replace(/\$/g, '\\$');
        expect(
          new RegExp(`(const|let)\\s+${v}\\s*=\\s*newGreetingId\\(`).test(src),
          `${p}: id variable ${idMatch![1]} must be assigned from newGreetingId(`,
        ).toBe(true);
      }
    }
  });
});
