/**
 * CanvasRenderer.agentOpenNote-unmounted-note-race.test.ts — #3044
 * delta-2 (Reed), item 4: "the agent opening a note"; reworked by #909.
 *
 * `ChatSidebar.svelte`'s `handleNavigateFromStream` `open_note` case is
 * the backend agent's `navigate({note_id, project_id})` tool landing in
 * the UI. Since #909 it calls `navigateTo({view: 'note_editor', ...})` and
 * nothing more: the note view loads the note by id when it mounts.
 *
 * This file runs that exact call against a real `CanvasRenderer`, starting
 * on a screen where no note view has ever been mounted, to check the
 * mount-then-note-appears race the other open paths (Cmd+N, wiki-link-
 * from-AllTasks, wiki-link-from-Kanban) have. The old version of this file
 * copied a 500 ms timer by hand; that path is gone.
 */

import './_window-event-shim';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import CanvasRenderer from './CanvasRenderer.svelte';
import * as api from '$lib/api';
import { navigateTo } from '$lib/services/navigation';
import { canvasState } from '$lib/stores/canvas';
import { activeProject, projects, activeNote } from '$lib/stores/app';
import { mockData } from '../../../vitest-setup';
import type { Project } from '$lib/types';

const win = globalThis.window as any;
if (typeof (globalThis as any).ResizeObserver !== 'function') {
  (globalThis as any).ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!win.DOMParser && typeof DOMParser !== 'undefined') {
  win.DOMParser = DOMParser;
}
if (typeof win.setTimeout !== 'function') {
  win.setTimeout = globalThis.setTimeout.bind(globalThis);
}
if (typeof win.clearTimeout !== 'function') {
  win.clearTimeout = globalThis.clearTimeout.bind(globalThis);
}
if (!win.document && typeof document !== 'undefined') {
  win.document = document;
}
if (typeof (globalThis as any).Range !== 'undefined' && !(globalThis as any).Range.prototype.getClientRects) {
  (globalThis as any).Range.prototype.getClientRects = function () { return []; };
  (globalThis as any).Range.prototype.getBoundingClientRect = function () {
    return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON() { return this; } };
  };
}
if (typeof Element !== 'undefined' && !Element.prototype.getClientRects) {
  Element.prototype.getClientRects = function () { return [] as any; };
}

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn(() => Promise.resolve(() => {})),
}));

async function flushAsync() {
  await Promise.resolve();
  await tick();
  await tick();
}

const PROJECT_ID = 'project-agent-open-note';
const NOTE_ID = 'agent-open-note-target';

function makeProject(): Project {
  return {
    id: PROJECT_ID,
    name: 'Agent Project',
    parent_id: null,
    created_at: '',
    updated_at: '',
  } as any;
}

/**
 * The agent's open-note path since #909: `ChatSidebar.svelte`'s `open_note`
 * case calls `navigateTo` with the `note_editor` view and the note id, and
 * nothing else (no timer, no `get_note`, no `activeNote.set`, no
 * `pane-select-note` event). This is the real call, not a copy of it.
 */
async function agentOpenNote() {
  await navigateTo({
    view: 'note_editor',
    projectId: PROJECT_ID,
    noteId: NOTE_ID,
    folderId: undefined,
  });
}

beforeEach(() => {
  mockData.tasks = [
    {
      id: NOTE_ID,
      title: 'Agent-Opened Note',
      content: 'Note body set up by the agent tool call',
      status: 'cabinet',
      priority: 'medium',
      project_id: PROJECT_ID,
      folder_id: null,
      tags: [],
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
  ];
  mockData.noteContents[NOTE_ID] = 'Note body set up by the agent tool call';
  mockData.projects = [makeProject()];

  // Start on All Tasks — the old folder view has never been mounted this session.
  canvasState.set({ view: 'all_tasks', data: {}, context: {} } as any);
  activeProject.set(null);
  projects.set([makeProject()]);
  activeNote.set(null);

  vi.spyOn(api, 'listProjects').mockResolvedValue([makeProject()]);
  vi.spyOn(api, 'listTasks').mockResolvedValue([]);
  vi.spyOn(api, 'listFolders').mockResolvedValue([]);
  vi.spyOn(api, 'listNotesByProject').mockResolvedValue([]);
  vi.spyOn(api, 'getSheetCardSummaries').mockResolvedValue([]);
  vi.spyOn(api, 'getActiveSession').mockResolvedValue({ id: 'sess-agent-open-note' } as any);
  vi.spyOn(api, 'getChatMessages').mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
  activeProject.set(null);
  projects.set([]);
  activeNote.set(null);
});

describe('#3044 delta-2 / #909 — the agent opening a note (note view genuinely unmounted)', () => {
  it('navigateTo note_editor mounts the note view and the note is open and correct, with no timer', async () => {
    render(CanvasRenderer, { props: {} });
    await flushAsync();

    expect(screen.queryByTestId('note-title-input')).toBeNull();

    await agentOpenNote();
    await flushAsync();

    expect(get(activeNote)?.meta?.id).toBe(NOTE_ID);

    const titleInput = await screen.findByTestId('note-title-input') as HTMLInputElement;
    expect(titleInput.value).toBe('Agent-Opened Note');
  }, 10000);
});
