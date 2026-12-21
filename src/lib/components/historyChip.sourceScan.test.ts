/**
 * historyChip.sourceScan.test.ts: #924 (Part of #799). The chip takes its target from the saved
 * call only, has no timers, opens through the host, and styles with tokens only.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const FILES = ['components/HistoryChip.svelte', 'utils/historyChip.ts'].map((path) => ({
  path,
  source: readFileSync(resolve(__dirname, '..', path), 'utf-8'),
}));

const RULES: Array<{ name: string; re: RegExp }> = [
  { name: 'reads reply or result text', re: /\.content\b|tool_results|toolResults/ },
  { name: 'has a timer', re: /\b(setTimeout|setInterval|requestAnimationFrame)\b/ },
  { name: 'calls navigateTo', re: /\bnavigateTo\b/ },
];

/** Comments are not code. */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, '').replace(/^\s*\/\/.*$/gm, '');

function problems(path: string, source: string): string[] {
  const out = RULES.filter((r) => r.re.test(code(source))).map((r) => `${path} ${r.name}`);
  const style = /<style>([\s\S]*)<\/style>/.exec(source)?.[1];
  if (style !== undefined) {
    const bare = code(style).replace(/var\([^)]*\)/g, '').replace(/\b1px solid\b/g, '');
    const literal = bare.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(|(?<![\w-])\d*\.?\d+(px|em|rem|%|ms|s)?(?![\w-])/);
    if (literal) out.push(`${path} has a literal in its styles: ${literal[0]}`);
  }
  return out;
}

describe('#924 the chip source', () => {
  it('sanity: both files were read and the component has styles', () => {
    expect(FILES[0].source).toContain('<style>');
    expect(FILES[0].source).toContain('var(--history-chip-height)');
    expect(FILES[1].source).toContain('readOpened');
  });

  it('passes every rule', () => {
    expect(FILES.flatMap((f) => problems(f.path, f.source))).toEqual([]);
  });

  it('INJECTION PROOF: each rule fails a sample that breaks it', () => {
    const samples = [
      'const t = message.content;',
      'const r = message.tool_results;',
      'setTimeout(go, 5);',
      "navigateTo({ view: 'trash' });",
      '<style>.a { height: 44px; }</style>',
      '<style>.a { color: #00E4E4; }</style>',
      '<style>.a { opacity: 0.5; }</style>',
    ];
    for (const s of samples) expect(problems('x', s).length, s).toBeGreaterThan(0);
    expect(problems('x', '<style>.a { border: 1px solid var(--a); height: var(--b); }</style>')).toEqual([]);
  });
});
