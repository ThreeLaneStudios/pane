/**
 * PromptDialog.error.test.ts: #912 (part of #799). The dialog gains an error
 * line under the field (`error`, set by the caller after a failed attempt) and
 * a live check (`errorFor`, evaluated on every keystroke). Confirm is off while
 * either has text. Callers that pass neither are unchanged (PromptDialog.test.ts).
 */
import { describe, it, expect, vi } from 'vitest';
import { render, fireEvent, screen } from '@testing-library/svelte/svelte5';
import PromptDialog from './PromptDialog.svelte';

(globalThis.window as any).addEventListener = () => {};
(globalThis.window as any).removeEventListener = () => {};

function alertEl(): HTMLElement {
  const el = screen.queryByRole('alert');
  expect(el, 'the error line').not.toBeNull();
  return el as HTMLElement;
}

function mount(props: Record<string, unknown> = {}) {
  const onConfirm = vi.fn();
  const onCancel = vi.fn();
  const result = render(PromptDialog, {
    props: { title: 'New folder', confirmLabel: 'Create', onConfirm, onCancel, ...props },
  });
  const input = () => screen.getByRole('textbox') as HTMLInputElement;
  const confirm = () => screen.getByRole('button', { name: 'Create' }) as HTMLButtonElement;
  return { ...result, onConfirm, onCancel, input, confirm };
}

describe('PromptDialog error line (#912)', () => {
  it('error shows under the field with role alert, and Confirm is off while it shows', async () => {
    const { input, confirm, rerender } = mount();
    await fireEvent.input(input(), { target: { value: 'Beta' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(confirm().disabled).toBe(false);
    await rerender({ error: 'Could not save the folder.' });
    const alert = alertEl();
    expect(alert.textContent).toBe('Could not save the folder.');
    expect(confirm().disabled).toBe(true);
    // The line sits after the field, before the buttons.
    expect(input().compareDocumentPosition(alert) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('a caller error goes away when the user edits the field, so they can try again', async () => {
    const { input, confirm, rerender } = mount();
    await fireEvent.input(input(), { target: { value: 'Beta' } });
    await rerender({ error: 'Could not save the folder.' });
    expect(alertEl()).toBeTruthy();
    await fireEvent.input(input(), { target: { value: 'Beta 2' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(confirm().disabled).toBe(false);
  });

  it('errorFor keeps Confirm off and shows its text, live', async () => {
    const errorFor = (v: string) => (v.trim().toLowerCase() === 'general' ? 'A folder named General exists.' : null);
    const { input, confirm, onConfirm } = mount({ errorFor });
    await fireEvent.input(input(), { target: { value: 'General' } });
    expect(alertEl().textContent).toBe('A folder named General exists.');
    expect(confirm().disabled).toBe(true);
    await fireEvent.keyDown(input(), { key: 'Enter' });
    expect(onConfirm).not.toHaveBeenCalled();
    await fireEvent.input(input(), { target: { value: 'Generals' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(confirm().disabled).toBe(false);
    await fireEvent.click(confirm());
    expect(onConfirm).toHaveBeenCalledWith('Generals');
  });

  it('errorFor is silent until the user has typed, but a blank field still has Confirm off', async () => {
    const errorFor = (v: string) => (v.trim() === '' ? 'Name cannot be empty.' : null);
    const { input, confirm } = mount({ errorFor });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(confirm().disabled).toBe(true);
    await fireEvent.input(input(), { target: { value: 'x' } });
    await fireEvent.input(input(), { target: { value: '' } });
    expect(alertEl().textContent).toBe('Name cannot be empty.');
    expect(confirm().disabled).toBe(true);
  });

  it('with neither prop the dialog is as before: no alert, Confirm follows the trimmed text', async () => {
    const { input, confirm } = mount();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(confirm().disabled).toBe(true);
    await fireEvent.input(input(), { target: { value: 'ok' } });
    expect(confirm().disabled).toBe(false);
  });
});
