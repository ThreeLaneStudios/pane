<script lang="ts">
  // #910: the board's folder tab row. Stub: renders nothing yet.
  import type { Project } from '$lib/types';

  interface Props {
    folders: Project[];
    allCount: number;
    counts: Map<string, number>;
    selectedId: string | null;
    onselect: (folderId: string | null) => void;
  }

  let { folders, allCount, counts, selectedId, onselect }: Props = $props();
  void folders; void allCount; void counts; void selectedId; void onselect;
</script>
