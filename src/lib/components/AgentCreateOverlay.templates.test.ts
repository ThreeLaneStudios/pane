/**
 * AgentCreateOverlay.templates.test.ts (#1288 PR 3, agents.md §24.10.1):
 * "Start from a template" on the New agent screen, using the real recipe files.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import AgentCreateOverlay from './AgentCreateOverlay.svelte';
import { agentTemplates } from '$lib/agentTemplates';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));

vi.mock('$lib/api', async (importOriginal) => ({
  ...((await importOriginal()) as any),
  listRuntimeConnections: vi.fn(),
  createLocalAgent: vi.fn(),
  checkNameCollision: vi.fn(),
  switchSession: vi.fn(),
}));

import { listRuntimeConnections, createLocalAgent, checkNameCollision, switchSession } from '$lib/api';

for (const key of ['addEventListener', 'removeEventListener', 'dispatchEvent']) {
  if (typeof (globalThis.window as any)[key] !== 'function') (globalThis.window as any)[key] = () => true;
}
if (!(globalThis.window as any).document) (globalThis.window as any).document = globalThis.document;

const soulOf = (name: string) => agentTemplates.find((t) => t.name === name)!.soul;
const AGENT = { id: 'agent-t', name: 'Writer', runtime_type: 'anthropic' };

const byTestId = (c: HTMLElement, id: string) => c.querySelector(`[data-testid="${id}"]`) as HTMLInputElement;
const templateInput = (c: HTMLElement) => byTestId(c, 'agent-create-template-input');
const nameInput = (c: HTMLElement) => byTestId(c, 'agent-create-name-input');
const createButton = (c: HTMLElement) => byTestId(c, 'agent-create-cta') as unknown as HTMLButtonElement;
const calls = (command: string) => invokeMock.mock.calls.filter((call) => call[0] === command);

async function renderOverlay(onClose = vi.fn()) {
  const view = render(AgentCreateOverlay, { props: { onClose } });
  await waitFor(() => expect(view.container.textContent).not.toContain('Loading'));
  return view;
}

async function templateOptions(c: HTMLElement): Promise<HTMLElement[]> {
  await fireEvent.focus(templateInput(c));
  await tick();
  return Array.from(c.querySelectorAll('[data-testid^="template-option-"]'));
}

async function pickTemplate(c: HTMLElement, name: string) {
  const option = (await templateOptions(c)).find((el) => el.textContent?.trim() === name)!;
  await fireEvent.mouseDown(option);
  await tick();
}

async function typeName(c: HTMLElement, name: string) {
  await fireEvent.input(nameInput(c), { target: { value: name } });
  await tick();
}

/** Let the 300ms name check run now, so none is left over for a later test. */
const settleNameCheck = () => vi.advanceTimersByTimeAsync(300);

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  invokeMock.mockReset().mockImplementation(async (command: string) =>
    command === 'fetch_available_models' ? [{ id: 'm1', name: 'Model One', provider: 'anthropic' }] : null
  );
  (listRuntimeConnections as any).mockReset().mockResolvedValue([
    {
      runtime_type: 'anthropic', connected: true, masked_credential: null, endpoint: null, error: null,
      agents: [{ id: 'a0', name: 'Default', model: 'm1', is_default: true }],
    },
  ]);
  (createLocalAgent as any).mockReset().mockResolvedValue(AGENT);
  (checkNameCollision as any).mockReset().mockResolvedValue(false);
  (switchSession as any).mockReset();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('the template dropdown', () => {
  it('opens on "Start from scratch", above Name, and lists the shown templates by name', async () => {
    const { container } = await renderOverlay();

    expect(templateInput(container).value).toBe('Start from scratch');
    expect(templateInput(container).compareDocumentPosition(nameInput(container)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect((await templateOptions(container)).map((el) => el.textContent?.trim())).toEqual([
      'Start from scratch', 'Researcher', 'Strategist', 'Writer',
    ]);
    expect(container.textContent).toContain('Start from a template, or from scratch.');
  });

  it('describes the picked template under the field, and the next steps for scratch', async () => {
    const { container } = await renderOverlay();
    const scratch =
      'Next you add context: upload documents, answer questions, or just start chatting. Then you review its Memory and its Soul.';
    expect(container.textContent).toContain(scratch);

    await pickTemplate(container, 'Strategist');

    expect(templateInput(container).value).toBe('Strategist');
    expect(container.textContent).toContain(agentTemplates.find((t) => t.name === 'Strategist')!.description);
    expect(container.textContent).not.toContain(scratch);
  });
});

describe('the name a template fills in', () => {
  it('fills an empty name, follows a change of template, and clears on the way back to scratch', async () => {
    const { container } = await renderOverlay();

    await pickTemplate(container, 'Writer');
    expect(nameInput(container).value).toBe('Writer');
    expect(createButton(container).textContent?.trim()).toBe('Create Writer');

    await pickTemplate(container, 'Researcher');
    expect(nameInput(container).value).toBe('Researcher');

    await pickTemplate(container, 'Start from scratch');
    expect(nameInput(container).value).toBe('');
  });

  it('keeps a name the user typed, over a template and back to scratch', async () => {
    const { container } = await renderOverlay();
    await typeName(container, 'Juno');

    await pickTemplate(container, 'Writer');
    expect(nameInput(container).value).toBe('Juno');
    await pickTemplate(container, 'Start from scratch');
    expect(nameInput(container).value).toBe('Juno');
  });

  it('keeps a name the user typed over a prefill, even one that spells the prefill again', async () => {
    const { container } = await renderOverlay();
    await pickTemplate(container, 'Writer');
    await typeName(container, 'Writer 2');
    await typeName(container, 'Writer');

    await pickTemplate(container, 'Researcher');

    expect(nameInput(container).value).toBe('Writer');
  });

  it('checks a prefilled name for a collision', async () => {
    (checkNameCollision as any).mockImplementation(async (name: string) => name === 'Strategist');
    const { container } = await renderOverlay();

    await pickTemplate(container, 'Strategist');
    await settleNameCheck();

    expect(checkNameCollision).toHaveBeenCalledWith('Strategist');
    expect(createButton(container).textContent?.trim()).toBe('Enter a different name');
    expect(createButton(container).disabled).toBe(true);
  });
});

describe('Create with a template', () => {
  it.each([false, true])(
    'makes one agent with make_default %s, writes its Soul, and shows the ready screen',
    async (ticked) => {
      const onClose = vi.fn();
      const { container } = await renderOverlay(onClose);
      await pickTemplate(container, 'Writer');
      if (ticked) await fireEvent.click(screen.getByLabelText('Make this my default agent'));
      await settleNameCheck();

      await fireEvent.click(createButton(container));
      await waitFor(() => expect(container.textContent).toContain('Writer is ready'));

      expect(createLocalAgent).toHaveBeenCalledTimes(1);
      expect(createLocalAgent).toHaveBeenCalledWith(expect.objectContaining({ name: 'Writer', make_default: ticked }));
      expect(calls('write_system_file')).toEqual([
        ['write_system_file', { filename: 'SOUL.md', content: soulOf('Writer'), agentId: 'agent-t' }],
      ]);
      // No model call, seeding, review, or session.
      expect(invokeMock.mock.calls.map((c) => c[0]).filter((c) => c !== 'fetch_available_models')).toEqual(['write_system_file']);
      expect(switchSession).not.toHaveBeenCalled();
      expect(container.textContent).not.toContain('Upload Documents');

      expect(container.textContent).toContain('Your new agent has its Soul. Its Memory starts empty.');
      expect(container.querySelector('.agent-ready-box')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
        'To use it, start a new session. Press + at the top of the chat and pick Writer as the captain.'
      );
      expect(container.querySelector('.agent-ready-box strong')?.textContent).toBe('To use it, start a new session.');
      expect(Array.from(container.querySelectorAll('button')).map((b) => b.textContent?.trim())).toEqual(['Done']);
      await fireEvent.click(screen.getByText('Done'));
      expect(onClose).toHaveBeenCalledTimes(1);
    }
  );

  it('says the Soul was not saved, and "Try again" writes only the Soul', async () => {
    let writes = 0;
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'fetch_available_models') return [{ id: 'm1', name: 'Model One', provider: 'anthropic' }];
      if (command === 'write_system_file' && ++writes < 3) throw 'disk is full';
      return null;
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { container } = await renderOverlay();
    await pickTemplate(container, 'Researcher');
    await settleNameCheck();

    await fireEvent.click(createButton(container));
    await waitFor(() => expect(container.textContent).toContain('was created, but its Soul was not saved'));
    expect(container.textContent).toContain('disk is full');
    expect(container.textContent).not.toContain('is ready');

    await fireEvent.click(screen.getByText('Try again'));
    await waitFor(() => expect(writes).toBe(2));
    await waitFor(() => expect(screen.getByText('Try again')).toBeTruthy());

    await fireEvent.click(screen.getByText('Try again'));
    await waitFor(() => expect(container.textContent).toContain('is ready'));

    expect(createLocalAgent).toHaveBeenCalledTimes(1);
    expect(calls('write_system_file').map((c) => c[1])).toEqual(
      Array(3).fill({ filename: 'SOUL.md', content: soulOf('Researcher'), agentId: 'agent-t' })
    );
  });

  // Scratch must not pick up any of the template path.
  it('scratch, after a template was picked and dropped, still goes to the seeding chooser', async () => {
    const { container } = await renderOverlay();
    await pickTemplate(container, 'Writer');
    await pickTemplate(container, 'Start from scratch');
    await typeName(container, 'Juno');
    await settleNameCheck();

    await fireEvent.click(createButton(container));

    await waitFor(() => expect(container.textContent).toContain('is created and ready'));
    expect(calls('write_system_file')).toEqual([]);
  });
});
