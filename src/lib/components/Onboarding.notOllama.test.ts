/**
 * #756 piece B: onboarding says plainly when the server is not Ollama.
 * #1305: the state now shows on the Connect screen, under the endpoint field.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, fireEvent } from '@testing-library/svelte/svelte5';
import { settle, chooseProvider } from './onboardingTestKit';
import Onboarding from './Onboarding.svelte';

const { invokeMock } = vi.hoisted(() => ({ invokeMock: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn().mockResolvedValue(() => {}) }));

const EP = 'http://localhost:11434';
const OPENAI_BODY = `${EP} answered as an OpenAI-style server, like llama.cpp or LM Studio. For local models, Pane needs Ollama for now.`;
const OTHER_BODY = `${EP} answered, but not as Ollama. Check the address and port.`;

function impl(probe: any) {
  return async (cmd: string) => {
    switch (cmd) {
      case 'check_fresh_install': return true;
      case 'ollama_probe_two_step': return probe;
      default: return null;
    }
  };
}

async function probeFromConnect(container: HTMLElement) {
  await settle();
  // A fresh install starts on Welcome, which is what gives Connect its Back.
  await fireEvent.click(Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Start fresh') as HTMLElement);
  await chooseProvider(container, 'ollama');
}

const buttons = (c: HTMLElement) => Array.from(c.querySelectorAll('button, a')).map((b) => b.textContent?.trim());

beforeEach(() => invokeMock.mockReset());

describe('#756 onboarding, not_ollama probe result', () => {
  it('OpenAI-style: shows the headline and body, not "Found Ollama"', async () => {
    invokeMock.mockImplementation(impl({ error_class: 'not_ollama', models: [], looks_openai_compatible: true }));
    const { container } = render(Onboarding, { props: { onComplete: vi.fn() } });
    await probeFromConnect(container);
    expect(container.textContent).toContain('This is not Ollama');
    expect(container.textContent).toContain(OPENAI_BODY);
    expect(container.textContent).not.toContain('Found Ollama');
    expect(container.textContent).not.toContain('ollama pull');
    expect(invokeMock).not.toHaveBeenCalledWith('ai_configure_and_save', expect.anything());
  });

  it('other: shows the other body', async () => {
    invokeMock.mockImplementation(impl({ error_class: 'not_ollama', models: [], looks_openai_compatible: false }));
    const { container } = render(Onboarding, { props: { onComplete: vi.fn() } });
    await probeFromConnect(container);
    expect(container.textContent).toContain('This is not Ollama');
    expect(container.textContent).toContain(OTHER_BODY);
  });

  it('offers Try again, Choose another provider, and Back', async () => {
    invokeMock.mockImplementation(impl({ error_class: 'not_ollama', models: [], looks_openai_compatible: true }));
    const { container } = render(Onboarding, { props: { onComplete: vi.fn() } });
    await probeFromConnect(container);
    const labels = buttons(container);
    expect(labels).toContain('Try again');
    expect(labels).toContain('Choose another provider');
    expect(labels.some((l) => l?.includes('Back'))).toBe(true);
  });

  it('Choose another provider returns to the provider picker', async () => {
    invokeMock.mockImplementation(impl({ error_class: 'not_ollama', models: [], looks_openai_compatible: true }));
    const { container } = render(Onboarding, { props: { onComplete: vi.fn() } });
    await probeFromConnect(container);
    const choose = Array.from(container.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Choose another provider'
    ) as HTMLButtonElement;
    await fireEvent.click(choose);
    await settle();
    const picker = container.querySelector('[data-testid="connect-provider"]') as HTMLSelectElement;
    expect(picker.value).toBe('');
    expect(picker.options.length).toBeGreaterThan(2);
    expect(container.textContent).not.toContain('This is not Ollama');
  });

  it('tags_failed on a real Ollama keeps the old wording', async () => {
    invokeMock.mockImplementation(impl({ error_class: 'tags_failed', models: [], looks_openai_compatible: false }));
    const { container } = render(Onboarding, { props: { onComplete: vi.fn() } });
    await probeFromConnect(container);
    expect(container.textContent).toContain('Found Ollama');
    expect(container.textContent).not.toContain('This is not Ollama');
  });
});
