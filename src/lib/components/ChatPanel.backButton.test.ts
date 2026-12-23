/**
 * ChatPanel.backButton.test.ts: #3151 PR1 Commit F, moved #3155 C49b, and
 * moved again by #1215 to the chat's band.
 *
 * The one-deep back button is the first thing in the band, whatever is in the
 * messages: a job session whose brief is not on screen has a Back too. It is
 * rendered only while `showBackButton` is true, which `ChatSidebar.svelte`
 * derives from both `$jobSessionBackTarget !== null` and the active session's
 * own `origin`. Once `goToJobSessionBackTarget` clears the store it is ABSENT
 * from the DOM, not merely disabled: there is no deeper stack.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { render, screen, waitFor } from '@testing-library/svelte/svelte5';
import ChatPanel from './ChatPanel.svelte';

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

vi.mock('@tauri-apps/plugin-shell', () => ({ open: vi.fn() }));
vi.mock('$lib/utils/markdown', () => ({ renderMarkdown: (html: string) => html }));

// A job-brief-shaped message — the exact shape `insert_job_brief_message`
// writes (role='user', synthetic=1, job_id set) and C32's own
// `ChatPanel.svelte` discriminator renders as `.job-brief`, never a
// normal chat bubble.
function jobBriefMessage(overrides: Record<string, any> = {}) {
  return {
    id: 'msg-brief-1',
    thread_id: 'thread-test',
    role: 'user',
    content: 'Do the one-off thing',
    created_at: new Date().toISOString(),
    job_id: 'job-test-1',
    synthetic: true,
    ...overrides,
  };
}

function baseProps(overrides: Record<string, any> = {}) {
  return {
    messages: [jobBriefMessage()],
    onSendMessage: vi.fn(),
    projectId: 'project-test',
    showSessionSwitcher: true,
    ...overrides,
  };
}

const BACK = { name: 'Back to previous session' };

describe('#3155 C49b, #1215: the one-deep back button, in the band', () => {
  it('absent by default (showBackButton not supplied), even though a job-brief message is present', async () => {
    const { container } = render(ChatPanel, baseProps());
    await waitFor(() => expect(container.querySelector('.job-brief')).not.toBeNull());
    expect(screen.queryByRole('button', BACK)).toBeNull();
  });

  it('visible when showBackButton is true, in the band and not in the brief line, and clicking it calls onBackClick', async () => {
    const onBackClick = vi.fn();
    const { container } = render(ChatPanel, baseProps({ showBackButton: true, onBackClick }));
    await waitFor(() => expect(container.querySelector('.job-brief')).not.toBeNull());
    const button = screen.getByRole('button', BACK);
    expect(screen.getByTestId('chat-band').firstElementChild).toBe(button);
    expect(container.querySelector('.job-brief button')).toBeNull();
    expect(container.querySelector('.job-brief-label')?.textContent?.trim()).toBe('Job brief');
    button.click();
    expect(onBackClick).toHaveBeenCalledTimes(1);
  });

  it('showBackButton=false: the button is ABSENT, not disabled', () => {
    render(ChatPanel, baseProps({ showBackButton: false }));
    expect(screen.queryByRole('button', BACK)).toBeNull();
  });

  it('there with no job brief on screen (#1215: it was missing then)', () => {
    render(ChatPanel, baseProps({ showBackButton: true, messages: [] }));
    expect(screen.getByRole('button', BACK)).toBeTruthy();
  });

  it('is a real button with the hover hint', () => {
    render(ChatPanel, baseProps({ showBackButton: true, onBackClick: vi.fn() }));
    const button = screen.getByRole('button', BACK);
    expect(button.getAttribute('type')).toBe('button');
    expect(button.getAttribute('title')).toBe('Back (⌘[)');
  });
});
