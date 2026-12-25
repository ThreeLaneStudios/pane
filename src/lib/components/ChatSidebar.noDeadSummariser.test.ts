/**
 * #1002 piece 1, T2 (source scan): `ChatSidebar.svelte` carries no trace of
 * the old sidebar summariser: no import, no call, no commented-out block.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

describe('#1002 T2: ChatSidebar.svelte has no dead summariser code', () => {
  const source = readFileSync(resolve(__dirname, 'ChatSidebar.svelte'), 'utf8');
  const dead = [
    'run' + 'Compaction',
    'should' + 'Compact',
    'delete' + 'OldMessages',
    'checkAndRun' + 'Compaction',
  ];
  for (const needle of dead) {
    it(`does not mention ${needle}`, () => {
      expect(source).not.toContain(needle);
    });
  }

  it('still imports getMemoryContext (the sidebar still uses it)', () => {
    expect(source).toContain('getMemoryContext');
  });
});

// #1251: the memory review window could never open (nothing set its state), so no render test can fail on it.
describe('#1251: ChatSidebar.svelte has no unreachable memory review window', () => {
  const source = readFileSync(resolve(__dirname, 'ChatSidebar.svelte'), 'utf8');
  it.each(['pendingSynthesis', 'showSynthesisReview', 'Memory Synthesis Review', 'modal-overlay'])('does not mention %s', (needle) => {
    expect(source).not.toContain(needle);
  });
});
