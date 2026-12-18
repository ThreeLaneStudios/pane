// Tracks the current editor's in-flight saves.
// noteService awaits this instead of the heuristic 100ms timeout, and a board
// that is about to read its cards awaits it through `whenEditorSaved`.
export let editorSavePromise: Promise<void> = Promise.resolve();
export function setEditorSavePromise(p: Promise<void>) { editorSavePromise = p; }

// #1123 stub: neutral bodies, replaced in the build commit.
export function trackEditorSave<T>(p: Promise<T>): Promise<T> { return p; }
export function whenEditorSaved(): Promise<void> { return Promise.resolve(); }
