/**
 * deskProject.test.ts: #1139 PR 1. `deskProjectId` is the one answer to "which
 * project is on the Desk", used by Cmd+N and by DeskNote.
 */
import { describe, it, expect } from 'vitest';
import { deskProjectId, namedProjectId } from './deskProject';
import type { CanvasState } from './canvas';

const state = (view: string, projectId?: string): CanvasState =>
  ({ view, data: {}, context: { projectId } }) as any;
const note = (projectId: string | undefined) => ({ meta: { id: 'n', project_id: projectId }, content: '' }) as any;

describe('deskProjectId', () => {
  it('a note on the Desk names the note\'s own project, not the context\'s', () => {
    expect(deskProjectId(state('note_editor', 'ctx-a'), note('note-b'))).toBe('note-b');
  });
  it('a note with no project names none, even if the context has one', () => {
    expect(deskProjectId(state('note_editor', 'ctx-a'), note(undefined))).toBeUndefined();
  });
  it('with no note open on note_editor, the context\'s project', () => {
    expect(deskProjectId(state('note_editor', 'ctx-a'), null)).toBe('ctx-a');
  });
  it('the board names the context\'s project', () => {
    expect(deskProjectId(state('kanban', 'ctx-a'), null)).toBe('ctx-a');
  });
  it('the board ignores a stale open note', () => {
    expect(deskProjectId(state('kanban', 'ctx-a'), note('note-b'))).toBe('ctx-a');
  });
  it.each(['project_list', 'all_tasks', 'trash', 'home', 'settings', 'search_results'])(
    '%s names no project',
    (view) => {
      expect(deskProjectId(state(view, 'ctx-a'), note('note-b'))).toBeUndefined();
    },
  );
});

describe('#1244 namedProjectId: the one project the band and the left menu name', () => {
  it('settings names the context\'s project, not a stale open note\'s', () => {
    expect(namedProjectId(state('project_config', 'ctx-a'), note('note-b'))).toBe('ctx-a');
  });
  it('the settings page of a project not made yet names none', () => {
    expect(namedProjectId(state('project_config'), null)).toBeUndefined();
  });
  it('a note names its own project, and the board the context\'s', () => {
    expect(namedProjectId(state('note_editor', 'ctx-a'), note('note-b'))).toBe('note-b');
    expect(namedProjectId(state('kanban', 'ctx-a'), note('note-b'))).toBe('ctx-a');
  });
  it.each(['project_list', 'all_tasks', 'trash', 'home', 'jobs', 'settings', 'search_results', 'due_today'])(
    '%s names no project',
    (view) => {
      expect(namedProjectId(state(view, 'ctx-a'), note('note-b'))).toBeUndefined();
    },
  );
});
