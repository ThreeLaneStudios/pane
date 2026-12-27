/** Shared by the first-run tests (#1305). Imported before the component, so the window patch is in place. */
import { fireEvent } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';

// vitest-setup.ts replaces window with a plain object that has no event listeners.
for (const name of ['addEventListener', 'removeEventListener'] as const) {
  if (typeof (globalThis.window as any)[name] !== 'function') (globalThis.window as any)[name] = () => {};
}

export async function settle() {
  for (let i = 0; i < 4; i++) {
    await tick();
    await new Promise((r) => setTimeout(r, 0));
  }
}

export const button = (c: HTMLElement, label: string) =>
  Array.from(c.querySelectorAll('button')).find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;

export async function press(c: HTMLElement, label: string) {
  const found = button(c, label);
  if (!found) throw new Error(`No button "${label}" in: ${c.textContent}`);
  await fireEvent.click(found);
  await settle();
}

export const byId = <T extends HTMLElement>(c: HTMLElement, id: string) => c.querySelector(`[data-testid="${id}"]`) as T | null;

export async function chooseProvider(c: HTMLElement, id: string) {
  const picker = byId<HTMLSelectElement>(c, 'connect-provider');
  if (!picker) throw new Error(`No provider picker in: ${c.textContent}`);
  await fireEvent.change(picker, { target: { value: id } });
  await settle();
}

/** Puts text in the key field and presses Enter. The text is a plain word, never key-shaped. */
export async function enterKey(c: HTMLElement, text = 'placeholder') {
  const field = byId<HTMLInputElement>(c, 'connect-key')!;
  await fireEvent.input(field, { target: { value: text } });
  await fireEvent.keyDown(field, { key: 'Enter' });
  await settle();
}

export async function pickModel(c: HTMLElement, id: string) {
  await fireEvent.focus(byId(c, 'connect-model')!);
  await tick();
  await fireEvent.mouseDown(byId(c, `model-option-${id}`)!);
  await settle();
}
