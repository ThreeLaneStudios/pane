// #1288 PR 3: the only real-app proof that starting from a template saves the
// Soul. The ready screen appears only after `write_system_file` succeeds, so
// reaching it is the proof. Named `*.smoke.spec.ts` to run in the existing
// `--project=smoke` step (see `file-attach.smoke.spec.ts`).
import { test, expect } from '../fixtures';

test('New agent from a template creates the agent, saves its Soul, and says it is ready', async ({
  tauriPage,
}) => {
  await tauriPage.getByTitle('Settings').click();
  await tauriPage.getByText('Agents', { exact: true }).click();
  await tauriPage.waitForSelector('[data-testid="agents-captain-crew-helper"]', 10000);
  await tauriPage.getByText('+ New agent', { exact: true }).click();
  await tauriPage.waitForSelector('[data-testid="agent-create-name-input"]', 10000);

  try {
    await tauriPage.focus('[data-testid="agent-create-template-input"]');
    await tauriPage.waitForSelector('[data-testid="template-option-Writer"]', 10000);
    await tauriPage.dispatchEvent('[data-testid="template-option-Writer"]', 'mousedown');
    expect(await tauriPage.inputValue('[data-testid="agent-create-name-input"]')).toBe('Writer');

    // A name of its own, so no later test or journey meets this agent by name.
    await tauriPage.fill('[data-testid="agent-create-name-input"]', 'Template Proof Agent');
    await tauriPage.focus('[data-testid="agent-create-provider-input"]');
    await tauriPage.waitForSelector('[data-testid="provider-option-ollama"]', 10000);
    await tauriPage.dispatchEvent('[data-testid="provider-option-ollama"]', 'mousedown');
    await tauriPage.focus('[data-testid="agent-create-model-search-input"]');
    await tauriPage.waitForSelector('[data-testid="model-option-llama3.2"]', 10000);
    await tauriPage.dispatchEvent('[data-testid="model-option-llama3.2"]', 'mousedown');
    await tauriPage.click('[data-testid="agent-create-cta"]');

    await tauriPage.waitForSelector('[data-testid="agent-create-done"]', 10000);
    expect(await tauriPage.getByText('Template Proof Agent is ready', { exact: true }).isVisible()).toBe(true);
    await tauriPage.click('[data-testid="agent-create-done"]');
  } finally {
    // Never leave the overlay open for whatever runs next in the same app.
    await tauriPage.press('body', 'Escape');
    await tauriPage.waitForSelector('[data-testid="agents-captain-crew-helper"]', 10000);
  }
});
