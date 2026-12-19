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
    children: Snippet;
  }

  let { pageKey, scroll = 'frame', band = false, children }: Props = $props();
</script>

<div class="desk-frame" data-testid="desk-frame">
  {#if band}
    <DeskHeader />
  {/if}
  {#key pageKey}
    <div
      class="desk-frame__body"
      class:desk-frame__body--self={scroll === 'self'}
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
