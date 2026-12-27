/**
 * AgentCreateOverlay.test.ts — Component tests for AgentCreateOverlay.svelte
 *
 * #1288 PR 2 (agents.md §24.10.1): New agent is one screen with Name, Provider,
 * and Model, then Create. "Every agent permanently belongs to one provider", and
 * this screen is the one place that choice gets made. It only ever offers
 * CONNECTED runtimes (openclaw excluded).
 *
 * Test groups:
 *  A — Provider dropdown: connected runtimes only, excludes openclaw + disconnected
 *  B — Starting values taken from the default agent
 *  C — Changing the provider, and the model list (one fetch, error, retry)
 *  D — Create button rules, and what create_local_agent is called with
 *  E — Slug preview matches the saved slug
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import AgentCreateOverlay from './AgentCreateOverlay.svelte';
import type { RuntimeConnectionInfo } from '$lib/api';
import type { Agent } from '$lib/types';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: invokeMock,
}));

vi.mock('$lib/api', async (importOriginal) => {
  const original = await importOriginal() as any;
  return {
    ...original,
    listRuntimeConnections: vi.fn(),
    createLocalAgent: vi.fn(),
    checkNameCollision: vi.fn().mockResolvedValue(false),
  };
});

import { listRuntimeConnections, createLocalAgent, checkNameCollision } from '$lib/api';

// vitest-setup.ts replaces globalThis.window with a plain mock object lacking
// addEventListener/removeEventListener. AgentCreateOverlay uses <svelte:window
// onkeydown={...}> for Escape-to-close, so patch those in (same pattern
// DefaultAgentPickerModal.test.ts uses for the same reason).
if (typeof (globalThis.window as any).addEventListener !== 'function') {
  (globalThis.window as any).addEventListener = () => {};
}
if (typeof (globalThis.window as any).removeEventListener !== 'function') {
  (globalThis.window as any).removeEventListener = () => {};
}
if (typeof (globalThis.window as any).dispatchEvent !== 'function') {
  (globalThis.window as any).dispatchEvent = () => true;
}

if (!(globalThis.window as any).document) {
  (globalThis.window as any).document = globalThis.document;
}

function makeConn(overrides: Partial<RuntimeConnectionInfo> = {}): RuntimeConnectionInfo {
  return {
    runtime_type: 'anthropic',
    connected: true,
    masked_credential: null,
    endpoint: null,
    error: null,
    agents: [],
    ...overrides,
  };
}

const byTestId = (container: HTMLElement, id: string) =>
  container.querySelector(`[data-testid="${id}"]`) as HTMLInputElement;
const providerInput = (c: HTMLElement) => byTestId(c, 'agent-create-provider-input');
const modelInput = (c: HTMLElement) => byTestId(c, 'agent-create-model-search-input');
const nameInput = (c: HTMLElement) => byTestId(c, 'agent-create-name-input');
const createButton = (c: HTMLElement) => byTestId(c, 'agent-create-cta') as unknown as HTMLButtonElement;

/** Open the Provider dropdown and return the runtime types it offers. */
async function providerOptions(container: HTMLElement): Promise<string[]> {
  await fireEvent.focus(providerInput(container));
  await tick();
  return Array.from(container.querySelectorAll('[data-testid^="provider-option-"]')).map(
    (el) => el.getAttribute('data-testid')!.replace('provider-option-', '')
  );
}

async function pickProvider(container: HTMLElement, runtimeType: string) {
  await fireEvent.focus(providerInput(container));
  await tick();
  await fireEvent.mouseDown(byTestId(container, `provider-option-${runtimeType}`));
  await tick();
}

/** Open the Model dropdown and return the visible row texts. */
async function modelRows(container: HTMLElement): Promise<HTMLElement[]> {
  await fireEvent.focus(modelInput(container));
  await tick();
  const picker = byTestId(container, 'agent-create-model-picker') as unknown as HTMLElement;
  return Array.from(picker.querySelectorAll('.dropdown-item'));
}

async function pickSearchableModel(container: HTMLElement, label: string) {
  const item = (await modelRows(container)).find((el) => el.textContent?.includes(label))!;
  await fireEvent.mouseDown(item);
  await tick();
}

async function typeName(container: HTMLElement, name: string) {
  await fireEvent.input(nameInput(container), { target: { value: name } });
  await tick();
}

const MODELS = [
  { id: 'claude-opus-4-5', name: 'Claude Opus 4.5', provider: 'anthropic' },
  { id: 'claude-sonnet-4-5', name: 'Claude Sonnet 4.5', provider: 'anthropic' },
  { id: 'gpt-4o', name: 'GPT-4o', provider: 'openrouter' },
  { id: 'llama3', name: 'llama3', provider: 'ollama' },
];

function mockModels(models: typeof MODELS = MODELS) {
  invokeMock.mockImplementation(async (cmd: string) => (cmd === 'fetch_available_models' ? models : null));
}

const fetchCount = () => invokeMock.mock.calls.filter((c) => c[0] === 'fetch_available_models').length;

const defaultAgent = (model: string | null) => [{ id: 'a-default', name: 'Default', model, is_default: true }];

/** Render with the given connections and wait for the form (and its model list). */
async function renderOverlay(connections: RuntimeConnectionInfo[], onClose = vi.fn()) {
  (listRuntimeConnections as any).mockResolvedValue(connections);
  const view = render(AgentCreateOverlay, { props: { onClose } });
  await waitFor(() => expect(view.container.textContent).not.toContain('Loading'));
  return view;
}

function makeAgent(overrides: Partial<Agent> = {}): Agent {
  return {
    id: 'agent-1',
    name: 'Research',
    slug: 'research',
    role: 'sub',
    model: null,
    is_default: true,
    is_active: true,
    workspace_path: 'ABC123',
    config_json: '{}',
    runtime_ref: null,
    runtime_type: 'anthropic',
    source: 'ai_created',
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue([]);
  (listRuntimeConnections as any).mockReset();
  (createLocalAgent as any).mockReset();
  (checkNameCollision as any).mockReset().mockResolvedValue(false);
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

// ---------------------------------------------------------------------------
// A — Provider dropdown: connected only
// ---------------------------------------------------------------------------

describe('A — the provider dropdown offers connected runtimes only', () => {
  it('lists connected non-openclaw runtimes, excludes disconnected ones', async () => {
    mockModels();
    const { container } = await renderOverlay([
      makeConn({ runtime_type: 'anthropic', connected: true }),
      makeConn({ runtime_type: 'openrouter', connected: false }),
      makeConn({ runtime_type: 'ollama', connected: true, endpoint: 'http://localhost:11434' }),
    ]);

    expect(await providerOptions(container)).toEqual(['anthropic', 'ollama']);
    expect(container.textContent).toContain('Anthropic');
    expect(container.textContent).toContain('Ollama');
    expect(container.textContent).not.toContain('OpenRouter');
  });

  it('excludes openclaw even when connected — it has no local-agent creation UI of its own', async () => {
    mockModels();
    const { container } = await renderOverlay([
      makeConn({ runtime_type: 'openclaw', connected: true, endpoint: 'ws://localhost:9000' }),
      makeConn({ runtime_type: 'anthropic', connected: true }),
    ]);

    expect(await providerOptions(container)).toEqual(['anthropic']);
  });

  it('shows the fields in order: template, Name, Provider, Model, with no step dots', async () => {
    mockModels();
    const { container } = await renderOverlay([makeConn()]);

    expect(container.querySelector('h1')?.textContent).toBe('New agent');
    expect(Array.from(container.querySelectorAll('.agent-field-label')).map((l) => l.textContent)).toEqual([
      'Start from a template', 'Name', 'Provider', 'Model',
    ]);
    expect(container.textContent).toContain("This can't be changed later.");
    expect(container.querySelector('.agent-create-step-dot')).toBeNull();
    expect(screen.getByText('Never mind')).toBeTruthy();
  });

  it('never shows a masked credential or an endpoint', async () => {
    mockModels();
    const { container } = await renderOverlay([
      makeConn({ masked_credential: 'MASKED-SENTINEL' }),
      makeConn({ runtime_type: 'ollama', endpoint: 'http://endpoint.invalid:1' }),
    ]);
    await providerOptions(container);

    expect(container.innerHTML).not.toContain('MASKED-SENTINEL');
    expect(container.innerHTML).not.toContain('endpoint.invalid');
  });

  it('shows an error message when no providers are connected', async () => {
    const { container } = await renderOverlay([
      makeConn({ runtime_type: 'anthropic', connected: false }),
      makeConn({ runtime_type: 'openrouter', connected: false }),
    ]);

    expect(container.textContent).toContain('No connected providers found');
    expect(createButton(container)).toBeNull();
  });

  it('with only OpenClaw connected, says to connect a provider and offers no Create', async () => {
    const { container } = await renderOverlay([
      makeConn({ runtime_type: 'openclaw', agents: defaultAgent(null) }),
      makeConn({ runtime_type: 'anthropic', connected: false }),
    ]);

    expect(container.textContent).toContain('Connect a provider in Settings, AI');
    expect(createButton(container)).toBeNull();
    expect(nameInput(container)).toBeNull();
    expect(screen.getByText('Never mind')).toBeTruthy();
  });

  it('surfaces an error and does not crash when listRuntimeConnections rejects', async () => {
    (listRuntimeConnections as any).mockRejectedValue(new Error('gateway unreachable'));

    const { container } = render(AgentCreateOverlay, { props: { onClose: vi.fn() } });

    await waitFor(() => expect(container.textContent).toContain('gateway unreachable'));
    expect(createButton(container)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// B — Starting values (the default agent's provider and model)
// ---------------------------------------------------------------------------

describe('B — Provider and Model start on what the default agent uses', () => {
  const both = (anthropic: Partial<RuntimeConnectionInfo> = {}, openrouter: Partial<RuntimeConnectionInfo> = {}) => [
    makeConn({ runtime_type: 'anthropic', ...anthropic }),
    makeConn({ runtime_type: 'openrouter', ...openrouter }),
  ];

  it.each([
    ['default agent on a connected provider', both({}, { agents: defaultAgent('gpt-4o') }), 'OpenRouter', 'GPT-4o'],
    ['default agent whose model is not in the list', both({ agents: defaultAgent('retired-model') }), 'Anthropic', ''],
    ['default agent with no model', both({ agents: defaultAgent(null) }), 'Anthropic', ''],
    ['no default, one connected provider', [makeConn()], 'Anthropic', ''],
    ['no default, two connected providers', both(), '', ''],
    [
      'OpenClaw default, one connected provider',
      [makeConn({ runtime_type: 'openclaw', agents: defaultAgent('claude-opus-4-5') }), makeConn()],
      'Anthropic',
      '',
    ],
    [
      'OpenClaw default, two connected providers',
      [makeConn({ runtime_type: 'openclaw', agents: defaultAgent('claude-opus-4-5') }), ...both()],
      '',
      '',
    ],
    [
      'default on a disconnected provider, one connected',
      both({}, { connected: false, agents: defaultAgent('gpt-4o') }),
      'Anthropic',
      '',
    ],
    [
      'default on a disconnected provider, two connected',
      [...both(), makeConn({ runtime_type: 'ollama', connected: false, agents: defaultAgent('llama3') })],
      '',
      '',
    ],
  ])('%s', async (_label, connections, provider, model) => {
    mockModels();
    const { container } = await renderOverlay(connections as RuntimeConnectionInfo[]);

    expect(providerInput(container).value).toBe(provider);
    expect(modelInput(container).value).toBe(model);
  });
});

// ---------------------------------------------------------------------------
// C — Changing the provider, and the model list
// ---------------------------------------------------------------------------

describe('C — the model follows the provider', () => {
  const connections = [
    makeConn({ runtime_type: 'anthropic', agents: defaultAgent('claude-opus-4-5') }),
    makeConn({ runtime_type: 'openrouter' }),
  ];

  it('lists only the chosen provider\'s models, from one fetch', async () => {
    mockModels();
    const { container } = await renderOverlay(connections);

    const anthropicRows = (await modelRows(container)).map((el) => el.textContent);
    expect(anthropicRows.some((t) => t?.includes('Claude Opus 4.5'))).toBe(true);
    expect(anthropicRows.some((t) => t?.includes('Claude Sonnet 4.5'))).toBe(true);
    expect(anthropicRows.some((t) => t?.includes('GPT-4o'))).toBe(false);

    await pickProvider(container, 'openrouter');
    const routerRows = (await modelRows(container)).map((el) => el.textContent);
    expect(routerRows.some((t) => t?.includes('GPT-4o'))).toBe(true);
    expect(routerRows.some((t) => t?.includes('Claude'))).toBe(false);
    expect(fetchCount()).toBe(1);
  });

  it('clears the model on a new provider, and restores the default agent\'s model on the way back', async () => {
    mockModels();
    const { container } = await renderOverlay(connections);
    await pickSearchableModel(container, 'Claude Sonnet 4.5');

    await pickProvider(container, 'openrouter');
    expect(modelInput(container).value).toBe('');

    await pickProvider(container, 'anthropic');
    expect(modelInput(container).value).toBe('Claude Opus 4.5');
  });

  it('keeps the chosen model when the same provider is picked again', async () => {
    mockModels();
    const { container } = await renderOverlay(connections);
    await pickSearchableModel(container, 'Claude Sonnet 4.5');

    await pickProvider(container, 'anthropic');

    expect(modelInput(container).value).toBe('Claude Sonnet 4.5');
  });

  it('shows a fetch failure without any endpoint, and Try again reloads the list', async () => {
    let calls = 0;
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd !== 'fetch_available_models') return null;
      calls += 1;
      if (calls === 1) throw 'ollama: request failed for url (http://endpoint.invalid:1/api/tags)';
      return MODELS;
    });
    const { container } = await renderOverlay(connections);
    await typeName(container, 'Helper');

    expect(container.textContent).toContain('request failed');
    expect(container.innerHTML).not.toContain('endpoint.invalid');
    expect(createButton(container).disabled).toBe(true);

    await fireEvent.click(screen.getByText('Try again'));

    await waitFor(() => expect(modelInput(container)?.value).toBe('Claude Opus 4.5'));
    expect(container.textContent).not.toContain('request failed');
    expect(createButton(container).disabled).toBe(false);
  });

  // Audit of #1299, nit 3: an endpoint with no scheme is an endpoint too.
  it('hides a bare host:port in an error, and leaves a model tag alone', async () => {
    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd !== 'fetch_available_models') return null;
      throw 'connect to endpoint.invalid:11434, 10.0.0.5:8080, myhost:9000, and [::1]:4000 failed for gemma:27b';
    });
    const { container } = await renderOverlay(connections);

    for (const address of ['endpoint.invalid', '10.0.0.5', 'myhost', '::1', '11434', '8080']) {
      expect(container.innerHTML).not.toContain(address);
    }
    expect(container.textContent).toContain('failed for gemma:27b');
  });

  it('says so, and offers a retry, when the provider has no models', async () => {
    mockModels(MODELS.filter((m) => m.provider !== 'anthropic'));
    const { container } = await renderOverlay(connections);

    expect(container.textContent).toContain('No models available for Anthropic.');
    await fireEvent.click(screen.getByText('Try again'));
    await waitFor(() => expect(fetchCount()).toBe(2));
  });
});

// ---------------------------------------------------------------------------
// D — Create
// ---------------------------------------------------------------------------

describe('D — Create needs a free name, a provider, and a model', () => {
  const twoProviders = [makeConn(), makeConn({ runtime_type: 'openrouter' })];
  const ready = [makeConn({ agents: defaultAgent('claude-opus-4-5') })];

  it('is disabled with no name', async () => {
    mockModels();
    const { container } = await renderOverlay(ready);

    expect(createButton(container).disabled).toBe(true);
    await typeName(container, '   ');
    expect(createButton(container).disabled).toBe(true);
    await typeName(container, 'Helper');
    expect(createButton(container).disabled).toBe(false);
    expect(createButton(container).textContent?.trim()).toBe('Create Helper');
  });

  it('is disabled with no provider, then with no model', async () => {
    mockModels();
    const { container } = await renderOverlay(twoProviders);
    await typeName(container, 'Helper');
    expect(createButton(container).disabled).toBe(true);

    await pickProvider(container, 'openrouter');
    expect(createButton(container).disabled).toBe(true);
    await fireEvent.keyDown(nameInput(container), { key: 'Enter' });
    expect(createLocalAgent).not.toHaveBeenCalled();

    await pickSearchableModel(container, 'GPT-4o');
    expect(createButton(container).disabled).toBe(false);
  });

  it('is disabled when the name is taken', async () => {
    mockModels();
    (checkNameCollision as any).mockResolvedValue(true);
    const { container } = await renderOverlay(ready);

    await typeName(container, 'Taken');

    await waitFor(() => expect(createButton(container).textContent?.trim()).toBe('Enter a different name'));
    expect(createButton(container).disabled).toBe(true);
    expect(container.textContent).toContain('already exists');
  });

  // The name check starts 300ms after the last keystroke. A click that lands
  // while it is in flight must not be swallowed.
  it('stays enabled, and a click creates, while the name check is in flight', async () => {
    mockModels();
    (checkNameCollision as any).mockReturnValue(new Promise(() => {}));
    (createLocalAgent as any).mockResolvedValue(makeAgent());
    const { container } = await renderOverlay(ready);
    await typeName(container, 'Helper');
    await waitFor(() => expect(checkNameCollision).toHaveBeenCalled());
    await tick();

    expect(createButton(container).disabled).toBe(false);
    await fireEvent.click(createButton(container));

    await waitFor(() => expect(container.textContent).toContain('is created and ready'));
  });

  it('shows the taken-name message when create itself reports the collision', async () => {
    mockModels();
    (createLocalAgent as any).mockRejectedValue(
      "An agent named 'Taken' already exists — pick a different name"
    );
    const { container } = await renderOverlay(ready);
    await typeName(container, 'Taken');

    await fireEvent.click(createButton(container));

    await waitFor(() => expect(createButton(container).textContent?.trim()).toBe('Enter a different name'));
    expect(createButton(container).disabled).toBe(true);
  });

  it('calls createLocalAgent with the selected runtime_type and model', async () => {
    mockModels();
    (createLocalAgent as any).mockResolvedValue(makeAgent({ runtime_type: 'openrouter', model: 'gpt-4o' }));
    const { container } = await renderOverlay(twoProviders);
    await pickProvider(container, 'openrouter');
    await pickSearchableModel(container, 'GPT-4o');
    await typeName(container, 'Local Helper');

    await fireEvent.click(createButton(container));

    await waitFor(() => expect(container.textContent).toContain('is created and ready'));
    expect(createLocalAgent).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'Local Helper', runtime_type: 'openrouter', model: 'gpt-4o' })
    );
  });

  const defaultBox = () => screen.getByLabelText('Make this my default agent') as HTMLInputElement;

  it('offers the default box under Model, off on open, and sends make_default false', async () => {
    mockModels();
    (createLocalAgent as any).mockResolvedValue(makeAgent());
    const { container } = await renderOverlay(ready);
    await typeName(container, 'Helper');

    expect(defaultBox().type).toBe('checkbox');
    expect(defaultBox().checked).toBe(false);
    const picker = byTestId(container, 'agent-create-model-picker');
    expect(picker.compareDocumentPosition(defaultBox()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await fireEvent.click(createButton(container));

    expect(createLocalAgent).toHaveBeenCalledWith(expect.objectContaining({ make_default: false }));
  });

  it('sends make_default true when the box is ticked', async () => {
    mockModels();
    (createLocalAgent as any).mockResolvedValue(makeAgent());
    const { container } = await renderOverlay(ready);
    await typeName(container, 'Helper');

    await fireEvent.click(defaultBox());
    await fireEvent.click(createButton(container));

    expect(createLocalAgent).toHaveBeenCalledWith(expect.objectContaining({ make_default: true }));
  });

  it('keeps the tick after a failed create', async () => {
    mockModels();
    (createLocalAgent as any).mockRejectedValue(new Error('disk is full'));
    const { container } = await renderOverlay(ready);
    await typeName(container, 'Helper');
    await fireEvent.click(defaultBox());

    await fireEvent.click(createButton(container));

    await waitFor(() => expect(container.textContent).toContain('disk is full'));
    expect(defaultBox().checked).toBe(true);
  });

  // Audit of #1299, finding 1. 'Stale' is used by no other test, so a debounce
  // timer left over from an earlier one cannot stand in for this component's check.
  it('ignores a late "taken" answer for a name that has since changed', async () => {
    mockModels();
    let answer!: (taken: boolean) => void;
    (checkNameCollision as any).mockImplementation((name: string) =>
      name === 'Stale' ? new Promise<boolean>((resolve) => (answer = resolve)) : Promise.resolve(false)
    );
    const { container } = await renderOverlay(ready);
    await typeName(container, 'Stale');
    await waitFor(() => expect(checkNameCollision).toHaveBeenCalledWith('Stale'));

    await typeName(container, 'Helper');
    answer(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    await tick();

    expect(createButton(container).textContent?.trim()).toBe('Create Helper');
    expect(createButton(container).disabled).toBe(false);
    expect(container.textContent).not.toContain('already exists');
  });

  it('shows a create failure and stays on the screen', async () => {
    mockModels();
    (createLocalAgent as any).mockRejectedValue(new Error('disk is full'));
    const { container } = await renderOverlay(ready);
    await typeName(container, 'Helper');

    await fireEvent.click(createButton(container));

    await waitFor(() => expect(container.textContent).toContain('disk is full'));
    expect(nameInput(container).value).toBe('Helper');
  });
});

// ---------------------------------------------------------------------------
// E — Slug preview matches the saved slug (generate_slug in agents.rs)
// ---------------------------------------------------------------------------

describe('E — slug preview matches the saved slug (#1174)', () => {
  it.each([
    ['José Zoë', 'josé-zoë'],
    ['Ann  Lee', 'ann--lee'],
    ['Ann\u00a0Lee', 'annlee'],
    ['Привет Мир', 'привет-мир'],
    ['R2-D2 (v½)', 'r2-d2-v½'],
    ['हिन्दी', 'हिनदी'],
    ['Jose\u0301', 'jose'],
    ['  Research Agent  ', 'research-agent'],
  ])('previews %j as %j', async (name, expected) => {
    const { container } = await renderOverlay([makeConn()]);

    await typeName(container, name);

    expect(container.querySelector('.agent-slug-preview')?.textContent).toBe(`slug: ${expected}`);
  });
});
