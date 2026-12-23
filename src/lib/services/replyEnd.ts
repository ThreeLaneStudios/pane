/**
 * replyEnd.ts: #1238. What runs when a reply finishes: it is queued for memory extraction
 * (`docs/spec/memory-pipeline.md` §5.4), and the project list is refreshed if the reply starred one.
 *
 * These belong to the reply, so nothing here reads which session is open. A reply that finishes in a
 * session the user has left, or while the chat is not on screen, gets the same steps.
 */
import { invoke } from '@tauri-apps/api/core';
import * as api from '$lib/api';
import { projects } from '$lib/stores/app';

export interface FinishedReply {
  /** The session the message was sent in. */
  threadId: string;
  /** What the user sent. */
  asked: string;
  /** The reply as shown and saved. */
  reply: string;
  assistantMessageId: string;
  /** The id the user's message was saved under, when the save worked. */
  userMessageId?: string;
  toolCalls: any[];
  toolResults: string[];
}

const COMPACTION_MARKERS = [
  '## Conversation Summary', 'Conversation Summary', '### Key Decisions',
  '### Current Status', '### Content Added', '**Folders created:**',
  '**Notes created:**', '### Action Items', 'Previous conversation summary:',
  '[COMPACTION]', '## Session Summary', '**Summary of Conversation**'
];

const STRUCTURAL_TOOLS = ['create_note', 'create_folder', 'create_project', 'edit_note', 'set_status', 'move_note', 'delete_note', 'delete_folder'];

async function enqueueExtraction(threadId: string, assistantMessageId: string, userMessageId?: string) {
  try {
    const status: any = await invoke('ai_status');
    if (!status.configured) return;

    // Queue extraction job for background worker (§27.7 — async extraction pipeline)
    await invoke('ai_enqueue_extraction', {
      threadId,
      messageId: assistantMessageId,
      userMessageId: userMessageId || null,
    });

    // No toast here — user doesn't wait for extraction to complete
  } catch (e) {
    console.error('[MEMORY] Failed to enqueue extraction (non-blocking):', e);
  }
}

/** The trigger rule (§5.4): at least 5 words, or a structural tool, and never a compaction summary. */
async function extractMemory({ threadId, asked, reply, assistantMessageId, userMessageId, toolCalls }: FinishedReply) {
  if (localStorage.getItem('pane_memory_enabled') === 'false') return;

  const countMarkers = (text: string) => COMPACTION_MARKERS.filter(m => text.includes(m)).length;
  if (countMarkers(asked) >= 2 || countMarkers(reply) >= 2) {
    console.log('[MEMORY] Skipped extraction: compaction summary message detected');
    return;
  }

  const wordCount = asked.split(/\s+/).filter(Boolean).length;
  const usedStructuralTool = toolCalls.some((tc: any) => STRUCTURAL_TOOLS.includes(tc.name));
  if (!usedStructuralTool && !(asked && wordCount >= 5)) {
    console.log(`[MEMORY] Skipped extraction: no structural tools and message too short (${wordCount} words)`);
    return;
  }

  if (usedStructuralTool) {
    console.log(`[MEMORY] Triggering extraction: AI used structural tool(s): ${toolCalls.filter((tc: any) => STRUCTURAL_TOOLS.includes(tc.name)).map((tc: any) => tc.name).join(', ')}`);
  } else {
    console.log(`[MEMORY] Triggering extraction for: "${asked.slice(0, 50)}" word count: ${wordCount}`);
  }
  await enqueueExtraction(threadId, assistantMessageId, userMessageId);
}

/** `execute_star_project` updated the database; this brings the `$projects` store up to date. */
async function refreshStarredProjects(toolResults: string[]) {
  if (!toolResults.some(r => typeof r === 'string' && (r.includes('Starred') || r.includes('Unstarred')))) return;
  try {
    projects.set(await api.listProjects());
  } catch (e) {
    console.error('[REPLY-END] Could not refresh projects after a star change:', e);
  }
}

export async function runReplyEnd(finished: FinishedReply): Promise<void> {
  console.log('[REPLY-END] Running end-of-reply steps for session:', finished.threadId);
  await extractMemory(finished);
  await refreshStarredProjects(finished.toolResults);
}
