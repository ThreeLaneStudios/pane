// Test-only helper, not used by production code. #1139 PR 2.
//
// The Desk's header band is part of the frame, not of a page, so a page mounted
// on its own in a test has no band. This mounts the real DeskHeader beside it,
// in its own target, so the page's registered handlers are reached through the
// real band buttons (the same path a click takes in the app).
import { render } from '@testing-library/svelte/svelte5';
import DeskHeader from './DeskHeader.svelte';

export function mountBand(): { band: HTMLElement; unmount: () => void } {
  const target = document.createElement('div');
  target.setAttribute('data-test-band-host', '');
  document.body.appendChild(target);
  const result = render(DeskHeader as any, { target, props: {} });
  return {
    band: target,
    unmount: () => {
      result.unmount();
      target.remove();
    },
  };
}

/** A band button by its test id. */
export function bandButton(name: 'board' | 'new-sheet' | 'new-note' | 'settings' | 'caret'): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>(`[data-testid="desk-band-${name}"]`);
}
