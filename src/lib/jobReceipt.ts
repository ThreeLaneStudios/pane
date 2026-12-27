/**
 * #810 PR 2 (spec 36.8.1): the pure pieces of the job receipt. No Tauri, no
 * DOM. The receipt is drawn from `JobReceiptFields`, never from model text
 * for layout; only a finished run shows a line of the reply, as plain text.
 */
import { writable } from 'svelte/store';
import type { JobReceiptFields } from './api';

export const RECEIPT_FAILED_LINE = 'This run failed. Open the session to see why.';
export const RECEIPT_COULD_NOT_START_LINE = 'Pane could not start this job, so it did not run.';
export const DELETED_JOB_NAME = 'A deleted job';
const MAX_LINE = 120;

/** Where Open session wants the job's own session to land: at the stored
 *  message, or (`messageId: null`) at its end. `ChatPanel` consumes it.
 *  `lesson` is a Pane Help lesson (#1330, `showLesson.ts`): the message goes to
 *  the top, and older pages are loaded until it is there. */
export const receiptAnchor = writable<{ sessionId: string; messageId: string | null; lesson?: boolean } | null>(null);

/** The first sentence of a report row's content, as plain text: the
 *  `reported:` attribution line and markdown removed, cut to about 120. */
export function firstSentence(content: string): string {
  let text = content.replace(/^[^\n]*\breported:[ \t]*\n+/, '');
  text = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.|>)\s+/gm, '')
    .replace(/[*`~]|(^|\s)_+|_+(?=\s|$)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  const end = text.search(/[.!?](\s|$)/);
  if (end >= 0) text = text.slice(0, end + 1);
  return text.length > MAX_LINE ? text.slice(0, MAX_LINE).trimEnd() + '…' : text;
}

/** The one line under a receipt, or null for none. `failed` and
 *  `could_not_start` show Pane's fixed words, never the reply or an error.
 *  `waiting` is true for a run that needs an OK or was blocked. */
export function receiptLine(outcome: JobReceiptFields['job_run_outcome'], waiting: boolean, content: string): string | null {
  // Where the status word is "Needs your OK" or "Blocked" (receiptStatusWord), no line.
  // A could_not_start run never ran, so no consent request can name it.
  if (waiting && outcome !== 'could_not_start') return null;
  if (outcome === 'could_not_start') return RECEIPT_COULD_NOT_START_LINE;
  if (outcome === 'failed') return RECEIPT_FAILED_LINE;
  if (outcome === 'finished') return firstSentence(content) || null;
  return null;
}

const OUTCOME_WORDS: Record<JobReceiptFields['job_run_outcome'], string> = {
  finished: 'Finished',
  failed: 'Failed',
  stopped: 'Stopped',
  could_not_start: 'Could not start',
};

/** Needs your OK, then Blocked (#1219), then how the run ended. */
export function receiptStatusWord(outcome: JobReceiptFields['job_run_outcome'], needsOk: boolean, blocked = false): string {
  if (outcome === 'could_not_start') return OUTCOME_WORDS[outcome];
  if (needsOk) return 'Needs your OK';
  return blocked ? 'Blocked' : OUTCOME_WORDS[outcome];
}

export function receiptJobName(f: JobReceiptFields): string {
  return f.job_exists && f.job_name ? f.job_name : DELETED_JOB_NAME;
}

/** Open session: for finished, failed, and stopped, and only while the job
 *  and its session exist. Never for `could_not_start`. */
export function canOpenSession(f: JobReceiptFields): boolean {
  return f.job_run_outcome !== 'could_not_start' && f.job_exists && !!f.job_session_id;
}
