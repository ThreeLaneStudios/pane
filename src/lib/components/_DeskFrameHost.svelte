<!-- Test-only host for DeskFrame.test.ts (not used by production code): gives the frame a body to hold. -->
<script lang="ts">
  import DeskFrame from './DeskFrame.svelte';
  interface Props {
    pageKey: string;
    scroll?: 'self' | 'frame';
    band?: boolean;
    empty?: boolean;
    motion?: 'closed' | 'opening' | 'open' | 'leaving';
    text?: string;
  }
  let { pageKey, scroll = 'frame', band = false, empty = false, motion, text = '' }: Props = $props();
</script>

<DeskFrame {pageKey} {scroll} {band} {empty} {motion}>
  <div>page content {pageKey} {text}</div>
</DeskFrame>
