/**
 * #1002 piece 1: the old sidebar chat summariser is gone.
 *
 * T1 (source scan): `chat-memory.ts` no longer holds the summariser or the
 * delete path. T4 (keep-test, passes before and after the deletion):
 * `getMemoryContext` is what the sidebar still uses, so its contract is
 * pinned here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

import { getMemoryContext } from './chat-memory';

describe('#1002 T1: chat-memory.ts holds no summariser and no delete path', () => {
  const source = readFileSync(resolve(__dirname, 'chat-memory.ts'), 'utf8');
  // Needles are built by concatenation so a repo-wide search for the old
  // names does not match this test file.
  const dead = [
    'run' + 'Compaction',
    'should' + 'Compact',
    'delete' + 'OldMessages',
    'delete_old' + '_chat_messages',
    'save_chat' + '_memory',
    'get_chat_message' + '_count',
  ];
  for (const needle of dead) {
    it(`does not mention ${needle}`, () => {
      expect(source).not.toContain(needle);
    });
  }
});

describe('#1002 T4 (keep-test): getMemoryContext still reads get_chat_memory', () => {
  beforeEach(() => invokeMock.mockReset());

  it('passes projectId null for undefined and returns null for an empty result', async () => {
    invokeMock.mockResolvedValue(null);
    const result = await getMemoryContext(undefined);
    expect(invokeMock).toHaveBeenCalledWith('get_chat_memory', { projectId: null });
    expect(result).toBeNull();
  });

  it('returns the stored text and passes the project id through', async () => {
    invokeMock.mockResolvedValue('a stored summary');
    const result = await getMemoryContext('proj-1');
    expect(invokeMock).toHaveBeenCalledWith('get_chat_memory', { projectId: 'proj-1' });
    expect(result).toBe('a stored summary');
  });

  it('turns an empty string into null', async () => {
    invokeMock.mockResolvedValue('');
    expect(await getMemoryContext('proj-1')).toBeNull();
  });
});
