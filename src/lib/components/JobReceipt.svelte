<!--
  JobReceipt.svelte: the short receipt for a job's report row (#810 PR 2,
  spec 36.8.1). ChatPanel mounts it only for a row that `get_job_receipts`
  returned fields for. Everything is drawn as text from those fields and the
  helpers in `jobReceipt.ts`; the reply is never rendered as markdown or HTML.
-->
<script lang="ts">
  import { get } from 'svelte/store';
  import * as api from '$lib/api';
  import type { JobReceiptFields } from '$lib/api';
  import type { Session } from '$lib/types';
  import { openSessionInChat } from '$lib/services/openInChat';
  import { activeChatThreadId } from '$lib/stores/app';
  import { recordJobSessionEntry } from '$lib/services/jobSessionBack';
  import { canOpenSession, receiptAnchor, receiptJobName, receiptLine, receiptStatusWord } from '$lib/jobReceipt';

  interface Props {
    fields: JobReceiptFields;
    /** The row's stored content: the attribution line and the full reply. */
    content: string;
    timeText: string;
  }
  let { fields, content, timeText }: Props = $props();

  let line = $derived(receiptLine(fields.job_run_outcome, fields.needs_ok || fields.blocked, content));

  async function openSession() {
    const sessionId = fields.job_session_id;
    if (!sessionId) return;
    // Not found (an unsettled run): open the session at its end.
    receiptAnchor.set({ sessionId, messageId: fields.anchor_exists ? fields.anchor_message_id : null });
    try {
      const previous = get(activeChatThreadId);
      const session = await api.switchSession(sessionId);
      // #904 (§42.12): the chat switches to the job's session; the Desk stays.
      await openSessionInChat(session as Session);
      recordJobSessionEntry(previous, sessionId);
    } catch {
      receiptAnchor.set(null);
      console.error('[JOB-RECEIPT] open session failed');
    }
  }
</script>

<div class="job-receipt" role="group" aria-label="Job result" data-message-id={fields.message_id} data-outcome={fields.job_run_outcome}>
  <div class="job-receipt-head">
    <span class="job-receipt-name">{receiptJobName(fields)}</span>
    <span class="job-receipt-status">{receiptStatusWord(fields.job_run_outcome, fields.needs_ok, fields.blocked)}</span>
    <span class="job-receipt-time">{timeText}</span>
  </div>
  {#if line}<div class="job-receipt-line">{line}</div>{/if}
  {#if canOpenSession(fields)}
    <button type="button" class="job-receipt-open" onclick={openSession}>Open session</button>
  {/if}
</div>

<style>
  .job-receipt {
    margin: 8px 4px;
    padding: 8px 12px;
    border-left: 2px solid rgba(255, 255, 255, 0.12);
    font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', sans-serif;
    font-size: 13px;
    display: flex;
    flex-direction: column;
    gap: 4px;
    align-items: flex-start;
  }
  .job-receipt-head { display: flex; gap: 8px; align-items: baseline; }
  .job-receipt-name { font-weight: 600; }
  .job-receipt-status, .job-receipt-time { opacity: 0.65; }
  .job-receipt-line { opacity: 0.85; }
  /* #934: a teal link, the same look as Open session in the Jobs panel. */
  .job-receipt-open {
    background: none;
    border: none;
    padding: 0;
    align-self: flex-start;
    color: var(--accent);
    font-size: 12px;
    font-weight: 500;
    cursor: pointer;
  }
  .job-receipt-open:hover {
    color: var(--accent-hover);
  }
</style>
