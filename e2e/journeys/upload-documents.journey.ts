// #470 Coverage PR 2 — the tenth journey, "upload documents."
// Reed's scope audit (issue #470 comment, `docs/audits/
// 2026-12-01-scope-470-agent-setup.md`): the first of the two
// agent-setup paths that fork off `create-an-agent.journey.ts`'s own
// `'agent-created'` screen ("From here you can upload documents, answer
// a few questions to shape it, or start chatting right away."). PR 1
// (`answer-a-few-questions`, merged as #572) is the other fork.
//
// Captions/titles follow `create-an-agent.journey.ts`'s own voice
// (§25.13 rule 3) — read that file first if you haven't.
//
// Per §25.13 rule 13 ("journeys do not depend on each other"), this
// journey reaches the fork point the same way `answer-a-few-questions.
// journey.ts` does — its own first five steps (open Settings, name the
// agent, choose a provider, choose a model, see the confirmation screen)
// are deliberately repeated here rather than shared/imported, matching
// `generate-an-image.journey.ts`'s own precedent. Same seeded agent,
// "Research Agent" (Ollama, `llama3.2`) — the scope audit confirms both
// forks seed/create the SAME live agent `create-an-agent.journey.ts`
// already creates; there is nothing journey-specific to vary here.
//
// The attached document (`fixtures/battery-recycling-brief.md`) is
// written on the SAME subject as the mock's synthesized Memory/Soul
// reply (`mock-ollama.mjs`'s `MOCK_CHAT_REPLY`, fixed by #572 and NOT
// changed by this PR — Matt's standing rule: "do not change the
// stand-in's reply, the document fits it, not the reverse") — battery
// recycling and critical-mineral recovery — so the review screen reads
// as a believable result of uploading THIS document, even though the
// mock actually returns the same static reply regardless of what's
// posted (confirmed directly in that file's own header: `streamAndCollect`
// never passes `tools`, so there is no agent loop and no branching on
// the posted body for either fork).
//
// §25.13 rule 19 (the file-attach primitive): `attach-the-document`
// below is the first journey step in this repo that attaches a file. It
// drives `AgentCreateOverlay.svelte`'s own, UNMODIFIED `ondrop` handler
// via `_file_attach.ts`'s `attachFilesViaDrop` — a real `File` object,
// built from this journey's own fixture bytes, dropped exactly the way
// a user's drag-drop would be read. That primitive was proven live
// against the real webview BEFORE this journey was written —
// `e2e/tests/file-attach.smoke.spec.ts` — per rule 19's own "proves it
// live before any journey depends on it." Every wait in this file,
// including that step's, is on real content (the attached file's own
// name appearing as a chip, or a phrase that exists only in the mock's
// synthesized reply) — never on timing (rule 8).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '../fixtures';
import { runJourney, type JourneyStep, type Journey } from './_runner';
import { attachFilesViaDrop } from './_file_attach';

const PREREQUISITE = `**Before you start:** connect a provider in Settings › AI.`;

// Resolved from import.meta.url, matching `mock-openrouter.mjs`'s own
// `FIXTURES_DIR` convention for reading a fixture from disk once, at
// module load — not re-read per step.
const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const DOCUMENT_NAME = 'battery-recycling-brief.md';
const DOCUMENT_CONTENT = fs.readFileSync(path.join(FIXTURES_DIR, DOCUMENT_NAME), 'utf8');

// Same markers `answer-a-few-questions.journey.ts` waits on — the SAME
// mock reply, unchanged by this PR (see this file's header). These
// phrases exist ONLY in the mock's synthesized text, never in the
// uploaded document or the pre-synthesis fallback text (`memoryContent`/
// `soulContent`, both set synchronously before the mock's reply lands)
// — a real-content wait, not a timing one.
const MEMORY_MARKER = 'so nothing important gets missed between briefings';
const SOUL_MARKER = 'matches the pace of whoever’s asking';

const steps: JourneyStep[] = [
  {
    name: 'open-agents-settings',
    title: `Open Settings › Agents.`,
    caption: `In Settings, open the Agents tab and click “+ New agent.”`,
    action: async (tauriPage) => {
      await tauriPage.getByTitle('Settings').click();
      await tauriPage.getByText('Agents', { exact: true }).click();
    },
    check: async (tauriPage) => {
      await tauriPage.waitForSelector('[data-testid="agents-captain-crew-helper"]', 10000);
      expect(await tauriPage.getByText('+ New agent', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'name-your-agent',
    title: `Name your agent.`,
    caption: `Type a name, such as “Research Agent.” You can rename it any time.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('+ New agent', { exact: true }).click();
      await tauriPage.waitForSelector('[data-testid="agent-create-name-input"]', 10000);
      await tauriPage.fill('[data-testid="agent-create-name-input"]', 'Research Agent');
    },
    check: async (tauriPage) => {
      await tauriPage.waitForSelector('[data-testid="agent-create-cta"]', 10000);
      expect(await tauriPage.inputValue('[data-testid="agent-create-name-input"]')).toBe('Research Agent');
    },
  },
  {
    name: 'choose-provider',
    title: `Choose a provider.`,
    caption: `Pick which connected provider this agent runs on. You can’t change it later, so choose the one you want this agent to live on.`,
    action: async (tauriPage) => {
      await tauriPage.focus('[data-testid="agent-create-provider-input"]');
      await tauriPage.waitForSelector('[data-testid="provider-option-ollama"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="provider-option-ollama"]')).toBe(true);
    },
  },
  {
    name: 'choose-model',
    title: `Choose a model.`,
    caption: `Search for a model and click it in the list, then click “Create Research Agent.” You can change the model later in the agent’s settings.`,
    action: async (tauriPage) => {
      await tauriPage.dispatchEvent('[data-testid="provider-option-ollama"]', 'mousedown');
      await tauriPage.focus('[data-testid="agent-create-model-search-input"]');
      await tauriPage.waitForSelector('[data-testid="model-option-llama3.2"]', 10000);
      await tauriPage.dispatchEvent('[data-testid="model-option-llama3.2"]', 'mousedown');
    },
    check: async (tauriPage) => {
      expect(await tauriPage.inputValue('[data-testid="agent-create-model-search-input"]')).toContain('llama3.2');
    },
  },
  {
    name: 'agent-created',
    title: `Your agent is ready.`,
    caption: `Pane confirms the agent is created. From here you can upload documents, answer a few questions to shape it, or start chatting right away.`,
    action: async (tauriPage) => {
      await tauriPage.click('[data-testid="agent-create-cta"]');
      await tauriPage.waitForSelector('[data-testid="agent-create-seed-skip"]', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('[data-testid="agent-create-seed-skip"]')).toBe(true);
      expect(await tauriPage.getByText('Research Agent is created and ready', { exact: false }).isVisible()).toBe(true);
    },
  },
  {
    name: 'choose-upload-documents',
    title: `Upload documents.`,
    caption: `Click “Upload Documents.” Pane opens a drop zone for files that describe your agent.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Upload Documents', { exact: true }).click();
      await tauriPage.waitForSelector('.agent-drop-zone', 10000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.isVisible('.agent-drop-zone')).toBe(true);
      expect(await tauriPage.getByText('Add context files', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'attach-the-document',
    title: `Attach your document.`,
    caption: `Drop a .txt or .md file into the zone, or click it to browse. Pane lists each file once it’s attached.`,
    action: async (tauriPage) => {
      // §25.13 rule 19: the general file-attach primitive, not a
      // shortcut into app state — see that rule and `_file_attach.ts`'s
      // own header for exactly what "real" means here. Drives
      // `AgentCreateOverlay.svelte`'s own, unmodified `handleDrop`.
      await attachFilesViaDrop(tauriPage, `document.querySelector('.agent-drop-zone')`, [
        { name: DOCUMENT_NAME, content: DOCUMENT_CONTENT },
      ]);
      // Real-content wait (rule 8): the chip is written asynchronously
      // (`handleDrop`'s `file.text().then(...)`), so this is the actual
      // signal the attach completed, never a timer.
      await tauriPage.getByText(DOCUMENT_NAME, { exact: true }).waitFor(10000);
    },
    check: async (tauriPage) => {
      // Both the chip (the document "shows ... listed") AND the now-
      // enabled Save button come from the SAME real state change — one
      // step, one real screen, not a timing-only split of the same
      // frame (rule 15).
      expect(await tauriPage.getByText(DOCUMENT_NAME, { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.getByText('Save 1 file & continue', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'review-the-memory',
    title: `Review its Memory.`,
    caption: `Click “Save 1 file & continue.” Pane reads your document and turns it into a Memory document — the facts it will keep in mind.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Save 1 file & continue', { exact: true }).click();
      await tauriPage.getByText(MEMORY_MARKER, { exact: false }).waitFor(30000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText(MEMORY_MARKER, { exact: false }).isVisible()).toBe(true);
      // `.step-label`'s own exact text (WorkshopReview.svelte) -- proves
      // this is the Memory sub-step specifically.
      expect(await tauriPage.getByText('Memory -- 1 of 2', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.getByText('Next: Soul →', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'review-the-soul',
    title: `Review its Soul.`,
    caption: `Click “Next: Soul.” This document shapes how the agent communicates with you.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Next: Soul →', { exact: true }).click();
      await tauriPage.getByText(SOUL_MARKER, { exact: false }).waitFor(30000);
    },
    check: async (tauriPage) => {
      expect(await tauriPage.getByText(SOUL_MARKER, { exact: false }).isVisible()).toBe(true);
      expect(await tauriPage.getByText('Soul -- 2 of 2', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.getByText('Finish →', { exact: true }).isVisible()).toBe(true);
    },
  },
  {
    name: 'finish',
    title: `Finish.`,
    caption: `Click “Finish.” Pane saves both documents, closes the review, and your agent is ready to use.`,
    action: async (tauriPage) => {
      await tauriPage.getByText('Finish →', { exact: true }).click();
      // Finishing closes the review overlay and returns to the Agents
      // tab it was opened from — the overlay UNMOUNTS entirely, same
      // shape `answer-a-few-questions.journey.ts`'s own `'finish'` step
      // relies on (see that file for the full "why not isVisible" note).
      await tauriPage.waitForFunction(
        `!document.querySelector('[aria-label="Review agent seed"]')`,
        10000,
      );
    },
    check: async (tauriPage) => {
      expect(await tauriPage.count('[aria-label="Review agent seed"]')).toBe(0);
      expect(await tauriPage.isVisible('[data-testid="agents-captain-crew-helper"]')).toBe(true);
      expect(await tauriPage.getByText('+ New agent', { exact: true }).isVisible()).toBe(true);
      expect(await tauriPage.getByText('Research Agent', { exact: false }).isVisible()).toBe(true);
    },
  },
];

const journey: Journey = {
  name: 'upload-documents',
  title: 'Upload documents',
  // Same section create-an-agent.journey.ts/answer-a-few-questions.
  // journey.ts already publish under — this is an AI/Memory feature,
  // not a new section.
  docsSection: 'AI & Memory',
  prerequisite: PREREQUISITE,
  steps,
};

test('upload-documents', async ({ tauriPage }) => {
  await runJourney(journey, tauriPage);
});
