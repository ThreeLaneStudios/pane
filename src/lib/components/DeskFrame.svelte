<script lang="ts">
  /**
   * DeskFrame: #1139 PR 2 (part of #799, #1130), spec `docs/spec/home-views.md` §42.3.
   *
   * The Desk is one fixed frame, like a device screen. Its edges and its header
   * band never move, resize, or flash when the page inside it changes. The frame
   * is mounted once by CanvasRenderer and is never keyed or remounted.
   *
   * The scroll rule (#1130), one rule and no list of pages: the body is mounted
   * under a key made from the page's identity (`pageKey`). A new key builds a new
   * scroll box, so a new page starts at the top by construction, with no effect,
   * no timer, and no reliance on a placeholder painting. The same key keeps its
   * place. A page that scrolls itself (the board, a note, All Tasks, Trash) asks
   * for `scroll="self"`, and the body then never has room to scroll.
   *
   * The arrival (#1139 PR 4, spec §42.3): when the key changes the new body carries `desk-arrive`
   * (app.css: slide in and fade in, from tokens). Arrival only: the old body is unmounted at once, so
   * two pages are never on the Desk together and there is no exit to wait for. The first page the
   * frame draws does not arrive, nor does Home to a page or back (that is the frame opening or
   * leaving, below), and the same page drawing again keeps its body, so it does not replay. The
   * band and the body never animate for an opening or a closing: only the frame does.
   *
   * The opening and the closing (#925 Piece B, spec §42.3): the page runs the phase machine and
   * passes it as `motion`. `opening` and `leaving` put `desk-opening` and `desk-leaving` on the
   * frame itself; app.css holds every number. The frame is never keyed or remounted for it.
   *
   * No stacking context here (no z-index, transform, opacity, or filter on the
   * frame or its body), so a popover inside the Desk compares directly against
   * the chat panel and paints above it (see DeskNote's old note on this).
   */
  import type { Snippet } from 'svelte';
  import DeskHeader from './DeskHeader.svelte';

  interface Props {
    /** The page's identity. A new value is a new page: a new body that starts at the top. */
    pageKey: string;
    /** `self`: the page scrolls inside itself. `frame`: the body scrolls. */
    scroll?: 'self' | 'frame';
    /** Draw the header band (a page that shows something from a project). */
    band?: boolean;
    /** Nothing is on the Desk (Home). Going to or from it is the Desk opening or closing (#925), not a change of content. */
    empty?: boolean;
    /** The Desk's phase (the page's `deskMotion` machine). `opening` and `leaving` play the frame's motion. */
    motion?: 'closed' | 'opening' | 'open' | 'leaving';
    children: Snippet;
  }

  let { pageKey, scroll = 'frame', band = false, empty = false, motion = 'open', children }: Props = $props();

  // What the frame last drew. A key that differs from it, with something on the Desk before and after,
  // is a change of content. The first key is not, and neither is Home (empty) to a page or back: that is
  // the Desk opening or closing, which the frame plays. Plain (not reactive) on purpose: it is read once
  // per body, when the body mounts, by the action below; no derived value writes it (#1145 finding 2).
  let drawn: { key: string; empty: boolean } | null = null;

  /** Runs once when a new body mounts: the body carries `desk-arrive` if the content changed, and the frame remembers what it drew. */
  function arrival(node: HTMLElement, now: { key: string; empty: boolean }) {
    const changed = drawn !== null && drawn.key !== now.key && !drawn.empty && !now.empty;
    drawn = { key: now.key, empty: now.empty };
    if (changed) node.classList.add('desk-arrive');
  }
</script>

<div
  class="desk-frame"
  class:desk-opening={motion === 'opening'}
  class:desk-leaving={motion === 'leaving'}
  data-testid="desk-frame"
>
  {#if band}
    <DeskHeader />
  {/if}
  {#key pageKey}
    <div
      class="desk-frame__body"
      class:desk-frame__body--self={scroll === 'self'}
      use:arrival={{ key: pageKey, empty }}
      data-testid="desk-frame-body"
    >
      {@render children()}
    </div>
  {/key}
</div>

<style>
  .desk-frame {
    flex: 1;
    min-height: 0;
    min-width: 0;
    display: flex;
    flex-direction: column;
    position: relative;
    overflow: hidden;
    background: var(--desk-frame-bg);
    border: 1px solid var(--desk-frame-border);
    border-radius: var(--desk-frame-radius);
    box-shadow: var(--desk-frame-shadow);
  }

  .desk-frame__body {
    flex: 1;
    min-height: 0;
    min-width: 0;
    overflow: auto;
  }

  .desk-frame__body--self {
    overflow: hidden;
  }
</style>
