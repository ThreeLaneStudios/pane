<script lang="ts" module>
  /** One row of the list. `color` is the dot; `disabled` rows are shown but cannot be chosen. */
  export interface GroupedOption {
    id: string;
    label: string;
    color?: string | null;
    disabled?: boolean;
  }
  /** A heading and the rows under it. */
  export interface GroupedOptionGroup {
    name: string;
    color: string | null;
    options: GroupedOption[];
  }
</script>

<script lang="ts">
  /**
   * GroupedSearchSelect.svelte: #913 and #914 (part of #799), spec
   * `docs/spec/home-views.md` §42.8.
   *
   * STUB: renders nothing. The real component lands in the extraction commit.
   */
  interface Props {
    leading?: GroupedOption[];
    groups?: GroupedOptionGroup[];
    selectedId?: string | null;
    selectedLabel?: string;
    selectedColor?: string | null;
    query?: string;
    open?: boolean;
    onChoose: (id: string) => void;
    ariaLabel: string;
    placeholder?: string;
    testId?: string;
    listTestId?: string;
    emptyText?: (query: string) => string;
    alwaysOpen?: boolean;
  }

  let { onChoose, ariaLabel }: Props = $props();
  void onChoose;
  void ariaLabel;
</script>
