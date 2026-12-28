/**
 * #1305: the first-run screens, Welcome and Connect (`docs/spec/onboarding.md` §6.1.4 to §6.6).
 *
 * Carried over from the old wizard's suite: the #2617 model loading and its two empty-list causes,
 * and the OpenClaw trust boundary (disclosure, HTTPS only, one reviewed origin).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, fireEvent, cleanup } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import { settle, button, press, byId, chooseProvider, enterKey, pickModel } from './onboardingTestKit';
import { PROVIDER_ROWS } from '$lib/utils/providers';
import { activeChatThreadId } from '$lib/stores/app';
import { canvasState } from '$lib/stores/canvas';
import { helpTour } from '$lib/stores/helpTour';
import Onboarding from './Onboarding.svelte';

const { invokeMock, openFile } = vi.hoisted(() => ({ invokeMock: vi.fn(), openFile: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock, convertFileSrc: (p: string) => p }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}), emit: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: openFile }));

const MODELS = [
  { id: 'model-a', name: 'Model A', provider: 'anthropic' },
  { id: 'model-b', name: 'Model B', provider: 'anthropic' },
  { id: 'model-r', name: 'Model R', provider: 'openrouter' },
  { id: 'model-l', name: 'Model L', provider: 'ollama' },
];
const TOUR = {
  status: 'active', agent_id: 'guide', session_id: 'tour-session', lesson_id: 'one', lesson_number: 1, agent_name: 'Guide',
  agent_description: '', session_name: 'Pane Help', list_title: 'Getting started', lesson_count: 1, lessons: [],
};

/** What the key field shows once a key is accepted (#1330): always these 16 dots. */
const DOTS = '\u2022'.repeat(16);

type Handlers = Record<string, (args: any) => any>;
/** Unlisted commands answer null. A handler that throws rejects, as invoke does. */
function backend(overrides: Handlers = {}) {
  const handlers: Handlers = {
    check_fresh_install: () => false,
    fetch_available_models: () => MODELS,
    ollama_probe_two_step: () => ({ error_class: null, models: ['Model L'] }),
    help_tour_start: () => TOUR,
    help_tour_state: () => TOUR,
    switch_session: ({ sessionId }) => ({ id: sessionId, project_id: 'workspace', origin: 'user' }),
    load_chat_messages: () => [],
    ...overrides,
  };
  invokeMock.mockImplementation(async (cmd: string, args: any = {}) => handlers[cmd]?.(args) ?? null);
}
const calls = (cmd: string) => invokeMock.mock.calls.filter(([name]) => name === cmd);
const saves = () => calls('ai_configure_and_save');

let onComplete: ReturnType<typeof vi.fn>;
let events: string[];
async function mount(overrides: Handlers = {}) {
  backend(overrides);
  const { container } = render(Onboarding, { props: { onComplete } });
  await settle();
  return container;
}

beforeEach(() => {
  invokeMock.mockReset();
  openFile.mockReset();
  onComplete = vi.fn();
  events = [];
  vi.spyOn(globalThis.window, 'dispatchEvent').mockImplementation((e: Event) => { events.push(e.type); return true; });
  activeChatThreadId.set('launch-session');
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
  helpTour.set({ tour: null, loaded: true, error: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Welcome', () => {
  it('a fresh install sees Start fresh and the restore link, and Start fresh opens Connect', async () => {
    const c = await mount({ check_fresh_install: () => true });
    expect(c.textContent).toContain('Welcome to Pane');
    expect(button(c, 'Restore from a backup')).toBeTruthy();
    await press(c, 'Start fresh');
    expect(c.textContent).toContain('Connect your AI');
    await press(c, 'Back');
    expect(c.textContent).toContain('Welcome to Pane');
  });

  it.each([
    ['has data', () => false],
    ['cannot be checked', () => { throw new Error('locked'); }],
  ])('never offers a restore when the install %s', async (_why, check) => {
    const c = await mount({ check_fresh_install: check });
    expect(c.textContent).toContain('Connect your AI');
    expect(c.textContent).not.toMatch(/restore/i);
    expect(button(c, 'Back')).toBeUndefined();
  });
});

describe('Restore', () => {
  const fresh = { check_fresh_install: () => true };
  async function restore(overrides: Handlers) {
    openFile.mockResolvedValue('/backups/one.panebackup');
    const c = await mount({ ...fresh, ...overrides });
    await press(c, 'Restore from a backup');
    return c;
  }

  it('restores the picked file, completes setup, reads the tour again, and starts no tour', async () => {
    await restore({ restore_backup_from_file: () => ({ warnings: [] }) });
    expect(invokeMock).toHaveBeenCalledWith('restore_backup_from_file', { backupPath: '/backups/one.panebackup' });
    expect(invokeMock).toHaveBeenCalledWith('set_ai_setting', { key: 'onboarding_completed', value: 'true' });
    expect(calls('help_tour_state')).toHaveLength(1);
    expect(calls('help_tour_start')).toHaveLength(0);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('does nothing when no file is picked', async () => {
    openFile.mockResolvedValue(null);
    const c = await mount(fresh);
    await press(c, 'Restore from a backup');
    expect(calls('restore_backup_from_file')).toHaveLength(0);
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('asks before restoring an older backup, and only then restores it', async () => {
    const c = await restore({ restore_backup_from_file: () => { throw 'SCHEMA_OLDER: 1 < 2'; }, restore_backup_confirmed_cmd: () => ({}) });
    expect(c.textContent).toContain('older version of Pane. Restore anyway?');
    expect(onComplete).not.toHaveBeenCalled();
    await press(c, 'Restore');
    expect(invokeMock).toHaveBeenCalledWith('restore_backup_confirmed_cmd', { backupPath: '/backups/one.panebackup' });
    expect(calls('help_tour_state')).toHaveLength(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['SCHEMA_TOO_NEW: 9 > 2', 'Please update Pane first.'],
    ['DB_FAILED: disk is full', 'Restore failed: disk is full'],
    ['UUID_FAILED: no access', 'Restore failed: no access'],
  ])('%s is shown and setup is not completed', async (thrown, shown) => {
    const c = await restore({ restore_backup_from_file: () => { throw thrown; } });
    expect(c.textContent).toContain(shown);
    expect(onComplete).not.toHaveBeenCalled();
    expect(calls('set_ai_setting')).toHaveLength(0);
  });
});

describe('Connect: provider and key', () => {
  it('lists the shared providers with none chosen, and has no Skip', async () => {
    const c = await mount();
    const picker = byId<HTMLSelectElement>(c, 'connect-provider')!;
    expect(picker.value).toBe('');
    expect(Array.from(picker.options).slice(1).map((o) => [o.value, o.textContent])).toEqual(PROVIDER_ROWS.map((r) => [r.id, r.name]));
    expect(c.textContent).not.toMatch(/skip/i);
    expect(byId(c, 'connect-key')).toBeNull();
    expect(button(c, 'Open Pane')!.disabled).toBe(true);
  });

  it('a wrong key saves nothing, shows the error, and keeps the model off', async () => {
    const c = await mount({ validate_anthropic_key: () => { throw 'Key rejected.'; } });
    await chooseProvider(c, 'anthropic');
    await enterKey(c);
    expect(c.textContent).toContain('Key rejected.');
    expect(saves()).toHaveLength(0);
    expect(calls('fetch_available_models')).toHaveLength(0);
    expect(byId<HTMLInputElement>(c, 'connect-model')!.disabled).toBe(true);
    expect(c.textContent).not.toContain('Connected');
    // #1328: a rejected key stays in the field, so it can be fixed.
    expect(byId<HTMLInputElement>(c, 'connect-key')!.value).toBe('placeholder');
    expect(byId<HTMLInputElement>(c, 'connect-key')!.placeholder).toBe('Paste your API key');
    // Leaving the field does not check the same text again.
    await fireEvent.blur(byId(c, 'connect-key')!);
    await settle();
    expect(calls('validate_anthropic_key')).toHaveLength(1);
  });

  it.each(PROVIDER_ROWS.map((r) => r.id).filter((id) => id !== 'ollama' && id !== 'openclaw'))(
    '%s: a good key is saved once, the field is cleared, and "Connected" shows beside the dots',
    async (id) => {
      const c = await mount({ fetch_available_models: () => [{ id: 'm', name: 'M', provider: id }] });
      await chooseProvider(c, id);
      await enterKey(c, ' placeholder ');
      expect(invokeMock).toHaveBeenCalledWith(`validate_${id}_key`, { apiKey: 'placeholder' });
      expect(saves()).toEqual([['ai_configure_and_save', { provider: id, apiKey: 'placeholder', model: null, endpoint: null }]]);
      expect(byId<HTMLInputElement>(c, 'connect-key')!.value).toBe('');
      expect(c.innerHTML).not.toContain('placeholder ');
      expect(c.textContent).toContain('Connected');
      expect(byId<HTMLInputElement>(c, 'connect-key')!.placeholder).toBe(DOTS);
      await pickModel(c, 'm');
      await press(c, 'Open Pane');
      expect(saves()).toHaveLength(1);
      expect(calls('set_ai_setting')).toHaveLength(0);
    },
  );

  it.each(['fake', 'a much longer run of plain words that is not any real key'])(
    'the dots are the same whatever the key is, and are not the value: %s',
    async (text) => {
      const c = await mount();
      await chooseProvider(c, 'anthropic');
      const field = byId<HTMLInputElement>(c, 'connect-key')!;
      expect(field.placeholder).toBe('Paste your API key');
      expect(c.textContent).not.toContain('To replace the key, paste another');
      await enterKey(c, text);
      expect(field.placeholder).toBe(DOTS);
      expect(field.value).toBe('');
      expect(c.textContent).toContain('To replace the key, paste another');
    },
  );

  it('a new key pasted over the dots is checked, and a rejected one stays without them', async () => {
    const c = await mount({ validate_anthropic_key: ({ apiKey }) => { if (apiKey === 'wrong words') throw 'Key rejected.'; } });
    await chooseProvider(c, 'anthropic');
    await enterKey(c);
    const field = byId<HTMLInputElement>(c, 'connect-key')!;
    expect(field.placeholder).toBe(DOTS);
    await fireEvent.input(field, { target: { value: 'wrong words' }, inputType: 'insertFromPaste' });
    await settle();
    expect(field.value).toBe('wrong words');
    expect(field.placeholder).toBe('Paste your API key');
    expect(c.textContent).not.toContain('To replace the key, paste another');
  });

  it('checks on paste and on leaving the field, but not while typing', async () => {
    const c = await mount();
    await chooseProvider(c, 'anthropic');
    const field = byId<HTMLInputElement>(c, 'connect-key')!;
    await fireEvent.input(field, { target: { value: 'typed' }, inputType: 'insertText' });
    await settle();
    expect(calls('validate_anthropic_key')).toHaveLength(0);
    await fireEvent.blur(field);
    await settle();
    expect(calls('validate_anthropic_key')).toHaveLength(1);

    await fireEvent.input(field, { target: { value: 'pasted' }, inputType: 'insertFromPaste' });
    await settle();
    expect(calls('validate_anthropic_key').at(-1)![1]).toEqual({ apiKey: 'pasted' });
  });

  it('changing the provider clears the key, the status, and the models', async () => {
    const c = await mount();
    await chooseProvider(c, 'anthropic');
    await enterKey(c);
    await pickModel(c, 'model-a');
    expect(button(c, 'Open Pane')!.disabled).toBe(false);
    await chooseProvider(c, 'openrouter');
    expect(c.textContent).not.toContain('Connected');
    expect(byId<HTMLInputElement>(c, 'connect-key')!.value).toBe('');
    expect(byId<HTMLInputElement>(c, 'connect-key')!.placeholder).toBe('Paste your API key');
    expect(byId<HTMLInputElement>(c, 'connect-model')!.disabled).toBe(true);
    expect(button(c, 'Open Pane')!.disabled).toBe(true);
  });

  it.each([
    ['the provider was changed', (c: HTMLElement) => chooseProvider(c, 'openrouter')],
    ['Back was pressed', (c: HTMLElement) => press(c, 'Back')],
  ])('a key check that ends after %s saves nothing', async (_what, leave) => {
    let accept = () => {};
    const c = await mount({ check_fresh_install: () => true, validate_anthropic_key: () => new Promise<void>((r) => { accept = r; }) });
    await press(c, 'Start fresh');
    await chooseProvider(c, 'anthropic');
    await enterKey(c);
    await leave(c);
    accept();
    await settle();
    expect(saves()).toHaveLength(0);
    expect(c.textContent).not.toContain('Connected');
  });

  it('keeps the Add credits link for OpenRouter', async () => {
    const c = await mount({ validate_openrouter_key: () => { throw 'No credits. See https://openrouter.ai/settings/credits'; } });
    await chooseProvider(c, 'openrouter');
    await enterKey(c);
    expect(c.querySelector('a[href="https://openrouter.ai/settings/credits"]')?.textContent).toContain('Add credits');
  });
});

describe('Connect: Ollama', () => {
  it('needs no key: choosing it probes the default address, saves once, and lists its models', async () => {
    const c = await mount();
    await chooseProvider(c, 'ollama');
    expect(byId(c, 'connect-key')).toBeNull();
    expect(c.textContent).toContain('Connected');
    expect(c.innerHTML).not.toContain(DOTS);
    expect(saves()).toEqual([['ai_configure_and_save', { provider: 'ollama', apiKey: null, model: null, endpoint: 'http://localhost:11434' }]]);
    await pickModel(c, 'model-l');
    await press(c, 'Open Pane');
    expect(invokeMock).toHaveBeenCalledWith('help_tour_start', { runtimeType: 'ollama', model: 'model-l' });
  });

  it.each([
    ['unreachable', "Couldn't find Ollama"],
    ['no_models', 'no models are installed'],
    ['something_else', 'odd answer'],
  ])('%s is shown, saves nothing, and Try again probes the typed address', async (error_class, shown) => {
    let answer: any = { error_class, models: [], error_message: 'odd answer' };
    const c = await mount({ ollama_probe_two_step: () => answer });
    await chooseProvider(c, 'ollama');
    expect(c.textContent).toContain(shown);
    expect(saves()).toHaveLength(0);
    answer = { error_class: null, models: [] };
    await fireEvent.input(byId(c, 'connect-endpoint')!, { target: { value: 'otherhost' } });
    await press(c, 'Try again');
    expect(saves()).toEqual([['ai_configure_and_save', { provider: 'ollama', apiKey: null, model: null, endpoint: 'http://otherhost:11434' }]]);
    expect(c.textContent).not.toContain(shown);
  });
});

describe('Connect: models (#2617)', () => {
  async function connected(id: string, overrides: Handlers = {}) {
    const c = await mount(overrides);
    await chooseProvider(c, id);
    if (id !== 'ollama') await enterKey(c);
    return c;
  }

  it("lists only the chosen provider's models, with none chosen, no price, and nothing to type in", async () => {
    const c = await connected('anthropic');
    expect(invokeMock).not.toHaveBeenCalledWith('fetch_primary_provider_models', expect.anything());
    const input = byId<HTMLInputElement>(c, 'connect-model')!;
    expect(input.value).toBe('');
    expect(button(c, 'Open Pane')!.disabled).toBe(true);
    await fireEvent.focus(input);
    await settle();
    const rows = Array.from(c.querySelectorAll('.dropdown-item')).map((el) => el.textContent);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toContain('Model A');
    expect(rows[1]).toContain('Model B');
    expect(c.textContent).not.toMatch(/\$|custom model/i);
  });

  it('offers no typed-in model for OpenRouter either', async () => {
    const c = await connected('openrouter');
    await fireEvent.focus(byId(c, 'connect-model')!);
    await settle();
    expect(c.querySelectorAll('.dropdown-item')).toHaveLength(1);
  });

  it.each(['anthropic', 'ollama'])('%s connected with no models says so', async (id) => {
    let probes = 0;
    const c = await connected(id, {
      fetch_available_models: () => MODELS.filter((m) => m.provider !== id),
      ollama_probe_two_step: () => ({ error_class: probes++ ? 'no_models' : null, models: [] }),
    });
    expect(c.textContent).toContain(`No models available for ${PROVIDER_ROWS.find((r) => r.id === id)!.name}.`);
    expect(c.textContent).not.toContain('Could not reach');
    expect(button(c, 'Open Pane')!.disabled).toBe(true);
  });

  it.each(['anthropic', 'ollama'])('%s that has become unreachable says that instead', async (id) => {
    let checks = 0;
    const c = await connected(id, {
      fetch_available_models: () => MODELS.filter((m) => m.provider !== id),
      validate_anthropic_key: () => { if (checks++) throw new Error('Network error'); },
      ollama_probe_two_step: () => ({ error_class: checks++ ? 'unreachable' : null, models: [] }),
    });
    expect(c.textContent).toContain(`Could not reach ${PROVIDER_ROWS.find((r) => r.id === id)!.name}. Check your connection and try again.`);
    expect(c.textContent).not.toContain('No models available');
    // The second check uses the key already saved, since the field is empty.
    if (id === 'anthropic') expect(calls('validate_anthropic_key').at(-1)![1]).toEqual({ apiKey: null });
  });

  it('a failed list shows its error, and Retry loads it without a second key', async () => {
    let tries = 0;
    const c = await connected('anthropic', {
      fetch_available_models: () => { if (!tries++) throw new Error('The list did not load'); return MODELS; },
    });
    expect(c.textContent).toContain('The list did not load');
    expect(button(c, 'Open Pane')!.disabled).toBe(true);
    await press(c, 'Retry');
    expect(tries).toBe(2);
    expect(c.textContent).not.toContain('The list did not load');
    await pickModel(c, 'model-a');
    expect(button(c, 'Open Pane')!.disabled).toBe(false);
    expect(saves()).toHaveLength(1);
  });
});

describe('Hand-off to Pane Help', () => {
  async function open(overrides: Handlers = {}) {
    const c = await mount(overrides);
    await chooseProvider(c, 'anthropic');
    await enterKey(c);
    await pickModel(c, 'model-a');
    await press(c, 'Open Pane');
    return c;
  }

  it("opens the tour's own session, then Getting started, reads the tour, and completes", async () => {
    await open();
    expect(invokeMock).toHaveBeenCalledWith('help_tour_start', { runtimeType: 'anthropic', model: 'model-a' });
    expect(invokeMock).toHaveBeenCalledWith('switch_session', { sessionId: 'tour-session' });
    expect(get(activeChatThreadId)).toBe('tour-session');
    expect(get(canvasState).view).toBe('getting_started');
    expect(get(helpTour).tour?.session_id).toBe('tour-session');
    expect(events).toContain('pane-onboarding-complete');
    expect(onComplete).toHaveBeenCalledTimes(1);
    // The start sets the flag and the greeting itself. No agent is made or named here.
    expect(calls('set_ai_setting')).toHaveLength(0);
    expect(calls('upsert_agent')).toHaveLength(0);
  });

  it('an existing install (no tour) completes setup and keeps the greeting event', async () => {
    await open({ help_tour_start: () => null });
    expect(calls('set_ai_setting')).toEqual([['set_ai_setting', { key: 'onboarding_completed', value: 'true' }]]);
    expect(events).toContain('pane-onboarding-complete');
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(get(canvasState).view).toBe('home');
    expect(get(activeChatThreadId)).toBe('launch-session');
  });

  it.each([
    ['the start', 'help_tour_start'],
    ['opening the session', 'switch_session'],
  ])('%s failing stays on the screen with its error, and Open Pane tries again', async (_what, cmd) => {
    let fail = true;
    const good: Handlers = { help_tour_start: () => TOUR, switch_session: ({ sessionId }) => ({ id: sessionId, project_id: 'workspace' }) };
    const c = await open({ [cmd]: (args) => { if (fail) throw 'It did not start'; return good[cmd](args); } });
    expect(c.textContent).toContain('It did not start');
    expect(onComplete).not.toHaveBeenCalled();
    expect(events).not.toContain('pane-onboarding-complete');
    fail = false;
    await press(c, 'Open Pane');
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(saves()).toHaveLength(1);
  });

  it('a null start whose flag cannot be saved does not complete', async () => {
    const c = await open({ help_tour_start: () => null, set_ai_setting: () => { throw 'Disk is full'; } });
    expect(c.textContent).toContain('Disk is full');
    expect(onComplete).not.toHaveBeenCalled();
  });
});

describe('OpenClaw pairing trust boundary', () => {
  const URL = 'https://100.1.2.3:18789/v1';
  const GATEWAY: Handlers = {
    gateway_fetch_fingerprint: () => ({ tls_fingerprint: 'AA:BB:CC:DD', cert_pem: 'cert', gateway_hostname: 'attacker.example' }),
    gateway_exchange_pairing_code: () => ({ token: 'granted', gateway_version: '1', version_warning: null }),
    oc_agent_row_exists: () => false,
    sync_initial_import: () => ({ agent_names: ['Main'], agents_missing_model: [] }),
  };
  async function atUrl(overrides: Handlers = {}) {
    const c = await mount({ ...GATEWAY, ...overrides });
    await chooseProvider(c, 'openclaw');
    return c;
  }
  async function enterUrl(c: HTMLElement, value = 'https://100.1.2.3:18789') {
    await fireEvent.input(byId(c, 'oc-url-input')!, { target: { value } });
    await press(c, 'Continue');
  }
  async function pair(overrides: Handlers = {}) {
    const c = await atUrl(overrides);
    await enterUrl(c);
    await fireEvent.input(byId(c, 'oc-pairing-code-input')!, { target: { value: '12345678' } });
    await press(c, 'Connect');
    return c;
  }

  it('shows the automatic two-way-sync grant before pairing', async () => {
    const c = await atUrl();
    expect(c.textContent).toContain('Pairing enables automatic two-way sync');
    expect(c.textContent).toContain('identity, instructions, memory, tools, and logs');
    expect(c.textContent).toContain('may update local allowlisted agent files');
    expect(byId(c, 'connect-key')).toBeNull();
    expect(byId(c, 'connect-model')).toBeNull();
  });

  it('rejects explicit HTTP before invoking gateway_fetch_fingerprint', async () => {
    const c = await atUrl();
    await enterUrl(c, 'http://100.1.2.3:18789');
    expect(c.textContent).toContain('Gateway URL must use HTTPS.');
    expect(calls('gateway_fetch_fingerprint')).toHaveLength(0);
    expect(byId(c, 'oc-pairing-code-input')).toBeNull();
  });

  it('shows the fingerprint for review before any code is sent, and a mismatch goes back', async () => {
    const c = await atUrl();
    expect(byId(c, 'oc-pairing-code-input')).toBeNull();
    await enterUrl(c);
    expect(c.textContent).toContain('AA:BB:CC:DD');
    expect(c.textContent).toContain('8-digit code');
    expect(byId<HTMLInputElement>(c, 'oc-pairing-code-input')!.maxLength).toBe(8);
    await press(c, "Fingerprint doesn't match");
    expect(byId(c, 'oc-url-input')).toBeTruthy();
    expect(c.textContent).not.toContain('AA:BB:CC:DD');
    expect(calls('gateway_exchange_pairing_code')).toHaveLength(0);
    expect(saves()).toHaveLength(0);
  });

  it.each([
    ['fingerprint', { tls_fingerprint: '', cert_pem: 'cert' }],
    ['certificate', { tls_fingerprint: 'AA:BB:CC:DD', cert_pem: '' }],
  ])('an empty %s from the gateway is refused on the address step', async (_what, health) => {
    const c = await atUrl({ gateway_fetch_fingerprint: () => health });
    await enterUrl(c);
    expect(c.textContent).toContain("Something responded but it doesn't look like a Pane Gateway.");
    expect(byId(c, 'oc-url-input')).toBeTruthy();
    expect(byId(c, 'oc-pairing-code-input')).toBeNull();
  });

  it('Back from an import error clears it and returns to the fingerprint step', async () => {
    const c = await pair({ sync_initial_import: () => { throw 'Sync broke'; } });
    expect(c.textContent).toContain('Sync broke');
    await press(c, 'Back');
    expect(byId(c, 'oc-fingerprint')?.textContent).toBe('AA:BB:CC:DD');
    expect(byId<HTMLInputElement>(c, 'oc-pairing-code-input')!.value).toBe('');
    expect(c.textContent).not.toContain('Sync broke');
  });

  it('ignores a gateway_hostname and uses one reviewed origin for fetch, exchange, persistence, and sync', async () => {
    await pair();
    expect(invokeMock).toHaveBeenCalledWith('gateway_fetch_fingerprint', { url: URL });
    expect(invokeMock).toHaveBeenCalledWith('gateway_exchange_pairing_code', { url: URL, code: '12345678' });
    expect(invokeMock).toHaveBeenCalledWith('ai_configure_and_save', expect.objectContaining({ provider: 'openclaw', endpoint: URL }));
    expect(invokeMock).toHaveBeenCalledWith('sync_initial_import', { gatewayUrl: URL, token: 'granted' });
    expect(JSON.stringify(invokeMock.mock.calls)).not.toContain('attacker.example');
  });

  it('starts the tour as the next call after the import, and lands in it', async () => {
    await pair();
    const order = invokeMock.mock.calls.map(([cmd]) => cmd);
    expect(order[order.indexOf('sync_initial_import') + 1]).toBe('help_tour_start');
    expect(invokeMock).toHaveBeenCalledWith('help_tour_start', { runtimeType: 'openclaw', model: '' });
    expect(get(activeChatThreadId)).toBe('tour-session');
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('holds on Continue when the gateway sent a version warning, with the tour already started', async () => {
    const c = await pair({ gateway_exchange_pairing_code: () => ({ token: 'granted', gateway_version: '0', version_warning: 'Update the gateway.' }) });
    expect(c.textContent).toContain('Update the gateway.');
    expect(calls('help_tour_start')).toHaveLength(1);
    expect(onComplete).not.toHaveBeenCalled();
    await press(c, 'Continue');
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('a failed start after the import is shown, and Try again does not import or pair again', async () => {
    let fail = true;
    const c = await pair({ help_tour_start: () => { if (fail) throw 'It did not start'; return TOUR; } });
    expect(c.textContent).toContain('It did not start');
    expect(onComplete).not.toHaveBeenCalled();
    fail = false;
    await press(c, 'Try again');
    expect(calls('sync_initial_import')).toHaveLength(1);
    expect(calls('gateway_exchange_pairing_code')).toHaveLength(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('a failed import shows its error and starts nothing. Retry imports again with no new code', async () => {
    let fail = true;
    const c = await pair({ sync_initial_import: () => { if (fail) throw 'Sync broke'; return { agent_names: ['Main'], agents_missing_model: [] }; } });
    expect(c.textContent).toContain('Sync broke');
    expect(calls('help_tour_start')).toHaveLength(0);
    fail = false;
    await press(c, 'Retry');
    expect(calls('gateway_exchange_pairing_code')).toHaveLength(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('#1327: saves setup as unfinished before the import, so a quit shows setup again', async () => {
    await pair({ help_tour_start: () => new Promise(() => {}) });
    const order = invokeMock.mock.calls.map(([cmd, args]) => (cmd === 'set_ai_setting' ? `${cmd}:${args.key}=${args.value}` : cmd));
    expect(order).toContain('set_ai_setting:onboarding_completed=false');
    expect(order.indexOf('set_ai_setting:onboarding_completed=false')).toBeLessThan(order.indexOf('sync_initial_import'));
  });

  it('#1327: if that cannot be saved, the error is shown and nothing is imported', async () => {
    // Pairing saves settings too, so only this key fails.
    const c = await pair({ set_ai_setting: ({ key }) => { if (key === 'onboarding_completed') throw 'Disk is full'; } });
    expect(c.textContent).toContain('Disk is full');
    expect(button(c, 'Retry')).toBeTruthy();
    expect(calls('sync_initial_import')).toHaveLength(0);
    expect(calls('help_tour_start')).toHaveLength(0);
    expect(onComplete).not.toHaveBeenCalled();
  });

  /** Fake time that still lets `settle` run. */
  const fakeClock = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true });
  async function wait(ms: number) {
    await vi.advanceTimersByTimeAsync(ms);
    await settle();
  }

  it('#1327: a re-pair question answered a minute later still starts the tour', async () => {
    fakeClock();
    const c = await pair({ oc_agent_row_exists: () => true, check_oc_agent_collisions: () => ({ collisions: [], new_agents: [] }), reimport_oc_agents: () => ['Main'] });
    await wait(60_000);
    expect(c.textContent).not.toContain('timeout');
    await press(c, 'Continue');
    expect(calls('reimport_oc_agents')).toHaveLength(1);
    expect(calls('help_tour_start')).toHaveLength(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('#1327: an import that takes a minute still starts the tour', async () => {
    fakeClock();
    const c = await pair({ sync_initial_import: () => new Promise((r) => setTimeout(() => r({ agent_names: ['Main'], agents_missing_model: [] }), 60_000)) });
    await wait(30_000);
    expect(c.textContent).toContain('Importing your agent files from the gateway...');
    await wait(30_000);
    expect(calls('help_tour_start')).toHaveLength(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('#1327: a gateway that sends no agents says so and starts nothing. Retry imports again with no new code', async () => {
    let names: string[] = [];
    const c = await pair({ sync_initial_import: () => ({ agent_names: names, agents_missing_model: [] }) });
    expect(c.querySelector('[role="alert"]')?.textContent).toBe('The gateway sent no agents. Check that OpenClaw has an agent, then press Retry.');
    expect(button(c, 'Back')).toBeTruthy();
    expect(c.textContent).not.toContain('Your agents are in Pane');
    expect(calls('help_tour_start')).toHaveLength(0);
    names = ['Main'];
    await press(c, 'Retry');
    expect(calls('sync_initial_import')).toHaveLength(2);
    expect(calls('gateway_exchange_pairing_code')).toHaveLength(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('#1357: a re-pair that returns no agents says so and starts nothing. Retry asks again, then imports with no new code', async () => {
    let names: string[] = [];
    const c = await pair({ oc_agent_row_exists: () => true, check_oc_agent_collisions: () => ({ collisions: [], new_agents: [] }), reimport_oc_agents: () => names });
    await press(c, 'Continue');
    expect(c.querySelector('[role="alert"]')?.textContent).toBe('The gateway sent no agents. Check that OpenClaw has an agent, then press Retry.');
    expect(calls('help_tour_start')).toHaveLength(0);
    expect(onComplete).not.toHaveBeenCalled();
    names = ['Main'];
    await press(c, 'Retry');
    expect(calls('reimport_oc_agents')).toHaveLength(1);
    await press(c, 'Continue');
    expect(calls('reimport_oc_agents')).toHaveLength(2);
    expect(calls('gateway_exchange_pairing_code')).toHaveLength(1);
    expect(calls('help_tour_start')).toHaveLength(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  it('explains a stale gateway token', async () => {
    const c = await pair({ sync_initial_import: () => { throw '{"error_code":"oc_handshake_timeout","message":"x"}'; } });
    expect(c.textContent).toContain("the gateway's OpenClaw token may be out of date");
    expect(button(c, 'Retry')).toBeTruthy();
  });

  it('asks before a re-pair overwrites agents. Declining changes nothing and starts nothing', async () => {
    const rePair: Handlers = { oc_agent_row_exists: () => true, check_oc_agent_collisions: () => ({ collisions: [{}], new_agents: [] }), reimport_oc_agents: () => ['Main'] };
    const c = await pair(rePair);
    expect(c.textContent).toContain('will overwrite 1 local agent file');
    await press(c, 'Cancel');
    expect(c.textContent).toContain('Re-pair cancelled, nothing changed');
    expect(calls('reimport_oc_agents')).toHaveLength(0);
    expect(calls('help_tour_start')).toHaveLength(0);
    await press(c, 'Try again');
    await press(c, 'Continue');
    expect(calls('reimport_oc_agents')).toHaveLength(1);
    expect(onComplete).toHaveBeenCalledTimes(1);
  });
});

it('writes no key to the console', async () => {
  const seen: unknown[][] = [];
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...a) => { seen.push(a); });
  const c = await mount({ validate_anthropic_key: () => { throw 'Key rejected.'; } });
  await chooseProvider(c, 'anthropic');
  await enterKey(c, 'uniqueword');
  expect(JSON.stringify(seen)).not.toContain('uniqueword');
});
