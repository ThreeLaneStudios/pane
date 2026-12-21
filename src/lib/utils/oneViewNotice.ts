/**
 * The one-view line (#921, §42.7). When a reply asks for a second view, the
 * first view wins and the later call is refused. Pane then draws one plain line
 * under the reply. The line is derived from the saved tool results, never
 * stored: a refusing call saves exactly this text as its result.
 *
 * `ONE_VIEW_NOTICE` is the same text as `ONE_VIEW_LOG` in
 * `src-tauri/src/ai/chat.rs`; `oneViewNotice.test.ts` pins the two together.
 * It names no agent.
 */
export const ONE_VIEW_NOTICE = 'Only one view shows at a time.';

/**
 * True when any saved result is exactly the line. Reads the results alone: it
 * never needs the message's saved tool calls, and never assumes a result sits at
 * the same index as a call. Bad JSON, an empty value, or a non-array is false.
 */
export function hasOneViewNotice(toolResultsJson: string | null | undefined): boolean {
  if (typeof toolResultsJson !== 'string' || toolResultsJson.trim() === '') return false;
  try {
    const parsed = JSON.parse(toolResultsJson);
    return Array.isArray(parsed) && parsed.some((r) => r === ONE_VIEW_NOTICE);
  } catch {
    return false;
  }
}
