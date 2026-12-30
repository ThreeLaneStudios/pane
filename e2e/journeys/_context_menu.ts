// #1409: the runner's right-click primitive (docs/spec/testing.md §25.13).
//
// `tauri-plugin-playwright` 0.4.1 has no right-click: its `dispatchEvent`
// builds a plain `Event` with no position, and `mouse.click` with the right
// button never fires `contextmenu`. This sends the event the app listens for,
// with the pointer position just above the element's lower edge, at its centre
// x, so the menu opens just under what was clicked and does not cover it. It is
// one synchronous event, not a wait or a retry.
//
// The runner does not record what `evaluate` touches, so a step that opens a
// menu must find the menu itself in its `check`.

/** The one capability this module needs from a `TauriPage`, the same shape
 * `_fill.ts` and `_file_attach.ts` declare. */
export type EvaluatablePage = {
  evaluate: <T>(script: string) => Promise<T>;
};

export const CONTEXT_MENU_TARGET_MISSING_MARKER = 'CONTEXT_MENU_TARGET_MISSING';
export const CONTEXT_MENU_TARGET_AMBIGUOUS_MARKER = 'CONTEXT_MENU_TARGET_AMBIGUOUS';

/**
 * Right-clicks the one element matching `selector`, and `text` when given (the
 * element's whole text, trimmed). Throws by name on zero or two or more
 * matches.
 */
export async function openContextMenu(page: EvaluatablePage, selector: string, text?: string): Promise<void> {
  const sel = JSON.stringify(selector);
  const want = text === undefined ? 'null' : JSON.stringify(text);
  const named = JSON.stringify(text === undefined ? selector : `${selector} with text "${text}"`);
  await page.evaluate<null>(`(() => {
    const found = Array.from(document.querySelectorAll(${sel}))
      .filter((el) => ${want} === null || (el.textContent || '').trim() === ${want});
    if (found.length === 0) {
      throw new Error('${CONTEXT_MENU_TARGET_MISSING_MARKER}: no element matched ' + ${named});
    }
    if (found.length > 1) {
      throw new Error('${CONTEXT_MENU_TARGET_AMBIGUOUS_MARKER}: ' + found.length + ' elements matched ' + ${named});
    }
    const r = found[0].getBoundingClientRect();
    found[0].dispatchEvent(new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: r.left + r.width / 2,
      clientY: r.top + r.height - 1,
    }));
    return null;
  })()`);
}
