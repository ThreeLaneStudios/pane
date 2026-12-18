<script lang="ts">
  // #916 (part of #799), spec `docs/spec/home-views.md` §42.5. Stub.
  interface Props {
    loadFailed?: boolean;
  }

  let { loadFailed = false }: Props = $props();
</script>

<div class="desk-note" data-load-failed={loadFailed ? 'true' : undefined}></div>
