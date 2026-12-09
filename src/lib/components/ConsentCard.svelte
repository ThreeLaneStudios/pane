<!--
  ConsentCard.svelte — the consent card (§41.9, build PR 4c-2, #553).
  Red-first stub: draws nothing yet.
-->
<script lang="ts">
  interface Props {
    requestId: string;
  }

  let { requestId }: Props = $props();
  void requestId;
</script>
