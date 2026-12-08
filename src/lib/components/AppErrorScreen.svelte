<script lang="ts">
  // #756 A1: the fallback for the app-level error boundary in
  // +layout.svelte. It must never throw: no stores, no async, no i18n,
  // no imports that can fail. Plain English only.
  let { error }: { error: unknown } = $props();

  // Message text only, never a stack (stacks hold file paths). Capped so
  // a huge message cannot fill the screen. Wrapped so a hostile error
  // object (a throwing getter or toString) cannot make the fallback throw.
  function safeMessage(e: unknown): string {
    try {
      const raw = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
      const text = String(raw ?? '').trim();
      return text.length > 200 ? text.slice(0, 200) + '...' : text;
    } catch {
      return '';
    }
  }

  const message = $derived(safeMessage(error));

  function reload() {
    window.location.reload();
  }
</script>

<div class="app-error-screen" role="alert">
  <h1>Something went wrong</h1>
  <p>Pane could not draw this screen.</p>
  <button type="button" onclick={reload}>Reload</button>
  {#if message}
    <small>{message}</small>
  {/if}
</div>

<style>
  .app-error-screen {
    position: fixed;
    inset: 0;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 12px;
    padding: 24px;
    text-align: center;
    background: #1e1e1e;
    color: #f0f0f0;
    font-family: system-ui, sans-serif;
    z-index: 20000;
  }
  h1 {
    margin: 0;
    font-size: 20px;
    font-weight: 600;
  }
  p {
    margin: 0;
    font-size: 14px;
  }
  button {
    padding: 8px 20px;
    font-size: 14px;
    border: 1px solid #888;
    border-radius: 6px;
    background: #333;
    color: inherit;
    cursor: pointer;
  }
  small {
    max-width: 480px;
    font-size: 11px;
    opacity: 0.7;
    word-break: break-word;
  }
</style>
