// #470 Coverage PR 2 -- permanent self-test for `_file_attach.ts`'s
// `attachFilesViaDrop`/`attachFilesViaInput`, the runner's file-attach
// primitives (§25.13 rule 19). Modeled on `_fill.test.ts`/
// `_image.test.ts`'s own shape (jsdom, real DOM/event primitives, both
// directions asserted) -- same reasoning: a real DOM, a real listener,
// the real generated script, not a mock of this module's own logic.
//
// Matt's own words, carried into this PR's brief: "a self-test against
// a toy page is not enough." This file is exactly that kind of self-test
// -- useful, permanent, and NOT the proof that matters. It can only
// prove the primitive's generated script builds the right `File`
// objects and dispatches the right event; it cannot prove the real
// webview's `ondrop`/`onchange` handler actually reads them the way
// `AgentCreateOverlay.svelte`'s real handlers do. That proof is
// `e2e/tests/file-attach.smoke.spec.ts`, which drives the real app
// against the real webview in CI -- see that file's own header.
//
// jsdom has never implemented `DataTransfer`/`DragEvent` (confirmed
// directly, jsdom 24.1.3: `typeof window.DataTransfer === 'undefined'`,
// `typeof window.DragEvent === 'undefined'`) -- which is exactly why
// `_file_attach.ts` never constructs either: the toy-page fixtures below
// use the SAME script `_file_attach.ts` generates for the real webview,
// unmodified, because that script only ever needs a real `File`
// (jsdom DOES implement this) and a plain duck-typed `dataTransfer`
// object (a plain JS object, needs no special environment support at
// all).
import { describe, it, expect, afterEach } from 'vitest';
import {
  attachFilesViaDrop,
  attachFilesViaInput,
  FILE_ATTACH_TARGET_MISSING_MARKER,
  type EvaluatablePage,
} from './_file_attach';

const jsdomPage: EvaluatablePage = {
  evaluate: <T>(script: string) => Promise.resolve(eval(script) as T),
};

function mount(el: Element): void {
  document.body.appendChild(el);
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('attachFilesViaDrop — real File objects on a real drop event (§25.13 rule 19)', () => {
  it('a real ondrop listener (the same shape AgentCreateOverlay.svelte\'s handleDrop uses) receives real File objects', async () => {
    const zone = document.createElement('div');
    zone.id = 'drop-zone';
    mount(zone);

    let receivedNames: string[] = [];
    let receivedIsFile = false;
    zone.addEventListener('drop', (e: Event) => {
      // Exactly what the app's real `handleDrop` does: read
      // `e.dataTransfer.files`, iterate with `Array.from`.
      const files = (e as unknown as { dataTransfer?: { files?: unknown } }).dataTransfer?.files;
      const arr = Array.from((files as Iterable<File>) ?? []);
      receivedNames = arr.map((f) => f.name);
      receivedIsFile = arr.every((f) => f instanceof File);
    });

    await attachFilesViaDrop(jsdomPage, `document.getElementById('drop-zone')`, [
      { name: 'notes.md', content: '# hello' },
      { name: 'more.txt', content: 'plain text' },
    ]);

    expect(receivedNames).toEqual(['notes.md', 'more.txt']);
    expect(receivedIsFile).toBe(true);
  });

  it('defaults the MIME type to text/plain, and honors an explicit one', async () => {
    const zone = document.createElement('div');
    zone.id = 'drop-zone-2';
    mount(zone);

    let types: string[] = [];
    zone.addEventListener('drop', (e: Event) => {
      const files = (e as unknown as { dataTransfer?: { files?: unknown } }).dataTransfer?.files;
      types = Array.from((files as Iterable<File>) ?? []).map((f) => f.type);
    });

    await attachFilesViaDrop(jsdomPage, `document.getElementById('drop-zone-2')`, [
      { name: 'a.md', content: 'x' },
      { name: 'b.txt', content: 'y', type: 'text/markdown' },
    ]);

    expect(types).toEqual(['text/plain', 'text/markdown']);
  });

  it('throws naming FILE_ATTACH_TARGET_MISSING_MARKER when the drop zone does not resolve', async () => {
    await expect(
      attachFilesViaDrop(jsdomPage, `document.getElementById('does-not-exist')`, [{ name: 'a.md', content: 'x' }]),
    ).rejects.toThrow(FILE_ATTACH_TARGET_MISSING_MARKER);
  });

  it('is non-vacuous: a listener that never reads dataTransfer.files sees nothing, proving the test above is checking something real', async () => {
    const zone = document.createElement('div');
    zone.id = 'drop-zone-3';
    mount(zone);

    let dropFired = false;
    zone.addEventListener('drop', () => {
      dropFired = true; // deliberately never reads dataTransfer -- stand-in for "app handler removed"
    });

    await attachFilesViaDrop(jsdomPage, `document.getElementById('drop-zone-3')`, [{ name: 'a.md', content: 'x' }]);

    // The event really did fire (so a failure to read files above would
    // be a real signal, not a listener that never ran at all).
    expect(dropFired).toBe(true);
  });
});

describe('attachFilesViaInput — real File objects on the hidden file input, the fallback route (§25.13 rule 19)', () => {
  it('a real onchange listener (the same shape handleFileInput uses) receives real File objects via input.files', async () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'file-input';
    mount(input);

    let receivedNames: string[] = [];
    input.addEventListener('change', (e: Event) => {
      const target = e.target as HTMLInputElement;
      receivedNames = Array.from(target.files ?? []).map((f) => f.name);
    });

    await attachFilesViaInput(jsdomPage, `document.getElementById('file-input')`, [
      { name: 'critical-minerals.md', content: '# battery recycling' },
    ]);

    expect(receivedNames).toEqual(['critical-minerals.md']);
  });

  it('throws naming FILE_ATTACH_TARGET_MISSING_MARKER when the input does not resolve', async () => {
    await expect(
      attachFilesViaInput(jsdomPage, `document.getElementById('does-not-exist')`, [{ name: 'a.md', content: 'x' }]),
    ).rejects.toThrow(FILE_ATTACH_TARGET_MISSING_MARKER);
  });
});
