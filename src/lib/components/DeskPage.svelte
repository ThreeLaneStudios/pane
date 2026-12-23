<script lang="ts">
  /**
   * DeskPage: #1221 (part of #799), spec `docs/spec/home-views.md` §42.3. The one thing that sizes
   * a centred Desk page (the due list, Jobs, Trash, the search results).
   *
   * Its box is a CSS size container as wide as the Desk, and its column is the Desk less a side on
   * each edge, up to `--page-max-width`, centred, at the top. The `--page-*` tokens in `app.css` are
   * written in container units, so the sides, the space above, and the text grow with the Desk. CSS
   * only: no breakpoints and no script.
   *
   * Never wrap a dialog, menu, or popover in it, and never put it on the Desk frame or its body: a
   * size container can trap a fixed or absolute child.
   */
  import type { Snippet } from 'svelte';

  interface Props {
    children: Snippet;
    /** This column sits under another of the same page: a group's gap above it, not the page's. */
    continues?: boolean;
    /** Another column of the same page sits under this one: no space below it. */
    followed?: boolean;
  }

  let { children, continues = false, followed = false }: Props = $props();
</script>

<div class="desk-page">
  <div
    class="desk-page__column"
    class:desk-page__column--continues={continues}
    class:desk-page__column--followed={followed}
    data-testid="desk-page-column"
  >
    {@render children()}
  </div>
</div>

<style>
  .desk-page {
    container-type: inline-size;
    flex: none;
    width: 100%;
    min-width: 0;
  }

  .desk-page__column {
    box-sizing: border-box;
    width: min(var(--page-max-width), calc(100% - 2 * var(--page-pad-x)));
    min-width: 0;
    margin-inline: auto;
    padding-block: var(--page-pad-top);
  }

  .desk-page__column--continues {
    padding-top: var(--page-gap);
  }

  .desk-page__column--followed {
    padding-bottom: 0;
  }
</style>
