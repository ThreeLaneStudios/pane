/**
 * #2536 / ADR-0063 Stage 5a — Settings page no longer hosts a chat/session pane.
 *
 * Per Matt's ruling (issue #2536): the Settings page must not host a chat session at
 * all. This also removes the trigger surface for the 8/14 stale-projectId leak, where
 * navigating to Settings from within a project context carried a stale `projectId` into
 * the Settings-hosted chat session, causing the AI to resolve models against the wrong
 * project.
 *
 * Source-level assertions (same house pattern as Settings.provider-switch-model-refresh.test.ts
 * and CanvasRenderer.reload-guard.test.ts) — `+page.svelte` requires a full Tauri window
 * context and heavy child components (ChatSidebar, SessionsDrawer, CanvasRenderer), so this
 * asserts against the source directly rather than mounting the component.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const pageSource = readFileSync(resolve(__dirname, '+page.svelte'), 'utf-8');
const settingsSource = readFileSync(
  resolve(__dirname, '../lib/components/Settings.svelte'),
  'utf-8'
);

describe('#2536 — Settings page hosts no chat pane', () => {
  it('the chat-panel block is gated behind a check that excludes the settings view', () => {
    // The ChatSidebar / resize-handle / chat-panel-collapsed block must be wrapped in a
    // conditional that skips rendering when the canvas view is 'settings'.
    expect(pageSource).toMatch(/\{#if \$canvasState\.view !== 'settings'\}/);
  });

  // #925 (amendment 1, row R6): the DOM order is now chat, divider, Desk, so
  // the Desk (`.main-content`) follows the gate and `{/if}\n</div>` no longer
  // marks the gate's end. The end is found by counting `{#if` and `{/if}`.
  it('the settings-exclusion gate wraps the ChatSidebar mount, the divider, and the strip, and not the Desk', () => {
    const gateIdx = pageSource.indexOf("{#if $canvasState.view !== 'settings'}");
    expect(gateIdx).toBeGreaterThan(-1);

    let depth = 0;
    let closeIdx = -1;
    const tag = /\{#if\b|\{\/if\}/g;
    tag.lastIndex = gateIdx;
    for (let m = tag.exec(pageSource); m; m = tag.exec(pageSource)) {
      depth += m[0] === '{/if}' ? -1 : 1;
      if (depth === 0) { closeIdx = m.index; break; }
    }
    expect(closeIdx).toBeGreaterThan(gateIdx);

    for (const piece of ['<ChatSidebar', 'chat-resize-handle', 'chat-panel-collapsed']) {
      const at = pageSource.indexOf(piece, gateIdx);
      expect(at, `${piece} is inside the gate`).toBeGreaterThan(gateIdx);
      expect(at, `${piece} is inside the gate`).toBeLessThan(closeIdx);
    }
    // Settings keeps the Desk: it is outside the gate, after its end.
    expect(pageSource.indexOf('class="main-content"', gateIdx)).toBeGreaterThan(closeIdx);
  });

  it('Settings.svelte itself does not import or reference ChatSidebar or SessionsDrawer', () => {
    expect(settingsSource).not.toMatch(/ChatSidebar/);
    expect(settingsSource).not.toMatch(/SessionsDrawer/);
  });

  it('Settings.svelte contains no chat-message send/stream affordances (no chat pane hosted inline)', () => {
    // Guards against a chat pane being re-introduced directly inside Settings.svelte
    // rather than via +page.svelte's ChatSidebar mount.
    expect(settingsSource).not.toMatch(/streamManager/);
    expect(settingsSource).not.toMatch(/startStream/);
  });
});

describe('#2536 / ADR-0063 D8 — Settings single-column layout, content measure 860', () => {
  it('.tab-content max-width is 860px (was 600px pre-dissolution)', () => {
    const match = settingsSource.match(/\.tab-content\s*\{[^}]*max-width:\s*(\d+)px/);
    expect(match).not.toBeNull();
    expect(match?.[1]).toBe('860');
  });

  it('.tab-content stays horizontally centred (margin: 0 auto)', () => {
    const match = settingsSource.match(/\.tab-content\s*\{([^}]*)\}/);
    expect(match).not.toBeNull();
    expect(match?.[1]).toMatch(/margin:\s*0\s*auto/);
  });
});
