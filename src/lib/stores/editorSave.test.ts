import { describe, it, expect, vi, beforeEach } from 'vitest';
import { editorSavePromise, setEditorSavePromise } from './editorSave';

/**
 * #1735 — Stale onDestroy Save Fix Tests
 *
 * Tests for the editorSave.ts store that coordinates save-promise handoff
 * between Editor.svelte (onDestroy) and noteService (selectNote / createNote).
 *
 * The key invariant: noteService must await the editor's in-flight save promise
 * before reading the note back from DB, to prevent reading stale content.
 *
 * E2E coverage for the fast-nav regression (type → navigate within 500ms →
 * content preserved) is deferred to #1723 (Tauri E2E harness).
 */

describe('editorSave store — #1735', () => {
  it('exports a resolved promise as initial state', async () => {
    // Module-level initial state should be immediately resolved
    await expect(editorSavePromise).resolves.toBeUndefined();
  });

  it('setEditorSavePromise updates the exported promise', async () => {
    let resolveFn!: () => void;
    const controlled = new Promise<void>(res => { resolveFn = res; });
    setEditorSavePromise(controlled);

    // Import the module fresh to read the mutated export
    // (direct reference to editorSavePromise captured at import time won't update)
    // We test the setter round-trip by verifying the import value is updated
    const mod = await import('./editorSave');
    const current = mod.editorSavePromise;

    let resolved = false;
    const check = current.then(() => { resolved = true; });

    // Not yet resolved
    await Promise.resolve(); // flush microtasks
    expect(resolved).toBe(false);

    resolveFn();
    await check;
    expect(resolved).toBe(true);
  });

  it('noteService race — selectNote waits for editorSavePromise', async () => {
    /**
     * Simulates the selectNote pattern introduced in the fix:
     *   activeNote.set(null);   <- triggers Editor unmount + onDestroy
     *   await editorSavePromise; <- waits for the onDestroy save
     *   await readNote(...)      <- reads AFTER save completes
     *
     * Here we verify the ordering guarantee with a controlled promise.
     */
    const callOrder: string[] = [];

    // Simulate a slow onDestroy save (like a Tauri IPC call)
    let resolveEditorSave!: () => void;
    const fakeEditorSave = new Promise<void>(res => { resolveEditorSave = res; });
    setEditorSavePromise(fakeEditorSave);

    const mod = await import('./editorSave');

    // Simulate selectNote waiting on the promise before reading
    const selectNoteSimulated = async () => {
      await mod.editorSavePromise;
      await Promise.resolve(); // DB flush buffer (20ms equivalent)
      callOrder.push('readNote');
    };

    // Start simulated selectNote
    const selectP = selectNoteSimulated();

    // Simulate onDestroy running its save
    callOrder.push('saveNote');
    resolveEditorSave(); // now the save "completes"

    await selectP;

    expect(callOrder).toEqual(['saveNote', 'readNote']);
  });
});

describe('trackEditorSave and whenEditorSaved (#1123)', () => {
  beforeEach(() => { setEditorSavePromise(Promise.resolve()); });

  /** True when the promise has not settled after the microtask queue drains. */
  async function isPending(p: Promise<unknown>): Promise<boolean> {
    let settled = false;
    p.then(() => { settled = true; }, () => { settled = true; });
    for (let i = 0; i < 20; i++) await Promise.resolve();
    return !settled;
  }
  function deferred() {
    let resolve!: () => void;
    let reject!: (e: unknown) => void;
    const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  }

  it('trackEditorSave keeps an earlier unfinished save: whenEditorSaved stays pending until both resolve', async () => {
    const { trackEditorSave, whenEditorSaved } = await import('./editorSave');
    const first = deferred();
    const second = deferred();
    trackEditorSave(first.promise);
    trackEditorSave(second.promise);

    const waiting = whenEditorSaved();
    second.resolve();
    expect(await isPending(waiting), 'the second save is done but the first is not').toBe(true);

    first.resolve();
    await waiting;
    expect(await isPending(whenEditorSaved())).toBe(false);
  });

  it('trackEditorSave hands the same promise back, and a rejected save still ends the wait', async () => {
    const { trackEditorSave, whenEditorSaved } = await import('./editorSave');
    const failing = deferred();
    const handedBack = trackEditorSave(failing.promise);
    expect(handedBack).toBe(failing.promise);

    const waiting = whenEditorSaved();
    expect(await isPending(waiting)).toBe(true);
    failing.reject(new Error('disk full'));
    await expect(handedBack).rejects.toThrow('disk full');
    await expect(waiting, 'the wait resolves, it does not throw').resolves.toBeUndefined();
  });

  it('whenEditorSaved reads the promise when called, not when imported', async () => {
    const { trackEditorSave, whenEditorSaved } = await import('./editorSave');
    const early = whenEditorSaved();
    await early;
    const late = deferred();
    trackEditorSave(late.promise);
    const waiting = whenEditorSaved();
    expect(await isPending(waiting), 'a save tracked after import is waited for').toBe(true);
    late.resolve();
    await waiting;
  });

  it('PIN: with nothing tracked, whenEditorSaved is already resolved', async () => {
    const { whenEditorSaved } = await import('./editorSave');
    expect(await isPending(whenEditorSaved())).toBe(false);
  });

  it('PIN: setEditorSavePromise still replaces the promise', async () => {
    const mod = await import('./editorSave');
    const replaced = deferred();
    mod.setEditorSavePromise(replaced.promise);
    expect(await isPending(mod.editorSavePromise)).toBe(true);
    mod.setEditorSavePromise(Promise.resolve());
    expect(await isPending(mod.editorSavePromise)).toBe(false);
    replaced.resolve();
  });
});

/**
 * Integration test notes (requires Svelte component mounting + TipTap):
 *
 * Test 1 — Fast-nav-within-debounce (THE critical test):
 *   - Mount Editor with content
 *   - Simulate keystroke → content changes
 *   - Within 500ms, destroy component
 *   - Assert api.saveNote was called with the NEW content, not the old content
 *   Requires: @testing-library/svelte + jsdom + TipTap event simulation
 *   Status: Deferred to #1723 (E2E harness)
 *
 * Test 2 — Normal debounce save regression:
 *   - Mount Editor with content
 *   - Simulate keystroke
 *   - Wait >500ms
 *   - Assert api.saveNote called with correct content
 *   Status: Deferred to #1723
 *
 * Test 3 — htmlToMarkdown per-keystroke cost:
 *   - Create a 10K+ word HTML string
 *   - Run htmlToMarkdown in a loop (100 iterations)
 *   - Assert average call time < 10ms
 *   Status: Can be added as a benchmark test once htmlToMarkdown is extractable
 */
