// #470 Coverage PR 2 ("upload documents"): the first file-attach
// primitive this runner has ever had. Reed's scope audit (issue #470
// comment, `docs/audits/2026-12-01-scope-470-agent-setup.md` §3): "grep
// -rn 'setInputFiles|DataTransfer|type=\"file\"' e2e/ tests/e2e/ returns
// zero hits anywhere in this repo -- no journey, smoke test, or helper
// has ever attached a file." This module is the general function any
// journey can call to close that gap -- §25.13 rule 19.
//
// Same bar #547 held the generated image to, carried forward here: the
// artefact must arrive the way a user's would. No call into app state
// (`AgentCreateOverlay.svelte`'s own `uploadedFiles = [...]`), no Rust
// command bypassing the UI -- both functions below drive the app's OWN,
// UNMODIFIED handler by dispatching a real event at the real element,
// exactly as a user's drag-drop or native file-picker selection would.
//
// Two routes, matching the app's own two real paths
// (`AgentCreateOverlay.svelte`'s `handleDrop`/`handleFileInput`, both
// confirmed read directly from that file, both already wired to the
// same `uploadedFiles` state):
//
//   `attachFilesViaDrop` -- the primary route. Dispatches a real `drop`
//   event at the drop-zone element, carrying real `File` objects (built
//   from real bytes via the standard `File` constructor) on its
//   `dataTransfer.files`. `handleDrop` reads exactly that property
//   (`e.dataTransfer?.files`) and calls `file.text()` on each entry --
//   this primitive's only job is to make that read see real data.
//
//   `attachFilesViaInput` -- the fallback (§25.13 rule 19: "if the drop
//   doesn't work on the real webview, use the app's other real path").
//   Sets the hidden `<input type="file">`'s `.files` to the same real
//   `File` array and fires a real `change` event -- `handleFileInput`
//   reads `input.files` and calls `file.text()`, same as the drop route.
//
// Neither route constructs a native `DataTransfer`/`DragEvent`. Both are
// UNNECESSARY for what either handler actually reads: `handleDrop` only
// ever reads `e.dataTransfer.files` (confirmed directly in that
// function -- nothing else on a real `DataTransfer` is touched), so a
// plain object carrying a `files` array satisfies that read exactly as
// well as a real `DataTransfer` would. This also means the SAME script
// this module generates runs, unmodified, in every JS environment it's
// asked to run in -- the real WebKitGTK webview a journey drives in CI,
// AND the jsdom environment this file's own self-test runs under
// (`_file_attach.test.ts`) -- jsdom has never implemented
// `DataTransfer`/`DragEvent` (confirmed directly: `typeof
// window.DataTransfer === 'undefined'` under jsdom 24), so a primitive
// that needed either constructor could not be self-tested at all under
// this suite's existing jsdom convention (`_fill.test.ts`/
// `_image.test.ts`). Avoiding them is not a test-only shortcut -- it's
// what makes the real implementation testable by the same mechanism
// `_fill.ts`/`_image.ts` already use, with no second, test-only code
// path anywhere in this file.
//
// Setting `input.files` via `Object.defineProperty` rather than
// `input.files = [...]` is the standards-grounded reason the fallback
// works at all: a real `<input>`'s `files` IDL attribute has no setter
// of its own, but `Object.defineProperty` on the INSTANCE (not the
// prototype) is a plain, ordinary JS own-property override -- the same
// well-known technique used to drive file inputs in tests across every
// major browser engine, not a shortcut specific to this repo's bridge.
//
// What this module does NOT do, by design (the brief's hard stop): call
// into `AgentCreateOverlay.svelte`'s own state or any Tauri command. If
// dispatching the real event stopped producing the real effect on the
// real webview, that is a FINDING to report -- see
// `e2e/tests/file-attach.smoke.spec.ts`, the live proof this primitive
// is required to pass before any journey depends on it -- never a
// reason to shortcut around the app's own handler, and never a reason
// to add a behavior to the app that exists only for tests.

export type AttachableFile = { name: string; content: string; type?: string };

/** The one capability this module needs from a `TauriPage` -- same
 * narrowed shape `_fill.ts`/`_image.ts` already declare, so this file
 * never imports `@srsholmes/tauri-playwright` at runtime either. */
export type EvaluatablePage = {
  evaluate: <T>(script: string) => Promise<T>;
};

const DEFAULT_MIME = 'text/plain';

/**
 * The exact substring either function's "nothing to attach to" failure
 * carries -- named and exported so `_file_attach.test.ts` (and any
 * future caller) can assert on it directly, the same convention
 * `_fill.ts`'s `UNFILLABLE_ELEMENT_MARKER` already set.
 */
export const FILE_ATTACH_TARGET_MISSING_MARKER = 'FILE_ATTACH_TARGET_MISSING';

/**
 * One JS expression, shared by both functions below, building a plain
 * array of real `File` objects from `files` -- real bytes, the real
 * `File` constructor, nothing synthesized at the DataTransfer/FileList
 * level (see this file's header for why that's not needed, and why
 * avoiding it is what makes the self-test possible under jsdom).
 */
function filesArrayExpr(files: AttachableFile[]): string {
  const items = files.map(
    (f) =>
      `new File([${JSON.stringify(f.content)}], ${JSON.stringify(f.name)}, { type: ${JSON.stringify(
        f.type ?? DEFAULT_MIME,
      )} })`,
  );
  return `[${items.join(', ')}]`;
}

/**
 * The primary route: drops `files` onto the element `dropZoneExpr`
 * resolves to, through a real `drop` event carrying real `File` objects
 * on a duck-typed `dataTransfer` (see this file's header for exactly
 * what "real" means here and why a native `DataTransfer` isn't needed).
 * `dropZoneExpr` is a JS expression (evaluated inside the webview)
 * yielding the real element or `null` -- the same shape `_fill.ts`/
 * `_frame.ts` already use (e.g.
 * `document.querySelector(${JSON.stringify(selector)})`), so this always
 * resolves the exact element a journey step names, never a
 * reimplementation that could drift from it.
 */
export async function attachFilesViaDrop(
  page: EvaluatablePage,
  dropZoneExpr: string,
  files: AttachableFile[],
): Promise<void> {
  const script = `(() => {
    const el = ${dropZoneExpr};
    if (!el) {
      throw new Error('${FILE_ATTACH_TARGET_MISSING_MARKER}: no drop-zone element matched -- nothing to drop onto');
    }
    const fileObjs = ${filesArrayExpr(files)};
    const evt = new Event('drop', { bubbles: true, cancelable: true });
    // Duck-typed, not a real DataTransfer -- see this file's header.
    // \`handleDrop\` only ever reads \`.files\`; this satisfies that read
    // with real File objects, same as a real DataTransfer would.
    Object.defineProperty(evt, 'dataTransfer', {
      value: { files: fileObjs, items: { add() {} }, types: ['Files'] },
    });
    el.dispatchEvent(evt);
    return null;
  })()`;
  await page.evaluate<null>(script);
}

/**
 * The fallback route (§25.13 rule 19): sets `inputExpr`'s hidden
 * `<input type="file">` `.files` to `files` and fires a real `change`
 * event -- the app's OTHER real attachment path, used only when the
 * drop route above doesn't reach the handler on the real webview.
 */
export async function attachFilesViaInput(
  page: EvaluatablePage,
  inputExpr: string,
  files: AttachableFile[],
): Promise<void> {
  const script = `(() => {
    const el = ${inputExpr};
    if (!el) {
      throw new Error('${FILE_ATTACH_TARGET_MISSING_MARKER}: no file-input element matched -- nothing to set .files on');
    }
    const fileObjs = ${filesArrayExpr(files)};
    Object.defineProperty(el, 'files', { value: fileObjs, configurable: true });
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return null;
  })()`;
  await page.evaluate<null>(script);
}
