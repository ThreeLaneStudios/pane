// #470 Coverage PR 2 ("upload documents"): the proof `_file_attach.ts`'s
// own header names as the one that matters -- Matt's words, carried
// into this PR's brief: "a self-test against a toy page is not enough
// ... the proof runs in CI against the real Pane window on the real
// webview." Named `*.smoke.spec.ts` for the same reason
// `frame-occlusion.smoke.spec.ts` is -- already picked up by the
// existing `--project=smoke` step in `e2e-linux.yml`/`journeys.yml`, no
// new workflow step.
//
// Drives the real `AgentCreateOverlay.svelte` upload sub-step the same
// way `upload-documents.journey.ts` does, but as its OWN, separate test
// -- per this PR's brief ("prove it live BEFORE the journey depends on
// it"), this file is what has to pass first. Creates its own agent,
// deliberately named something other than "Research Agent" (the name
// every real journey in this suite uses) so this test's artefacts never
// share identity with anything a later journey in the same CI job
// creates or asserts on (§25.13 rule 13 cuts both ways: a journey must
// not depend on anything this test leaves behind, and this test must
// not leave anything behind for a journey to trip over either).
//
// Both of `_file_attach.ts`'s real routes are exercised here, each
// against its own freshly created agent -- the drop route (the primary
// path `upload-documents.journey.ts` depends on) and the hidden-input
// route (the fallback named in §25.13 rule 19, proven live here too, not
// left as an untested theory).
import { test, expect } from '../fixtures';
import { attachFilesViaDrop, attachFilesViaInput } from '../journeys/_file_attach';
import type { TauriPage } from '@srsholmes/tauri-playwright';

async function reachUploadDocumentsScreen(tauriPage: TauriPage, agentName: string) {
  await tauriPage.getByTitle('Settings').click();
  await tauriPage.getByText('Agents', { exact: true }).click();
  await tauriPage.waitForSelector('[data-testid="agents-captain-crew-helper"]', 10000);
  await tauriPage.getByText('+ New agent', { exact: true }).click();
  await tauriPage.waitForSelector('[data-testid="agent-create-name-input"]', 10000);
  await tauriPage.fill('[data-testid="agent-create-name-input"]', agentName);
  await tauriPage.focus('[data-testid="agent-create-provider-input"]');
  await tauriPage.waitForSelector('[data-testid="provider-option-ollama"]', 10000);
  await tauriPage.dispatchEvent('[data-testid="provider-option-ollama"]', 'mousedown');
  await tauriPage.focus('[data-testid="agent-create-model-search-input"]');
  await tauriPage.waitForSelector('[data-testid="model-option-llama3.2"]', 10000);
  await tauriPage.dispatchEvent('[data-testid="model-option-llama3.2"]', 'mousedown');
  await tauriPage.click('[data-testid="agent-create-cta"]');
  await tauriPage.waitForSelector('[data-testid="agent-create-seed-skip"]', 10000);
  await tauriPage.getByText('Upload Documents', { exact: true }).click();
  await tauriPage.waitForSelector('.agent-drop-zone', 10000);
}

// Resets `uploadedFiles` (via "← Back") before closing, so this test
// leaves nothing behind for whatever runs next in the same job -- the
// first version of `frame-occlusion.smoke.spec.ts` learned this lesson
// the hard way (see that file's own header) for a dialog left open;
// this is the equivalent care for state left inside one.
async function resetAndCloseCreateDialog(tauriPage: TauriPage) {
  await tauriPage.getByText('← Back', { exact: true }).click();
  await tauriPage.press('body', 'Escape');
  await tauriPage.waitForSelector('[data-testid="agents-captain-crew-helper"]', 10000);
}

async function saveButtonEnabled(tauriPage: TauriPage): Promise<boolean> {
  return tauriPage.evaluate<boolean>(
    `document.querySelector('.ag-btn--primary')?.disabled === false`,
  );
}

test('file-attach primitive (drop route): a real drop on the agent-create drop zone produces a file chip and enables Save', async ({
  tauriPage,
}) => {
  await reachUploadDocumentsScreen(tauriPage, 'Attach Proof Agent (Drop)');
  try {
    // Before the drop: no chip, Save disabled (0 files) -- confirmed
    // first so the assertions below are a real before/after, not an
    // assumption about the starting state.
    expect(await tauriPage.isVisible('.file-chip')).toBe(false);
    expect(await saveButtonEnabled(tauriPage)).toBe(false);

    await attachFilesViaDrop(tauriPage, `document.querySelector('.agent-drop-zone')`, [
      { name: 'drop-proof.txt', content: 'file-attach primitive live proof -- drop route' },
    ]);

    // Real-content wait (§25.13 rule 8), not a timer: `handleDrop`
    // resolves `file.text()` asynchronously, so this is the actual
    // signal the attach completed.
    await tauriPage.getByText('drop-proof.txt', { exact: true }).waitFor(10000);

    expect(await tauriPage.getByText('drop-proof.txt', { exact: true }).isVisible()).toBe(true);
    expect(await saveButtonEnabled(tauriPage)).toBe(true);
  } finally {
    await resetAndCloseCreateDialog(tauriPage);
  }
});

test('file-attach primitive (fallback route): setting the hidden file input directly also produces a file chip and enables Save', async ({
  tauriPage,
}) => {
  await reachUploadDocumentsScreen(tauriPage, 'Attach Proof Agent (Input)');
  try {
    expect(await tauriPage.isVisible('.file-chip')).toBe(false);
    expect(await saveButtonEnabled(tauriPage)).toBe(false);

    await attachFilesViaInput(tauriPage, `document.getElementById('agent-file-input')`, [
      { name: 'input-proof.md', content: '# file-attach primitive live proof -- fallback route' },
    ]);

    await tauriPage.getByText('input-proof.md', { exact: true }).waitFor(10000);

    expect(await tauriPage.getByText('input-proof.md', { exact: true }).isVisible()).toBe(true);
    expect(await saveButtonEnabled(tauriPage)).toBe(true);
  } finally {
    await resetAndCloseCreateDialog(tauriPage);
  }
});
