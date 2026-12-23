/**
 * chatLayout: #925 (part of #799), fixes #1108. Spec `docs/spec/home-views.md`
 * §42.11, ADR-0072 item 13.
 *
 * The one rule for how wide the chat is and whether it is folded. The page
 * calls it for the load, for every resize of the app (a ResizeObserver on
 * `.app`), for every drag step, for every divider key, and for the strip's
 * open, so there is no second clamp anywhere.
 *
 * Every number comes in as an input. The page reads them from the CSS tokens
 * in `src/app.css` (`readChatTokens`), and the minimums there are the measured
 * needs of the real boxes (the composer row for the chat; the band, the folder
 * tab row, and a note's title row and pills for the Desk), proven in the real
 * engine by the "#925 the minimum widths ..." test in
 * `tests/e2e/c65-sidebar-overlay-visual.spec.ts`.
 *
 * The rule:
 *  1. A desired width that is not a finite number, or is below the chat's
 *     minimum, is the default width. It is never written back.
 *  2. width = min(desired, half the app (`maxShare`, #1223), available - divider - deskMin).
 *  3. The chat is folded when the user's intent is closed (`open` false) or
 *     when that width is below the chat's minimum (no room; `noRoom`).
 *  4. The saved width is never rewritten by this rule. The page writes it only
 *     at the end of a drag or a divider key that left the chat open.
 *  5. Fold is derived each pass, never stored: widening the window restores the
 *     chat by arithmetic, with no flag to fall out of step.
 */

export type ChatSideValue = 'left' | 'right';

export interface ChatLayoutInput {
  /** The app's whole width. The chat's widest is a share of it. */
  appWidth: number;
  /** The app's width less the menu rail's target width. */
  available: number;
  /** The width the user asked for (the saved width, or the width being dragged). */
  desired: unknown;
  /** The user's intent: open or folded (`chatSidebarOpen`). */
  open: boolean;
  chatMin: number;
  /** The Desk column's minimum: the frame's minimum plus its gap on both sides. */
  deskMin: number;
  divider: number;
  /** The widest the chat may be, as a share of `appWidth` (0.5 is half). */
  maxShare: number;
  defaultWidth: number;
}

export interface ChatLayout {
  /** The chat's width when open. */
  width: number;
  folded: boolean;
  /** There is no room for the chat at its minimum beside the Desk at its minimum. */
  noRoom: boolean;
  /** The widest the chat can be now (the divider's maximum). */
  room: number;
}

export function resolveChatLayout(i: ChatLayoutInput): ChatLayout {
  const usable = typeof i.desired === 'number' && Number.isFinite(i.desired) && i.desired >= i.chatMin;
  const want = usable ? (i.desired as number) : i.defaultWidth;
  const space = i.available - i.divider - i.deskMin;
  const max = Math.floor(i.appWidth * i.maxShare);
  const width = Math.min(want, max, space);
  const noRoom = width < i.chatMin;
  return {
    width: Math.max(0, width),
    folded: !i.open || noRoom,
    noRoom,
    room: Math.max(0, Math.min(max, space)),
  };
}

/** The chat's raw width during a drag. Moving toward the Desk grows the chat, on either side. */
export function dragChatWidth(d: { startWidth: number; startX: number; x: number; side: ChatSideValue }): number {
  const sign = d.side === 'right' ? -1 : 1;
  return d.startWidth + sign * (d.x - d.startX);
}

/**
 * What a raw dragged width asks for: below the minimum it snaps shut (no half
 * state) and the saved width is kept; at or above it, open at that width.
 */
export function dragIntent(raw: number, chatMin: number, saved: number): { desired: number; open: boolean } {
  return raw >= chatMin ? { desired: raw, open: true } : { desired: saved, open: false };
}

/**
 * The divider's keys, as a window splitter: the arrow toward the Desk grows the
 * chat by one step and the other shrinks it (below the minimum it folds);
 * growing from folded opens at the saved width; Enter folds and unfolds.
 * Returns null for any other key.
 */
export function keyIntent(k: {
  key: string;
  side: ChatSideValue;
  width: number;
  folded: boolean;
  step: number;
  chatMin: number;
  saved: number;
}): { desired: number; open: boolean } | null {
  if (k.key === 'Enter') return { desired: k.saved, open: k.folded };
  if (k.key !== 'ArrowLeft' && k.key !== 'ArrowRight') return null;
  const grow = (k.key === 'ArrowRight') === (k.side === 'left');
  if (k.folded) return grow ? { desired: k.saved, open: true } : { desired: k.saved, open: false };
  return dragIntent(k.width + (grow ? k.step : -k.step), k.chatMin, k.saved);
}

export interface ChatTokens {
  chatMin: number;
  /** A share of the app's width, not a length. */
  maxShare: number;
  defaultWidth: number;
  /** The Desk column's minimum: `--desk-min-width` (the frame) plus `--desk-frame-gap` on both sides. */
  deskMin: number;
  divider: number;
  keyStep: number;
  strip: number;
  /** The menu rail's target width (`--sidebar-rail-width`, wider while the menu is pinned). */
  rail: number;
}

/** Reads the layout tokens as `el` resolves them. A missing token is an error, never a guess. */
export function readChatTokens(el: Element): ChatTokens {
  const cs = getComputedStyle(el);
  const px = (name: string) => {
    const v = parseFloat(cs.getPropertyValue(name));
    if (!Number.isFinite(v)) throw new Error(`[CHAT-LAYOUT] The CSS token ${name} is missing or not a number`);
    return v;
  };
  return {
    chatMin: px('--chat-min-width'),
    maxShare: px('--chat-max-share'),
    defaultWidth: px('--chat-default-width'),
    deskMin: px('--desk-min-width') + 2 * px('--desk-frame-gap'),
    divider: px('--divider-width'),
    keyStep: px('--divider-key-step'),
    strip: px('--chat-strip-width'),
    rail: px('--sidebar-rail-width'),
  };
}
