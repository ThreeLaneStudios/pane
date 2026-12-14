/**
 * ScheduledPanel.actionErrors.test.ts: #941. A failed Pause, Resume, Delete on
 * the Active tab, Clear done, or Run now is never silent and never prints the
 * command's own text. The commands return a fixed code (`failed` or
 * `still_running`); the panel maps the code to one constant line.
 */

import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, fireEvent, waitFor } from '@testing-library/svelte/svelte5';
import ScheduledPanel from './ScheduledPanel.svelte';

beforeAll(() => {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };

  const win = globalThis.window as any;
  if (!win.addEventListener) {
    win.addEventListener = globalThis.addEventListener?.bind(globalThis) ?? (() => {});
  }
  if (!win.removeEventListener) {
    win.removeEventListener = globalThis.removeEventListener?.bind(globalThis) ?? (() => {});
  }
  if (!win.document) {
    win.document = globalThis.document;
  }
});

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock('$lib/services/navigation', () => ({
  navigateTo: vi.fn(),
}));

vi.mock('$lib/stores/app', () => {
  const { writable } = require('svelte/store');
  return { projects: writable([]), activeChatThreadId: writable(null) };
});

function row(overrides: Partial<any> = {}) {
  return {
    id: 'job-1',
    title: 'Morning brief',
    kind: 'recurring',
    agent: 'Agent A',
    project: 'Home',
    project_id: 'workspace',
    next_run_at: new Date(Date.now() + 3600_000).toISOString(),
    status: 'pending',
    missed_count: 0,
    started_at: null,
    finished_at: null,
    last_error: null,
    session_id: 'session-1',
    ...overrides,
  };
}

const m = vi.hoisted(() => ({
  list: vi.fn(),
  agents: vi.fn(),
  wait: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  del: vi.fn(),
  clear: vi.fn(),
  runNow: vi.fn(),
}));

vi.mock('$lib/api', () => ({
  listScheduledJobs: m.list,
  waitForRunningJobToStop: m.wait,
  pauseScheduledJob: m.pause,
  resumeScheduledJob: m.resume,
  deleteScheduledJob: m.del,
  deleteArchivedJob: vi.fn(),
  clearDoneJobs: m.clear,
  getAgents: m.agents,
  createScheduledJob: vi.fn(),
  runJobNow: m.runNow,
}));

beforeEach(() => {
  m.list.mockReset().mockResolvedValue([row()]);
  m.agents.mockReset().mockResolvedValue([]);
  m.wait.mockReset().mockResolvedValue(undefined);
  m.pause.mockReset().mockResolvedValue(undefined);
  m.resume.mockReset().mockResolvedValue(undefined);
  m.del.mockReset().mockResolvedValue(undefined);
  m.clear.mockReset().mockResolvedValue(0);
  m.runNow.mockReset().mockResolvedValue(undefined);
});

const PAUSE_LINE = "Pane couldn't pause this job. Try again in a moment.";
const RESUME_LINE = "Pane couldn't resume this job. Try again in a moment.";
const DELETE_LINE = "Pane couldn't delete this job. Try again in a moment.";
const CLEAR_LINE = "Pane couldn't clear the finished jobs. Try again in a moment.";
const RUNNING_LINE = 'This job is still running.';
const START_LINE = "Pane couldn't start this job. Try again in a moment.";
const RAW = 'Job job-1 is not pending or stopped (already running) DB lock: SELECT failed: cannot pause.';

async function ready(utils: ReturnType<typeof render>) {
  await waitFor(() => expect(m.list).toHaveBeenCalled());
  await waitFor(() => utils.getAllByTestId('scheduled-row'));
}

function lineFor(utils: ReturnType<typeof render>, id = 'job-1') {
  return utils.container.querySelector(`[data-testid="row-action-error"][data-job-id="${id}"]`);
}

async function clickDeleteThenYes(utils: ReturnType<typeof render>, index = 0) {
  await fireEvent.click(utils.getAllByTestId('delete-btn')[index]);
  await fireEvent.click(await waitFor(() => utils.getByTitle('Confirm delete')));
}

describe('ScheduledPanel: failed row actions show a fixed line (#941)', () => {
  it('Pause rejected with "failed" shows the pause line, no raw text, and reloads the list', async () => {
    m.pause.mockRejectedValue(RAW);
    const utils = render(ScheduledPanel, {});
    await ready(utils);
    const loads = m.list.mock.calls.length;
    await fireEvent.click(utils.getAllByTestId('pause-resume-btn')[0]);
    await waitFor(() => expect(lineFor(utils)?.textContent?.trim()).toBe(PAUSE_LINE));
    expect(lineFor(utils)?.className).toContain('row-err');
    expect(utils.container.textContent).not.toContain('DB lock');
    expect(utils.container.textContent).not.toContain('SELECT');
    await waitFor(() => expect(m.list.mock.calls.length).toBeGreaterThan(loads));
  });

  it('Resume rejected shows the resume line', async () => {
    m.list.mockResolvedValue([row({ status: 'paused' })]);
    m.resume.mockRejectedValue(RAW);
    const utils = render(ScheduledPanel, {});
    await ready(utils);
    const loads = m.list.mock.calls.length;
    await fireEvent.click(utils.getAllByTestId('pause-resume-btn')[0]);
    await waitFor(() => expect(lineFor(utils)?.textContent?.trim()).toBe(RESUME_LINE));
    expect(utils.container.textContent).not.toContain('DB lock');
    await waitFor(() => expect(m.list.mock.calls.length).toBeGreaterThan(loads));
  });

  it('Delete on the Active tab rejected shows the delete line and reloads', async () => {
    m.del.mockRejectedValue(RAW);
    const utils = render(ScheduledPanel, {});
    await ready(utils);
    const loads = m.list.mock.calls.length;
    await clickDeleteThenYes(utils);
    await waitFor(() => expect(lineFor(utils)?.textContent?.trim()).toBe(DELETE_LINE));
    expect(utils.container.textContent).not.toContain('DB lock');
    await waitFor(() => expect(m.list.mock.calls.length).toBeGreaterThan(loads));
  });

  it('Clear done rejected shows the clear line, nothing raw, and the button works again', async () => {
    m.list.mockResolvedValue([row({ id: 'done-1', status: 'done', kind: 'once', finished_at: new Date().toISOString() })]);
    m.clear.mockRejectedValue(RAW);
    const utils = render(ScheduledPanel, {});
    await waitFor(() => expect(m.list).toHaveBeenCalled());
    await fireEvent.click(await waitFor(() => utils.getByText('Done').closest('span')!));
    const btn = await waitFor(() => utils.getByTestId('clear-done-btn') as HTMLButtonElement);
    const loads = m.list.mock.calls.length;
    await fireEvent.click(btn);
    const line = await waitFor(() => utils.getByTestId('clear-done-error'));
    expect(line.textContent?.trim()).toBe(CLEAR_LINE);
    expect(utils.container.textContent).not.toContain('DB lock');
    // #957: the list no longer blanks during the reload, so the line is on screen
    // before the button is re-enabled; wait for it instead of reading it at once.
    await waitFor(() => expect((utils.getByTestId('clear-done-btn') as HTMLButtonElement).disabled).toBe(false));
    await waitFor(() => expect(m.list.mock.calls.length).toBeGreaterThan(loads));
  });

  it('still_running shows the still running line for Pause and for Delete', async () => {
    m.list.mockResolvedValue([row({ status: 'running' })]);
    m.wait.mockRejectedValue('still_running');
    const utils = render(ScheduledPanel, {});
    await ready(utils);
    await fireEvent.click(utils.getAllByTestId('pause-resume-btn')[0]);
    await waitFor(() => expect(lineFor(utils)?.textContent?.trim()).toBe(RUNNING_LINE));

    m.wait.mockReset().mockResolvedValue(undefined);
    m.del.mockRejectedValue('still_running');
    await clickDeleteThenYes(utils);
    await waitFor(() => expect(lineFor(utils)?.textContent?.trim()).toBe(RUNNING_LINE));
  });

  it('a delete refused because the job is running shows the still running line', async () => {
    m.del.mockRejectedValue('still_running');
    const utils = render(ScheduledPanel, {});
    await ready(utils);
    await clickDeleteThenYes(utils);
    await waitFor(() => expect(lineFor(utils)?.textContent?.trim()).toBe(RUNNING_LINE));
  });

  it('an unknown error shows the action line, never its text', async () => {
    m.pause.mockRejectedValue(new Error('FOREIGN KEY constraint failed'));
    const utils = render(ScheduledPanel, {});
    await ready(utils);
    await fireEvent.click(utils.getAllByTestId('pause-resume-btn')[0]);
    await waitFor(() => expect(lineFor(utils)?.textContent?.trim()).toBe(PAUSE_LINE));
    expect(utils.container.textContent).not.toContain('FOREIGN KEY');
  });

  it('a second attempt clears the earlier line, and a success shows none', async () => {
    m.pause.mockRejectedValueOnce('failed');
    const utils = render(ScheduledPanel, {});
    await ready(utils);
    await fireEvent.click(utils.getAllByTestId('pause-resume-btn')[0]);
    await waitFor(() => expect(lineFor(utils)).toBeTruthy());
    let release: (v?: unknown) => void = () => {};
    m.pause.mockReturnValueOnce(new Promise((r) => (release = r)));
    await fireEvent.click(utils.getAllByTestId('pause-resume-btn')[0]);
    await waitFor(() => expect(lineFor(utils)).toBeNull());
    release();
    await new Promise((r) => setTimeout(r, 0));
    expect(lineFor(utils)).toBeNull();
  });

  it('a different row action on the same row clears the earlier line', async () => {
    m.pause.mockRejectedValueOnce('failed');
    const utils = render(ScheduledPanel, {});
    await ready(utils);
    await fireEvent.click(utils.getAllByTestId('pause-resume-btn')[0]);
    await waitFor(() => expect(lineFor(utils)).toBeTruthy());
    m.runNow.mockReturnValueOnce(new Promise(() => {}));
    await fireEvent.click(utils.getAllByTitle('Run now')[0]);
    await waitFor(() => expect(lineFor(utils)).toBeNull());
  });

  it('two rows each keep their own line', async () => {
    m.list.mockResolvedValue([row({ id: 'job-1' }), row({ id: 'job-2', title: 'Other', session_id: 'session-2', status: 'paused' })]);
    m.pause.mockRejectedValue('failed');
    m.resume.mockRejectedValue('failed');
    const utils = render(ScheduledPanel, {});
    await waitFor(() => expect(utils.getAllByTestId('scheduled-row').length).toBe(2));
    await fireEvent.click(utils.getAllByTestId('pause-resume-btn')[0]);
    await waitFor(() => expect(lineFor(utils, 'job-1')?.textContent?.trim()).toBe(PAUSE_LINE));
    await fireEvent.click(await waitFor(() => utils.getAllByTestId('pause-resume-btn')[1]));
    await waitFor(() => expect(lineFor(utils, 'job-2')?.textContent?.trim()).toBe(RESUME_LINE));
    expect(lineFor(utils, 'job-1')?.textContent?.trim()).toBe(PAUSE_LINE);
  });

  it('a good action shows no line', async () => {
    const utils = render(ScheduledPanel, {});
    await ready(utils);
    await fireEvent.click(utils.getAllByTestId('pause-resume-btn')[0]);
    await waitFor(() => expect(m.pause).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(lineFor(utils)).toBeNull();
  });
});

describe('ScheduledPanel: Run now failure line (#941)', () => {
  it('shows the start line for any refusal and never the command text or the job id', async () => {
    m.runNow.mockRejectedValue('Job job-1 is not pending or paused (already running or finished): cannot run now.');
    const utils = render(ScheduledPanel, {});
    await ready(utils);
    await fireEvent.click(utils.getAllByTitle('Run now')[0]);
    const line = await waitFor(() => utils.getByTestId('run-now-error'));
    expect(line.textContent?.trim()).toBe(START_LINE);
    expect(utils.container.textContent).not.toContain('job-1');
    expect(utils.container.textContent).not.toContain('cannot run now');
  });

  it('a row that is running after the reload keeps the still running line', async () => {
    m.list.mockResolvedValueOnce([row()]).mockResolvedValue([row({ status: 'running' })]);
    m.runNow.mockRejectedValue('Job job-1 is not pending or paused: cannot run now.');
    const utils = render(ScheduledPanel, {});
    await ready(utils);
    await fireEvent.click(utils.getAllByTitle('Run now')[0]);
    const line = await waitFor(() => utils.getByTestId('run-now-error'));
    expect(line.textContent?.trim()).toBe(RUNNING_LINE);
  });
});
