/**
 * AgentCreateOverlay.openSession.test.ts: #904 (part of #799).
 *
 * PIN (passes on main by design). "Just Start Chatting" after creating an
 * agent from Settings: a session is created for the new agent, it is the
 * open thread, and the view is Home (#475). #904 moves this path off
 * `navigateTo({ sessionId })` and onto `openSessionInChat`; this pins that
 * the user sees the same result. Before #904 it had no unit test, only
 * `create-an-agent.journey.ts`.
 *
 * The real `navigateTo`, the real stores, and the real `$lib/api` over a
 * mocked `invoke`, so the backend commands sent are visible.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { get } from 'svelte/store';
import AgentCreateOverlay from './AgentCreateOverlay.svelte';
import { canvasState } from '$lib/stores/canvas';
import { activeChatThreadId, activeSessionOrigin, activeSessionProjectId } from '$lib/stores/app';
import { sessionStore } from '$lib/stores/sessionStore';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: any[]) => invokeMock(...args),
  convertFileSrc: (p: string) => p,
}));
vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

if (typeof (globalThis.window as any).addEventListener !== 'function') {
  (globalThis.window as any).addEventListener = () => {};
}
if (typeof (globalThis.window as any).removeEventListener !== 'function') {
  (globalThis.window as any).removeEventListener = () => {};
}
if (!(globalThis.window as any).document) {
  (globalThis.window as any).document = globalThis.document;
}

const AGENT = {
  id: 'agent-new-904', name: 'Research', slug: 'research', role: 'sub', model: null,
  is_default: false, is_active: true, workspace_path: 'WP904', config_json: '{}',
  runtime_ref: null, runtime_type: 'anthropic', source: 'ai_created',
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
};
const NEW_SESSION = {
  id: 'sess-new-904', project_id: 'workspace', title: '', origin: 'user', agent_id: AGENT.id,
  created_at: '', last_active_at: '', hidden_at: null, is_active: true,
};

function route(cmd: string): any {
  switch (cmd) {
    case 'ai_list_runtime_connections':
      return [{ runtime_type: 'anthropic', connected: true, masked_credential: 'sk-ant-...abcd', endpoint: null, error: null, agents: [] }];
    case 'fetch_available_models':
      return [{ id: 'claude-opus-4-5', name: 'Claude Opus 4.5', provider: 'anthropic' }];
    case 'check_name_collision':
      return false;
    case 'create_local_agent':
      return { ...AGENT };
    case 'create_session':
      return { ...NEW_SESSION };
    case 'switch_session':
      return { ...NEW_SESSION };
    case 'list_sessions':
    case 'get_agents':
    case 'load_chat_messages':
      return [];
    default:
      return null;
  }
}

async function pickSearchableModel(container: HTMLElement, label: string) {
  const input = container.querySelector('.model-input') as HTMLInputElement;
  await fireEvent.focus(input);
  await tick();
  const items = Array.from(container.querySelectorAll('.dropdown-item'));
  const item = items.find((el) => el.textContent?.includes(label)) as HTMLElement;
  await fireEvent.mouseDown(item);
  await tick();
}

async function createAgentUpToSeedingChooser(container: HTMLElement) {
  await waitFor(() => expect(container.querySelector('[data-runtime="anthropic"]')).not.toBeNull());
  await fireEvent.click(container.querySelector('[data-runtime="anthropic"]') as HTMLElement);
  await tick();
  await waitFor(() => expect(container.querySelector('.model-input')).not.toBeNull());
  await pickSearchableModel(container, 'Claude Opus 4.5');
  const nameInput = container.querySelector('.agent-name-input') as HTMLInputElement;
  await fireEvent.input(nameInput, { target: { value: 'Research' } });
  await tick();
  const createBtn = Array.from(container.querySelectorAll('.ag-btn--primary')).find((b) =>
    b.textContent?.includes('Create Research'),
  ) as HTMLButtonElement;
  await fireEvent.click(createBtn);
  await waitFor(() => expect(container.querySelector('[data-testid="agent-create-seed-skip"]')).not.toBeNull());
}

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockImplementation(async (cmd: string) => route(cmd));
  canvasState.set({ view: 'settings', data: {}, context: {} as any });
  activeChatThreadId.set('sess-before');
  activeSessionOrigin.set('user');
  activeSessionProjectId.set('workspace');
  sessionStore.reset();
  localStorage.clear();
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('AgentCreateOverlay: Just Start Chatting from Settings (#475, #904 PIN)', () => {
  it('PIN: creates a session for the new agent, opens it in the chat, and shows Home', async () => {
    const onClose = vi.fn();
    const { container } = render(AgentCreateOverlay, { props: { onClose } });
    await createAgentUpToSeedingChooser(container);

    await fireEvent.click(container.querySelector('[data-testid="agent-create-seed-skip"]') as HTMLElement);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));

    expect(invokeMock).toHaveBeenCalledWith('create_session', { projectId: 'workspace', agentId: AGENT.id });
    expect(get(activeChatThreadId)).toBe(NEW_SESSION.id);
    expect(get(activeSessionProjectId)).toBe('workspace');
    expect(get(canvasState).view).toBe('home');
    const viewing = invokeMock.mock.calls.filter((c) => c[0] === 'set_viewing_session').map((c) => c[1]?.sessionId);
    expect(viewing).toEqual([NEW_SESSION.id]);
  });
});
