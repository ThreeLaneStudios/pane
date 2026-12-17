/**
 * menuClamp: #912 (part of #799). The measured fit for a fixed-position menu:
 * a Svelte action that keeps the rendered box inside the window. It reads the
 * real box (never a guessed size or a width breakpoint) and uses the same
 * `clampMenuToViewport` as the card menu (#913).
 */
import { clampMenuToViewport, MENU_VIEWPORT_MARGIN } from '$lib/utils/moveTargets';

export interface MenuFitPoint {
  x: number;
  y: number;
}

/**
 * Positions `node` (a `position: fixed` box) at `point`, pulled in so the
 * whole box is inside the window. Measures after mount, when the box changes
 * size, and when the window resizes. A box taller than the room is capped (its
 * own `overflow-y` scrolls). With no measurable window it does nothing.
 */
export function fitMenuToWindow(node: HTMLElement, point: MenuFitPoint) {
  let current = point;
  const fit = () => {
    const vw = globalThis.innerWidth || document.documentElement.clientWidth;
    const vh = globalThis.innerHeight || document.documentElement.clientHeight;
    if (!(vw > 0 && vh > 0)) return;
    node.style.maxHeight = '';
    const rect = node.getBoundingClientRect();
    const clamp = clampMenuToViewport(
      { width: rect.width, height: rect.height },
      current,
      { width: vw, height: vh },
      MENU_VIEWPORT_MARGIN,
    );
    node.style.left = `${clamp.x}px`;
    node.style.top = `${clamp.y}px`;
    if (clamp.maxHeight !== null) node.style.maxHeight = `${clamp.maxHeight}px`;
  };
  fit();
  const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
  observer?.observe(node);
  globalThis.addEventListener('resize', fit);
  return {
    update(next: MenuFitPoint) {
      current = next;
      fit();
    },
    destroy() {
      observer?.disconnect();
      globalThis.removeEventListener('resize', fit);
    },
  };
}
