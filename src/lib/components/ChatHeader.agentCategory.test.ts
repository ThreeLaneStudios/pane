/**
 * #1226: the agent put the open project in a category. The backend sends two events, one per kind, and
 * the chat header's dot follows both. The left menu keeps `$projects` current, so it is mounted too, as
 * the app mounts it. Controls: both listeners were here before the tool was.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/svelte/svelte5';
import type { Project, Session } from '$lib/types';

vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));

import * as api from '$lib/api';
import { simulateTauriEvent } from '../../../vitest-setup';
import { EVENT_DATA_CHANGED, ENTITY_CATEGORY, ENTITY_PROJECT, REASON_CREATED, REASON_EDITED } from '$lib/refreshEvent';
import { projects } from '$lib/stores/app';
import { openSessionRecord } from '$lib/stores/openSessionRecord';
import ChatPanel from './ChatPanel.svelte';
import Sidebar from './Sidebar.svelte';

beforeAll(() => {
  globalThis.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} } as any;
  const win = globalThis.window as any;
  win.addEventListener ??= globalThis.addEventListener.bind(globalThis);
  win.removeEventListener ??= globalThis.removeEventListener.bind(globalThis);
  win.dispatchEvent ??= globalThis.dispatchEvent.bind(globalThis);
  win.document ??= globalThis.document;
});

const project = (category: string | null) =>
  ({ id: 'p1', name: 'Site', category, sort_order: 0, created_at: '', updated_at: '', is_system: false, is_favorite: true }) as unknown as Project;
const tell = (entity_type: string, entity_id: string, reason: string) =>
  simulateTauriEvent(EVENT_DATA_CHANGED, { entity_type, entity_id, reason, origin_tag: 't' });
const dot = () => screen.getByTestId('chat-band-dot');

let categories: { category: string; color: string }[];
beforeEach(() => {
  categories = [];
  vi.spyOn(api, 'listTags').mockResolvedValue([]);
  vi.spyOn(api, 'getAgents').mockResolvedValue([]);
  vi.spyOn(api, 'listAllSessions').mockResolvedValue([]);
  vi.spyOn(api, 'syncProjectsWithNotebooks').mockResolvedValue([project(null)]);
  vi.spyOn(api, 'listCategories').mockImplementation(async () => [...categories]);
  openSessionRecord.set({
    id: 's1', project_id: 'p1', title: 'Plan', origin: 'user', agent_id: null, crew_agent_ids: null,
    created_at: '', last_active_at: '', hidden_at: null, is_active: true,
  } as unknown as Session);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); projects.set([]); openSessionRecord.set(null); });

describe('#1226 the chat header\'s dot follows a category set by the agent', () => {
  it('a new category on the open project: the category event brings the colour, the project event the category', async () => {
    render(Sidebar, { props: {} });
    render(ChatPanel, { messages: [], onSendMessage: vi.fn(), showSessionSwitcher: true, projectId: 'p1' } as any);
    await waitFor(() => expect(dot().className).toContain('chat-band__dot--none'));

    categories = [{ category: 'Hobby', color: '#A855F7' }];
    vi.spyOn(api, 'getProjectOrFolder').mockResolvedValue(project('Hobby'));
    tell(ENTITY_CATEGORY, 'Hobby', REASON_CREATED);
    tell(ENTITY_PROJECT, 'p1', REASON_EDITED);
    await waitFor(() => expect(dot().style.backgroundColor).toBe('rgb(168, 85, 247)'));
  });

  it('a recolour from Home sends the category event alone, and the dot follows', async () => {
    categories = [{ category: 'Hobby', color: '#A855F7' }];
    vi.mocked(api.syncProjectsWithNotebooks).mockResolvedValue([project('Hobby')]);
    render(Sidebar, { props: {} });
    render(ChatPanel, { messages: [], onSendMessage: vi.fn(), showSessionSwitcher: true, projectId: 'p1' } as any);
    await waitFor(() => expect(dot().style.backgroundColor).toBe('rgb(168, 85, 247)'));
    categories = [{ category: 'Hobby', color: '#34D399' }];
    tell(ENTITY_CATEGORY, 'Hobby', REASON_EDITED);
    await waitFor(() => expect(dot().style.backgroundColor).toBe('rgb(52, 211, 153)'));
  });
});
