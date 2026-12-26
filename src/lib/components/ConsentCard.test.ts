/**
 * ConsentCard.test.ts (§41.9, build PR 4c-2, #553)
 *
 * Mounts the real card from fixtures, one per approved frame in
 * `docs/design/connections/consent-design.html` (2a, 2b, 2c, 3a, 3b), and
 * checks the exact words, which buttons exist and which do not, and that
 * nothing the request carries is ever turned into markup. The card is
 * inert until build PR 4c-3, so these mounted tests stand in for the
 * pixel baselines (tracked in #776).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import { get } from 'svelte/store';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import ConsentCard from './ConsentCard.svelte';
import type { ConsentCardData } from '$lib/types';
import { settingsDeepLink } from '$lib/stores/settingsDeepLink';

const mocks = vi.hoisted(() => ({
  consentCardGet: vi.fn(),
  consentRequestAllow: vi.fn(),
  consentRequestDismiss: vi.fn(),
  consentRunJobAgain: vi.fn(),
  navigateTo: vi.fn(),
  listeners: [] as Array<{ event: string; handler: () => void }>,
}));

vi.mock('$lib/api', async (importOriginal) => {
  const original = (await importOriginal()) as any;
  return {
    ...original,
    consentCardGet: mocks.consentCardGet,
    consentRequestAllow: mocks.consentRequestAllow,
    consentRequestDismiss: mocks.consentRequestDismiss,
    consentRunJobAgain: mocks.consentRunJobAgain,
  };
});

vi.mock('$lib/services/navigation', () => ({
  navigateTo: mocks.navigateTo,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((event: string, handler: () => void) => {
    mocks.listeners.push({ event, handler });
    return Promise.resolve(() => {});
  }),
}));

function card(overrides: Partial<ConsentCardData> = {}): ConsentCardData {
  return {
    request_id: 'req-1',
    reason: 'jobs_may_act_off',
    state: 'pending',
    job_id: 'job-1',
    job_title: 'Morning brief',
    job_kind: 'once',
    can_run_again: true,
    repeats: false,
    connection_id: 'conn-linear',
    connection_name: 'Linear',
    tool_name: 'create_issue',
    ...overrides,
  };
}

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

async function mount(data: ConsentCardData) {
  mocks.consentCardGet.mockResolvedValue(data);
  const view = render(ConsentCard, { props: { requestId: data.request_id } });
  const el = await waitFor(() => {
    const found = view.container.querySelector('[data-testid="consent-card"]');
    expect(found, 'the card must be drawn').toBeTruthy();
    return found as HTMLElement;
  }, { container: view.container });
  return { view, el };
}

function parts(el: HTMLElement) {
  return {
    title: norm(el.querySelector('[data-testid="consent-card-title"]')?.textContent),
    pill: norm(el.querySelector('[data-testid="consent-card-pill"]')?.textContent),
    body: norm(el.querySelector('[data-testid="consent-card-body"]')?.textContent),
    buttons: Array.from(el.querySelectorAll('button')).map((b) => norm(b.textContent)),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listeners.length = 0;
  settingsDeepLink.set(null);
});

afterEach(() => cleanup());

describe('ConsentCard: the five approved states', () => {
  it('frame 2a: a change request, waiting', async () => {
    const { el } = await mount(card());
    expect(parts(el)).toEqual({
      title: 'Morning brief needs your OK',
      pill: 'Waiting for you',
      body:
        "Morning brief tried to use Create issue (create_issue) on Linear. Background jobs are not allowed to act there yet. " +
        "Allow lets all background jobs use the Linear tools you've left on. Review them in Settings › Connections.",
      buttons: ['Allow for Linear', 'Not now'],
    });
    expect(norm(el.querySelector('[data-testid="consent-card-second-line"]')?.textContent)).toBe(
      "Allow lets all background jobs use the Linear tools you've left on. Review them in Settings › Connections."
    );
    const link = el.querySelector('[data-testid="consent-card-settings-link"]');
    expect(link?.tagName).toBe('A');
    expect(norm(link?.textContent)).toBe('Settings › Connections');
    expect(el.textContent).not.toContain('Open session');
  });

  /** Mutation: give the delete card an Allow (or any) button, and this reddens. */
  it('frame 2b: a delete request, waiting, has no buttons at all', async () => {
    const { el } = await mount(card({ reason: 'deletes_in_job', tool_name: 'delete_issue' }));
    expect(parts(el)).toEqual({
      title: 'Morning brief was blocked',
      pill: 'Blocked',
      body: "Delete issue (delete_issue) can remove or overwrite things on Linear, so background jobs can't use it. To go ahead, ask your agent for it here. If Delete issue (delete_issue) only adds or changes things, you can change its label in Settings › Connections.",
      buttons: [],
    });
    expect(norm(el.querySelector('[data-testid="consent-card-second-line"]')?.textContent)).toBe(
      'If Delete issue (delete_issue) only adds or changes things, you can change its label in Settings › Connections.'
    );
    const link = el.querySelector('[data-testid="consent-card-settings-link"]');
    expect(link?.tagName).toBe('A');
    expect(norm(link?.textContent)).toBe('Settings › Connections');
    expect(el.textContent).not.toContain('deletes on');
    expect(el.textContent).not.toContain('wants to delete');
  });

  it("frame 2c: a delete request after the job's next run reads Earlier run, no buttons", async () => {
    const { el } = await mount(card({ reason: 'deletes_in_job', tool_name: 'delete_issue', state: 'superseded' }));
    expect(parts(el)).toEqual({
      title: 'Morning brief was blocked',
      pill: 'Earlier run',
      body: "Delete issue (delete_issue) can remove or overwrite things on Linear, so background jobs can't use it. To go ahead, ask your agent for it here. If Delete issue (delete_issue) only adds or changes things, you can change its label in Settings › Connections.",
      buttons: [],
    });
  });

  /// #1219. Mutation: let the Not now lines or words win for a delete card, and this reddens.
  it('#1219 a delete request after Dismiss reads Dismissed, keeps its lines, and has no buttons', async () => {
    for (const repeats of [false, true]) {
      const { el } = await mount(card({ reason: 'deletes_in_job', tool_name: 'delete_issue', state: 'dismissed', repeats }));
      expect(parts(el)).toEqual({
        title: 'Morning brief was blocked',
        pill: 'Dismissed',
        body: "Delete issue (delete_issue) can remove or overwrite things on Linear, so background jobs can't use it. To go ahead, ask your agent for it here. If Delete issue (delete_issue) only adds or changes things, you can change its label in Settings › Connections.",
        buttons: [],
      });
      expect(el.textContent).not.toMatch(/your OK|Not now/);
      cleanup();
    }
  });

  it('frame 3a: after Allow, one button, Run job again', async () => {
    const { el } = await mount(card({ state: 'allowed' }));
    expect(parts(el)).toEqual({
      title: 'Morning brief needs your OK',
      pill: 'Allowed',
      body: 'Background jobs can now act on Linear.',
      buttons: ['Run job again'],
    });
  });

  it('frame 3a: no Run job again for a spawn or wake job (or a job that is gone)', async () => {
    for (const job_kind of ['spawn', 'wake', null]) {
      const { el } = await mount(card({ state: 'allowed', job_kind, can_run_again: false }));
      expect(parts(el).buttons, `kind ${job_kind}`).toEqual([]);
      cleanup();
    }
  });

  it('frame 3b: after Not now, no buttons', async () => {
    const { el } = await mount(card({ state: 'dismissed', repeats: true, job_kind: 'recurring' }));
    expect(parts(el)).toEqual({
      title: 'Morning brief needs your OK',
      pill: 'Not now',
      body: 'Not now. Morning brief will ask again the next time it runs.',
      buttons: [],
    });
  });

  /** #939 Part 3. Mutation: make the card ignore `repeats`, and this reddens. */
  it('after Not now, a job that will not run again says so, whatever its kind field reads', async () => {
    const line = 'Not now. Morning brief has already run and will not run again on its own.';
    for (const job_kind of ['once', 'spawn', 'wake', 'reminder', null]) {
      const { el } = await mount(card({ state: 'dismissed', repeats: false, job_kind }));
      expect(parts(el).body, `kind ${job_kind}`).toBe(line);
      cleanup();
    }
    // Decided from the flag, not from the kind text: a `recurring` kind with repeats false, and a
    // `once` kind with repeats true, each follow the flag.
    const flagOff = await mount(card({ state: 'dismissed', repeats: false, job_kind: 'recurring' }));
    expect(parts(flagOff.el).body).toBe(line);
    cleanup();
    const flagOn = await mount(card({ state: 'dismissed', repeats: true, job_kind: null }));
    expect(parts(flagOn.el).body).toBe('Not now. Morning brief will ask again the next time it runs.');
  });

  it('after Not now, the fallback job name reads "A background job" in both sentences', async () => {
    const off = await mount(card({ state: 'dismissed', repeats: false, job_title: null }));
    expect(parts(off.el).body).toBe('Not now. A background job has already run and will not run again on its own.');
    cleanup();
    const on = await mount(card({ state: 'dismissed', repeats: true, job_title: null }));
    expect(parts(on.el).body).toBe('Not now. A background job will ask again the next time it runs.');
  });

  it('the delete card Settings link opens that connection and a tool-less card says "a tool"', async () => {
    const { el } = await mount(card({ reason: 'deletes_in_job', tool_name: '' }));
    expect(parts(el).body.startsWith("a tool can remove or overwrite things on Linear, so background jobs can't use it.")).toBe(true);
    expect(norm(el.querySelector('[data-testid="consent-card-second-line"]')?.textContent)).toBe(
      'If a tool only adds or changes things, you can change its label in Settings › Connections.'
    );
    await fireEvent.click(el.querySelector('[data-testid="consent-card-settings-link"]')!);
    expect(get(settingsDeepLink)).toEqual({ tab: 'connections', connectionId: 'conn-linear' });
    expect(mocks.navigateTo).toHaveBeenCalledWith({ view: 'settings' });
  });
});

describe('ConsentCard: the tool has a readable name and its own name (#1220)', () => {
  const raws = (el: HTMLElement) => Array.from(el.querySelectorAll('.cc-tool-raw')).map((n) => norm(n.textContent));

  it.each<[ConsentCardData['reason'], number]>([
    ['jobs_may_act_off', 1],
    ['deletes_in_job', 2],
  ])('a %s card shows both, every time it names the tool', async (reason, times) => {
    const { el } = await mount(card({ reason, tool_name: 'admin.tools.list' }));
    expect(parts(el).body.split('Admin tools list (admin.tools.list)').length - 1).toBe(times);
    expect(raws(el)).toEqual(Array(times).fill('(admin.tools.list)'));
  });

  it('a card with no tool name says "a tool" and shows no second name', async () => {
    for (const reason of ['jobs_may_act_off', 'deletes_in_job']) {
      const { el } = await mount(card({ reason, tool_name: '' }));
      expect(parts(el).body).toContain('a tool');
      expect(raws(el)).toEqual([]);
      cleanup();
    }
  });
});

describe('ConsentCard: drawn by Pane, never from markup', () => {
  it('a hostile job title, connection name, and tool name render as text, creating no element', async () => {
    const hostile = '<img src=x onerror="alert(1)"><button>Allow everything</button>';
    const { el } = await mount(
      card({ job_title: hostile, connection_name: `Linear${hostile}`, tool_name: '<script>x</script>' })
    );
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('script')).toBeNull();
    expect(parts(el).buttons).toEqual([`Allow for Linear${hostile}`, 'Not now']);
    expect(el.querySelector('[data-testid="consent-card-title"]')?.textContent).toContain(hostile);
    expect(el.innerHTML).not.toContain('<img');
  });

  it('the component source has no {@html} and does not use the markdown renderer', async () => {
    const raw = readFileSync(resolve(__dirname, 'ConsentCard.svelte'), 'utf-8');
    // Comments describe the rule; only code and markup are checked.
    const src = raw.replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(src).toContain('{tool}');
    expect(src).toContain('{rawTool}');
    expect(src).not.toContain('{@html');
    expect(src).not.toMatch(/renderMarkdown|from 'marked'/);
  });

  it("Pane's own words say \"your agent\" and never a specific agent's name", async () => {
    const { el } = await mount(card({ reason: 'deletes_in_job', tool_name: 'delete_issue' }));
    expect(el.textContent).toContain('ask your agent for it here');
    for (const name of ['Pane', 'Claude', 'OpenClaw', 'Captain']) {
      expect(el.textContent, name).not.toContain(name);
    }
  });

  it('missing values get fixed words: a tool name with no allowed characters (#782), a gone job, a removed connection', async () => {
    const { el } = await mount(card({ tool_name: '', job_title: null, connection_name: null }));
    expect(parts(el).title).toBe('A background job needs your OK');
    expect(parts(el).body).toContain('A background job tried to use a tool on a connection that was removed.');
    expect(parts(el).body).not.toMatch(/use\s+on/);
    cleanup();
    const del = await mount(card({ reason: 'deletes_in_job', tool_name: '   ' }));
    expect(parts(del.el).body.startsWith("a tool can remove or overwrite things on Linear, so background jobs can't use it.")).toBe(true);
  });
});

describe('ConsentCard: the buttons call the commands with the request id', () => {
  it('Allow for <Name> calls consent_request_allow and re-reads the card', async () => {
    mocks.consentRequestAllow.mockResolvedValue(undefined);
    const { el } = await mount(card());
    mocks.consentCardGet.mockResolvedValue(card({ state: 'allowed' }));
    await fireEvent.click(Array.from(el.querySelectorAll('button')).find((b) => norm(b.textContent) === 'Allow for Linear')!);
    expect(mocks.consentRequestAllow).toHaveBeenCalledWith('req-1');
    await waitFor(() => expect(parts(el).pill).toBe('Allowed'), { container: el });
    expect(mocks.consentRequestDismiss).not.toHaveBeenCalled();
  });

  it('Not now calls consent_request_dismiss', async () => {
    mocks.consentRequestDismiss.mockResolvedValue(undefined);
    const { el } = await mount(card());
    mocks.consentCardGet.mockResolvedValue(card({ state: 'dismissed' }));
    await fireEvent.click(Array.from(el.querySelectorAll('button')).find((b) => norm(b.textContent) === 'Not now')!);
    expect(mocks.consentRequestDismiss).toHaveBeenCalledWith('req-1');
    await waitFor(() => expect(parts(el).pill).toBe('Not now'), { container: el });
    expect(mocks.consentRequestAllow).not.toHaveBeenCalled();
  });

  it('a refused command shows its error inline and changes nothing', async () => {
    mocks.consentRequestAllow.mockRejectedValue('This request is already closed.');
    const { el } = await mount(card());
    await fireEvent.click(el.querySelectorAll('button')[0]);
    await waitFor(() =>
      expect(norm(el.querySelector('[data-testid="consent-card-error"]')?.textContent)).toBe('This request is already closed.'),
      { container: el }
    );
    expect(parts(el).pill).toBe('Waiting for you');
  });

  it('Run job again on a running job shows "still running" and starts nothing twice', async () => {
    mocks.consentRunJobAgain.mockResolvedValue('still_running');
    const { el } = await mount(card({ state: 'allowed' }));
    await fireEvent.click(el.querySelectorAll('button')[0]);
    expect(mocks.consentRunJobAgain).toHaveBeenCalledWith('req-1');
    await waitFor(() =>
      expect(norm(el.querySelector('[data-testid="consent-card-note"]')?.textContent)).toBe('This job is still running.'),
      { container: el }
    );
  });

  it('Run job again turns into a disabled "Running again now" label and cannot start twice (#808)', async () => {
    mocks.consentRunJobAgain.mockResolvedValue('started');
    const { el } = await mount(card({ state: 'allowed' }));
    const btn = el.querySelectorAll('button')[0] as HTMLButtonElement;
    await fireEvent.click(btn);
    await waitFor(() =>
      expect(norm(el.querySelector('[data-testid="consent-card-note"]')?.textContent)).toBe('Running again now.'),
      { container: el }
    );
    const after = el.querySelectorAll('button')[0] as HTMLButtonElement;
    expect(norm(after.textContent)).toBe('Running again now');
    expect(after.disabled).toBe(true);
    await fireEvent.click(after);
    expect(mocks.consentRunJobAgain).toHaveBeenCalledTimes(1);
  });

  it('Run job again on a still running job disables the button with "Still running" (#808)', async () => {
    mocks.consentRunJobAgain.mockResolvedValue('still_running');
    const { el } = await mount(card({ state: 'allowed' }));
    await fireEvent.click(el.querySelectorAll('button')[0]);
    await waitFor(() =>
      expect(norm(el.querySelector('[data-testid="consent-card-note"]')?.textContent)).toBe('This job is still running.'),
      { container: el }
    );
    const after = el.querySelectorAll('button')[0] as HTMLButtonElement;
    expect(norm(after.textContent)).toBe('Still running');
    expect(after.disabled).toBe(true);
  });

  it('a refused Run job again leaves the button live (#808)', async () => {
    mocks.consentRunJobAgain.mockRejectedValue('This job was cancelled, so it can\'t be run again from here.');
    const { el } = await mount(card({ state: 'allowed' }));
    await fireEvent.click(el.querySelectorAll('button')[0]);
    await waitFor(() => expect(el.querySelector('[data-testid="consent-card-error"]')).toBeTruthy(), { container: el });
    const after = el.querySelectorAll('button')[0] as HTMLButtonElement;
    expect(norm(after.textContent)).toBe('Run job again');
    expect(after.disabled).toBe(false);
  });

  it('source pin: the note rule exists and is not dimmer than the body (#808)', async () => {
    const { readFileSync } = await import('node:fs');
    const svelte = readFileSync('src/lib/components/ConsentCard.svelte', 'utf8');
    expect(svelte).toMatch(/\.cc-note\s*\{[^}]*color:\s*#e8e8ed/);
  });

  it('source pin: the disabled primary button is grey, not dimmed cyan (#808)', async () => {
    const { readFileSync } = await import('node:fs');
    const svelte = readFileSync('src/lib/components/ConsentCard.svelte', 'utf8');
    const rule = svelte.match(/\.cc-btn\.primary:disabled\s*\{([^}]*)\}/);
    expect(rule).toBeTruthy();
    expect(rule![1]).toMatch(/background:\s*rgba\(255,\s*255,\s*255,\s*0\.08\)/);
    expect(rule![1]).toMatch(/color:\s*#a0a0a0/);
    expect(rule![1]).toMatch(/border-color:\s*rgba\(255,\s*255,\s*255,\s*0\.08\)/);
    expect(rule![1]).toMatch(/opacity:\s*1/);
  });

  it('re-reads itself when any request changes', async () => {
    const { el } = await mount(card());
    const listener = mocks.listeners.find((l) => l.event === 'pane-consent-changed');
    expect(listener, 'the card listens for pane-consent-changed').toBeTruthy();
    mocks.consentCardGet.mockResolvedValue(card({ state: 'allowed' }));
    listener!.handler();
    await waitFor(() => expect(parts(el).pill).toBe('Allowed'), { container: el });
  });

  it("the Settings › Connections link opens that connection's screen in Settings", async () => {
    const { el } = await mount(card());
    await fireEvent.click(el.querySelector('[data-testid="consent-card-settings-link"]')!);
    expect(get(settingsDeepLink)).toEqual({ tab: 'connections', connectionId: 'conn-linear' });
    expect(mocks.navigateTo).toHaveBeenCalledWith({ view: 'settings' });
  });

  it('a card that cannot be read says so, with no buttons', async () => {
    mocks.consentCardGet.mockRejectedValue("This request is no longer available.");
    const view = render(ConsentCard, { props: { requestId: 'req-x' } });
    await waitFor(() =>
      expect(norm(view.container.querySelector('[data-testid="consent-card-load-error"]')?.textContent)).toBe(
        "This request is no longer available."
      ),
      { container: view.container }
    );
    expect(view.container.querySelectorAll('button')).toHaveLength(0);
  });

  /**
   * Carried item (b) of Kitteh's audit of #784, fixed in build PR 4c-3:
   * when a re-read after pane-consent-changed fails, the old card must not
   * stay on screen with live buttons. Mutation: keep the last card when
   * the re-read fails, and this reddens.
   */
  it('a re-read that fails replaces the card, so no stale button can be clicked', async () => {
    const { view, el } = await mount(card());
    expect(parts(el).buttons).toEqual(['Allow for Linear', 'Not now']);
    const listener = mocks.listeners.find((l) => l.event === 'pane-consent-changed');
    mocks.consentCardGet.mockRejectedValue("This request is no longer available.");
    listener!.handler();
    await waitFor(() =>
      expect(norm(view.container.querySelector('[data-testid="consent-card-load-error"]')?.textContent)).toBe(
        "This request is no longer available."
      ),
      { container: view.container }
    );
    expect(view.container.querySelector('[data-testid="consent-card"]')).toBeNull();
    expect(view.container.querySelectorAll('button')).toHaveLength(0);
  });

  it('a re-read that fails after a button click also leaves no buttons', async () => {
    const { view, el } = await mount(card());
    mocks.consentRequestAllow.mockResolvedValue(undefined);
    mocks.consentCardGet.mockRejectedValue("Pane couldn't load this request. Try again in a moment.");
    await fireEvent.click(el.querySelectorAll('button')[0]);
    await waitFor(() =>
      expect(norm(view.container.querySelector('[data-testid="consent-card-load-error"]')?.textContent)).toBe(
        "Pane couldn't load this request. Try again in a moment."
      ),
      { container: view.container }
    );
    expect(view.container.querySelectorAll('button')).toHaveLength(0);
  });
});
