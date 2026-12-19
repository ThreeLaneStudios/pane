/**
 * responsiveLayout.ts: #3182 C64, narrowed by #925.
 *
 * `+page.svelte`'s "Responsive breakpoints" `$effect` computes the width
 * bands for the left menu (wide / medium `<1200` / narrow `<900`) and writes
 * `$sidebarCollapsed`/`autoCollapsed` from them. A pure function of (width,
 * current state), so it is jsdom-testable.
 *
 * `autoCollapsed` records ONLY "this breakpoint handler forced the menu
 * closed", never "the user chose this". This function never resets it on its
 * own; it only sets it true (when it forces a close) or consumes and clears it
 * (when it restores on widen).
 *
 * The chat is not here any more (#925): its fold is derived each pass from the
 * user's intent and the room (`chatLayout.ts`), so it needs no breakpoint and
 * no flag.
 */

export interface ResponsiveLayoutState {
  sidebarCollapsed: boolean;
  autoCollapsed: boolean;
}

export function deriveResponsiveState(
  width: number,
  state: ResponsiveLayoutState,
): ResponsiveLayoutState {
  const { sidebarCollapsed, autoCollapsed } = state;

  if (width < 1200) {
    // Narrow and medium: the menu collapses and the collapse is marked as forced.
    return { sidebarCollapsed: true, autoCollapsed: true };
  }

  // Wide: restore ONLY what was auto-collapsed. A manual collapse that
  // happened while already wide never set `autoCollapsed`, so it is never
  // force-reopened here.
  return {
    sidebarCollapsed: autoCollapsed ? false : sidebarCollapsed,
    autoCollapsed: autoCollapsed ? false : autoCollapsed,
  };
}
