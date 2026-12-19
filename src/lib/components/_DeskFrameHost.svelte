<!-- Test-only host for DeskFrame.test.ts (not used by production code): gives the frame a body to hold. -->
<script lang="ts">
  import DeskFrame from './DeskFrame.svelte';
  interface Props {
    pageKey: string;
    scroll?: 'self' | 'frame';
    band?: boolean;
    empty?: boolean;
    text?: string;
  }
  let { pageKey, scroll = 'frame', band = false, empty = false, text = '' }: Props = $props();
</script>

<DeskFrame {pageKey} {scroll} {band} {empty}>
  <div>page content {pageKey} {text}</div>
</DeskFrame>
