// #470 Coverage PR 1 — permanent self-test for §25.13 rule 18's
// multi-fork widening: `JourneyStep.fork`/`ManifestStep.fork` went from a
// single optional `JourneyFork` to an optional `JourneyFork[]`, because
// `create-an-agent`'s `'agent-created'` step needs to link to TWO sibling
// journeys (`answer-a-few-questions`, this PR; `upload-documents`, PR 2)
// from the SAME step — a single field couldn't express that at all.
//
// Non-vacuity, same bar #547's/#561's self-tests were held to: reverting
// `renderPageSvelte`'s fork-rendering back to its pre-widening shape (a
// single `renderForkLine(step.fork, knownJourneys)` call assuming
// `step.fork` is one object, not an array) makes the "two siblings" case
// below fail — `fork.journey`/`fork.label` resolve to `undefined` on an
// array, so the rendered line reads "undefined (coming soon)" instead of
// either real link. Confirmed by hand before writing this file's
// assertions (see this PR's own report for the exact revert/restore
// steps).
import { describe, it, expect } from 'vitest';
import { renderPageSvelte } from './page.ts';
import type { JourneyManifest } from '../journeys/_runner.ts';

function manifestWithFork(fork: { journey: string; label: string }[]): JourneyManifest {
  return {
    journey: 'create-an-agent',
    title: 'Create an agent',
    docsSection: 'AI & Memory',
    steps: [
      {
        index: 1,
        name: 'agent-created',
        title: 'Your agent is ready.',
        caption: 'Pane confirms the agent is created.',
        image: '01-agent-created.png',
        fork,
      },
    ],
  };
}

describe('renderPageSvelte — §25.13 rule 18 (one step, two sibling forks)', () => {
  it('renders a REAL link for EACH sibling that is already known in this run', () => {
    const manifest = manifestWithFork([
      { journey: 'answer-a-few-questions', label: 'Answer a few questions' },
      { journey: 'upload-documents', label: 'Upload documents' },
    ]);
    const known = new Set(['create-an-agent', 'answer-a-few-questions', 'upload-documents']);

    const svelte = renderPageSvelte(manifest, 'creating-an-agent', known);

    expect(svelte).toContain('href="/docs/answer-a-few-questions"');
    expect(svelte).toContain('Answer a few questions');
    expect(svelte).toContain('href="/docs/upload-documents"');
    expect(svelte).toContain('Upload documents');
    // Both resolve — neither reads as a dead link.
    expect(svelte).not.toContain('(coming soon)');
  });

  it('resolves each sibling independently — one known, one not yet published', () => {
    const manifest = manifestWithFork([
      { journey: 'answer-a-few-questions', label: 'Answer a few questions' },
      { journey: 'upload-documents', label: 'Upload documents' },
    ]);
    // Only this PR's own journey exists in this run -- PR 2's hasn't
    // published yet.
    const known = new Set(['create-an-agent', 'answer-a-few-questions']);

    const svelte = renderPageSvelte(manifest, 'creating-an-agent', known);

    expect(svelte).toContain('href="/docs/answer-a-few-questions"');
    expect(svelte).toContain('Upload documents (coming soon)');
    expect(svelte).not.toContain('href="/docs/upload-documents"');
  });

  it('still renders a single-entry fork array correctly (one sibling, today\'s real case)', () => {
    const manifest = manifestWithFork([
      { journey: 'answer-a-few-questions', label: 'Answer a few questions' },
    ]);
    const known = new Set(['create-an-agent', 'answer-a-few-questions']);

    const svelte = renderPageSvelte(manifest, 'creating-an-agent', known);

    expect(svelte).toContain('href="/docs/answer-a-few-questions"');
  });

  it('a step with no fork at all renders no fork line (every pre-existing journey)', () => {
    const manifest: JourneyManifest = {
      journey: 'create-a-sheet',
      title: 'Create a sheet',
      docsSection: 'Using Pane',
      steps: [
        { index: 1, name: 'new-project', title: 'New project.', caption: 'Create a project.', image: '01.png' },
      ],
    };
    const svelte = renderPageSvelte(manifest, 'create-a-sheet', new Set(['create-a-sheet']));
    expect(svelte).not.toContain('→');
  });
});
