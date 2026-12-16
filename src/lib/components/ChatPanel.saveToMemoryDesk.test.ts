/**
 * ChatPanel.saveToMemoryDesk.test.ts — #901 (part of #799), spec §42.10.
 *
 * Save to Memory by message. In a Home session the fact files under the
 * project stamped on THAT message, never the project on the Desk now.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ChatPanel from './ChatPanel.svelte';
import { canvasState } from '$lib/stores/canvas';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
  convertFileSrc: (p: string) => `asset://localhost/${p}`,
}));
vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));

beforeAll(() => {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  const win = globalThis.window as any;
  if (!win.addEventListener) win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
  if (!win.removeEventListener) win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
  if (!win.document) win.document = globalThis.document;
});

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(null);
  // The Desk is on project B for every case.
  canvasState.set({ view: 'kanban', data: {}, context: { projectId: 'proj-b' } } as any);
});

function msg(extra: Record<string, any> = {}) {
  return {
    id: 'm-1', thread_id: 't-1', role: 'assistant', content: 'Launch is on Friday',
    created_at: new Date().toISOString(), ...extra,
  };
}

async function saveFrom(projectId: string, message: any) {
  render(ChatPanel, { messages: [message], onSendMessage: vi.fn(), showHeader: false, projectId } as any);
  await fireEvent.click(await screen.findByTitle('Save to Memory'));
  const confirm = await screen.findByRole('button', { name: /^save$/i });
  await fireEvent.click(confirm);
  await waitFor(() => expect(invokeMock.mock.calls.some((c) => c[0] === 'save_to_memory')).toBe(true));
  return invokeMock.mock.calls.find((c) => c[0] === 'save_to_memory')![1];
}

describe('#901 Save to Memory by message', () => {
  it('(8) Home session: files under the message stamp A, not the Desk project B', async () => {
    const args = await saveFrom('__global__', msg({ desk_project_id: 'proj-a' }));
    expect(args.projectId).toBe('proj-a');
  });

  it('(9, PIN) Home session, no stamp: agent memory (null), not the Desk project B', async () => {
    const args = await saveFrom('__global__', msg());
    expect(args.projectId).toBeNull();
  });

  it.each(['workspace', ''])("(10) Home session, stamp %j: agent memory (null)", async (stamp) => {
    const args = await saveFrom('__global__', msg({ desk_project_id: stamp }));
    expect(args.projectId).toBeNull();
  });

  it('(11, PIN) project session keeps the session project even when the message carries another stamp', async () => {
    const args = await saveFrom('proj-s', msg({ desk_project_id: 'proj-a' }));
    expect(args.projectId).toBe('proj-s');
  });

  it('(12, PIN) ChatPanel.svelte never imports canvasState', () => {
    const src = readFileSync(resolve(__dirname, 'ChatPanel.svelte'), 'utf8');
    expect(src).not.toMatch(/canvasState/);
  });
});
