// Tracks the current editor's in-flight saves.
// noteService awaits this instead of the heuristic 100ms timeout, and a board
// that is about to read its cards awaits it through `whenEditorSaved` (#1123).
export let editorSavePromise: Promise<void> = Promise.resolve();
export function setEditorSavePromise(p: Promise<void>) { editorSavePromise = p; }

/**
 * #1123: registers a save the Editor has started. The shared promise becomes
 * "the earlier saves and this one", so a second save never drops an earlier
 * unfinished one (`setEditorSavePromise` replaces). The shared promise always
 * resolves, even when the save fails: the wait ends, and the save's own caller
 * still sees the failure through the promise handed back. There is no timer;
 * the save settling is the event.
 */
export function trackEditorSave<T>(save: Promise<T>): Promise<T> {
  const settled = save.then(() => undefined, () => undefined);
  editorSavePromise = Promise.all([editorSavePromise, settled]).then(() => undefined);
  return save;
}

/** #1123: resolves once every save tracked so far has settled. Reads the promise when called. */
export function whenEditorSaved(): Promise<void> {
  return editorSavePromise;
}
