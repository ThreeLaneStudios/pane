// #1409: stub. Sends nothing yet.
export type EvaluatablePage = {
  evaluate: <T>(script: string) => Promise<T>;
};

export const CONTEXT_MENU_TARGET_MISSING_MARKER = 'CONTEXT_MENU_TARGET_MISSING';
export const CONTEXT_MENU_TARGET_AMBIGUOUS_MARKER = 'CONTEXT_MENU_TARGET_AMBIGUOUS';

export async function openContextMenu(
  _page: EvaluatablePage,
  _selector: string,
  _text?: string,
): Promise<void> {}
