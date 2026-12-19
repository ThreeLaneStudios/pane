/**
 * responsiveLayout.test.ts: #3182 C64, narrowed by #925.
 *
 * Pure function, no DOM. Since #925 this covers the left menu only: the
 * chat's fold is no longer a breakpoint state machine. It is derived each
 * pass from the user's intent and the room (`chatLayout.ts`), so the chat's
 * restore on widen is proven by `chatLayout.test.ts` ("widening after
 * narrowing gives the desired width back") and the real-engine #925 resize
 * test in `tests/e2e/c65-sidebar-overlay-visual.spec.ts`.
 */
import { describe, it, expect } from 'vitest';
import { deriveResponsiveState, type ResponsiveLayoutState } from './responsiveLayout';

describe('#3182 C64 deriveResponsiveState (the left menu)', () => {
  it('#925: the state is the left menu only; the chat is not a breakpoint state any more', () => {
    const next = deriveResponsiveState(800, { sidebarCollapsed: false, autoCollapsed: false });
    expect(Object.keys(next).sort()).toEqual(['autoCollapsed', 'sidebarCollapsed']);
  });

  it('sidebar-only parity: the autoCollapsed restore still works exactly as before (regression guard)', () => {
    let state: ResponsiveLayoutState = { sidebarCollapsed: false, autoCollapsed: false };
    state = deriveResponsiveState(800, state);
    expect(state.sidebarCollapsed).toBe(true);
    expect(state.autoCollapsed).toBe(true);
    state = deriveResponsiveState(1400, state);
    expect(state.sidebarCollapsed).toBe(false);
    expect(state.autoCollapsed).toBe(false);
  });

  it('narrow, then medium, then wide: the menu collapses, stays collapsed, and is restored', () => {
    let state: ResponsiveLayoutState = { sidebarCollapsed: false, autoCollapsed: false };
    state = deriveResponsiveState(800, state);
    expect(state).toEqual({ sidebarCollapsed: true, autoCollapsed: true });
    state = deriveResponsiveState(1000, state);
    expect(state).toEqual({ sidebarCollapsed: true, autoCollapsed: true });
    state = deriveResponsiveState(1400, state);
    expect(state).toEqual({ sidebarCollapsed: false, autoCollapsed: false });
  });

  it('a menu collapsed by hand while wide is never reopened by a wide resize', () => {
    const next = deriveResponsiveState(1400, { sidebarCollapsed: true, autoCollapsed: false });
    expect(next).toEqual({ sidebarCollapsed: true, autoCollapsed: false });
  });
});
