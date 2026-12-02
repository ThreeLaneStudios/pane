/**
 * streamOnce.ts — shared single-shot `ai_chat_stream` → `ai-stream-chunk`
 * primitive (#577).
 *
 * Fixes the start-then-listen race: `seedGeneration.ts`'s `streamAndCollect`
 * and `chat-memory.ts`'s `runCompaction` both used to call
 * `await invoke('ai_chat_stream', ...)` and only THEN
 * `await listen('ai-stream-chunk', ...)` — two sequential IPC round-trips,
 * with zero overlap between them. `ai_chat_stream` (`chat.rs`) spawns the
 * agent loop as a detached task and returns the stream id immediately,
 * without awaiting it; a reply that completes before the frontend's
 * `listen()` call has registered (trivially true for a zero-delay mock, and
 * reproducible against a real local provider too — see docs/spec/
 * ai-integration.md §4A.2.6) fires its `ai-stream-chunk` event into a
 * Tauri event bus with nobody subscribed. Tauri does not buffer events for
 * late subscribers, so the event is gone — `collected` never advances past
 * `''`, and the caller hangs until its own timeout.
 *
 * Fix: register the listener FIRST, every time, before `invoke()` is even
 * called. Any event that arrives before `invoke()`'s promise resolves (and
 * therefore before this call's real stream id is known) is buffered; once
 * the id is known, buffered events for that id are replayed through the
 * same handler as live ones, in arrival order. No chunk arriving in the gap
 * is lost.
 *
 * Both existing timeouts (90000ms for seed generation, 30000ms for
 * compaction) are preserved exactly via the `timeoutMs` parameter — this
 * fix is about not losing chunks, not about changing durations.
 */
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export interface StreamOnceOptions {
  /** Timeout in ms, starting when this call begins (same semantics as the
   * pre-fix `setTimeout` each call site declared for itself). */
  timeoutMs: number;
}

/**
 * Starts one `ai_chat_stream` invoke call and collects its full response via
 * `ai-stream-chunk`, with the listener registered BEFORE the invoke is
 * issued (#577) so no chunk/done event arriving in the invoke-resolution
 * gap is ever lost.
 *
 * Resolves with the accumulated text (preferring a `done` event's
 * `fullText` field when present, matching the pre-fix behavior of both
 * `streamAndCollect` and `runCompaction`; falls back to the concatenation
 * of every `text` chunk otherwise). Rejects on a stream-level `error` event,
 * on `invoke()` itself failing, or on timeout — same three outcomes either
 * call site had before this fix, same error values.
 */
export function streamOnce(
  invokeArgs: Record<string, unknown>,
  { timeoutMs }: StreamOnceOptions,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let streamId: string | null = null;
    let collected = '';
    // Events for OUR eventual stream id that arrive before invoke() has
    // resolved (and therefore before we know what that id even is) get
    // buffered here, in arrival order, and replayed the instant the id is
    // known. This is the entire fix: instead of listen() being registered
    // too late to catch them, listen() is registered first and simply
    // can't yet attribute them until invoke() resolves — so it holds them,
    // rather than letting them arrive at a dispatch point that doesn't
    // exist yet.
    const pending: any[] = [];
    let unlisten: (() => void) | null = null;

    const timer = setTimeout(() => {
      settle(() => reject('Timed out'));
    }, timeoutMs);

    function settle(fn: () => void) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (unlisten) unlisten();
      fn();
    }

    function handle(data: any) {
      if (data.text) collected += data.text;
      if (data.error) {
        settle(() => reject(data.error));
        return;
      }
      if (data.done) {
        settle(() => resolve(data.fullText || collected));
      }
    }

    listen('ai-stream-chunk', (event: any) => {
      const data = event.payload;
      if (streamId === null) {
        // Our own id isn't known yet — this event can't be attributed to
        // us (or ruled out) until invoke() resolves. Hold it.
        pending.push(data);
        return;
      }
      if (data.id !== streamId) return;
      handle(data);
    })
      .then((ul) => {
        unlisten = ul;
        return invoke('ai_chat_stream', invokeArgs) as Promise<string>;
      })
      .then((id) => {
        if (settled) return; // timed out or errored while invoke() was in flight
        streamId = id;
        // Drain anything that arrived while we didn't yet know our id.
        const toReplay = pending.splice(0, pending.length);
        for (const data of toReplay) {
          if (data.id === streamId) handle(data);
        }
      })
      .catch((e) => {
        settle(() => reject(e));
      });
  });
}
