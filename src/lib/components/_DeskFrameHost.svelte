<!-- Test-only host for DeskFrame.test.ts (not used by production code): gives the frame a body to hold. -->
<script lang="ts">
  import DeskFrame from './DeskFrame.svelte';
  interface Props {
    pageKey: string;
    scroll?: 'self' | 'frame';
    band?: boolean;
    text?: string;
  }
  let { pageKey, scroll = 'frame', band = false, text = '' }: Props = $props();
</script>

<DeskFrame {pageKey} {scroll} {band}>
  <div>page content {pageKey} {text}</div>
</DeskFrame>
