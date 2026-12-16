/**
 * deskStamp.test.ts — #901 (part of #799), spec §42.10.
 *
 * `deskProjectForStamp` is an allow-list: only views that carry a project
 * stamp one. `resolveSaveMemoryProject` is the Save to Memory rule.
 */
import { describe, it, expect } from 'vitest';
import { deskProjectForStamp, resolveSaveMemoryProject } from './deskStamp';

const state = (view: string, projectId?: string) => ({ view, data: {}, context: { projectId } }) as any;

describe('deskProjectForStamp', () => {
  it.each(['kanban', 'note_editor', 'notes_browser', 'project_config'])('%s carries its project', (view) => {
    expect(deskProjectForStamp(state(view, 'P'))).toBe('P');
  });

  it.each(['all_tasks', 'trash', 'project_list', 'home', 'calendar', 'today', 'search_results', 'settings', 'due_today', 'welcome', 'tag', 'tags-manage', 'task_detail', 'some_future_view'])(
    '%s stamps no project even when context.projectId is set',
    (view) => {
      expect(deskProjectForStamp(state(view, 'P'))).toBeNull();
    },
  );

  it('a project view with no project, an empty one, or the workspace sentinel stamps nothing', () => {
    expect(deskProjectForStamp(state('kanban'))).toBeNull();
    expect(deskProjectForStamp(state('kanban', ''))).toBeNull();
    expect(deskProjectForStamp(state('kanban', 'workspace'))).toBeNull();
  });

  it('missing state or context stamps nothing', () => {
    expect(deskProjectForStamp(null as any)).toBeNull();
    expect(deskProjectForStamp({ view: 'kanban' } as any)).toBeNull();
  });
});

describe('resolveSaveMemoryProject', () => {
  it('a project session keeps the session project, whatever the message carries', () => {
    expect(resolveSaveMemoryProject('S', { desk_project_id: 'A' })).toBe('S');
    expect(resolveSaveMemoryProject('S', {})).toBe('S');
  });

  it('a Home session uses the message stamp', () => {
    expect(resolveSaveMemoryProject('__global__', { desk_project_id: 'A' })).toBe('A');
  });

  it('a Home session with no stamp files to the agent (null)', () => {
    expect(resolveSaveMemoryProject('__global__', {})).toBeNull();
    expect(resolveSaveMemoryProject('__global__', { desk_project_id: null })).toBeNull();
  });

  it("a Home session treats '' and 'workspace' stamps as none", () => {
    expect(resolveSaveMemoryProject('__global__', { desk_project_id: '' })).toBeNull();
    expect(resolveSaveMemoryProject('__global__', { desk_project_id: 'workspace' })).toBeNull();
  });
});
