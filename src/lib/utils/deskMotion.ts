/**
 * deskMotion: #925 Piece B (part of #799), spec `docs/spec/home-views.md` §42.3.
 *
 * The Desk's opening and closing is one phase machine, run by the page. The Desk is shown from
 * `opening` until `closed`, so it can play its motion out before it is hidden. A reversal (Home
 * while opening, a page while leaving) restarts the motion: the phase goes straight to the other
 * motion and settles from there, so it is never stuck hidden and never stuck visible.
 *
 *   closed  --show-->    opening   --settled--> open
 *   open    --home-->    leaving   --settled--> closed
 *   opening --home-->    leaving
 *   leaving --show-->    opening
 *
 * Every other pair leaves the phase as it is. Pure: no state between calls.
 */
export type DeskPhase = 'closed' | 'opening' | 'open' | 'leaving';

/** `show`: a page is wanted on the Desk. `home`: nothing is. `settled`: the frame has no animation running. */
export type DeskEvent = 'show' | 'home' | 'settled';

export function nextDeskPhase(phase: DeskPhase, event: DeskEvent): DeskPhase {
  switch (phase) {
    case 'closed':
      return event === 'show' ? 'opening' : phase;
    case 'opening':
      if (event === 'settled') return 'open';
      return event === 'home' ? 'leaving' : phase;
    case 'open':
      return event === 'home' ? 'leaving' : phase;
    case 'leaving':
      if (event === 'show') return 'opening';
      return event === 'settled' ? 'closed' : phase;
  }
}

/** The first page never animates open (spec §42.3): the Desk starts closed on Home and open anywhere else. */
export function initialDeskPhase(startsOnHome: boolean): DeskPhase {
  return startsOnHome ? 'closed' : 'open';
}
