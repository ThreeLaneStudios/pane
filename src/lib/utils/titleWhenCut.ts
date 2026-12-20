/**
 * titleWhenCut: #1151 (part of #799). A Svelte action for a text box that ends in an ellipsis. While
 * the text is cut it sets the native `title` to the full text; when it fits it takes the attribute
 * away, so a name that fits never shows a tooltip. It re-checks after mount, when the text changes,
 * and whenever the box is resized.
 */

/** The rounding allowance: the same test the band's own c65 measurement uses for "cut" (`scrollWidth > clientWidth + 1`). */
const CUT_ALLOWANCE = 1;

/** True when the node's text is wider than its box, so the ellipsis is showing. */
export function isCut(node: HTMLElement): boolean {
  return node.scrollWidth > node.clientWidth + CUT_ALLOWANCE;
}

export function titleWhenCut(node: HTMLElement, text: string) {
  let current = text;
  const apply = () => {
    if (isCut(node)) node.setAttribute('title', current);
    else node.removeAttribute('title');
  };
  apply();
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(apply);
  observer?.observe(node);
  return {
    update(next: string) {
      current = next;
      apply();
    },
    destroy() {
      observer?.disconnect();
    },
  };
}
