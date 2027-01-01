// #1208: a walkthrough that was ever published cannot vanish without a
// redirect (§25.13 "Docs build"). Each new walkthrough appends its slug here.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';

const PUBLISHED = [
  'creating-an-agent',
  'onboard-anthropic',
  'onboard-venice',
  'captain-and-crew',
  'schedule-a-job',
  'create-a-sheet',
  'generate-an-image',
  'answer-a-few-questions',
  'upload-documents',
  'notifications',
  'categories',
  'folders',
  'pinned-notes',
  'templates',
  'projects',
  'home-chat',
  'notes-and-tasks',
  'all-tasks',
  'trash',
  'backup-and-restore',
  'memory-system',
  'smart-features',
  'connections',
  'getting-started',
  'onboard-openrouter',
  'onboard-ollama',
  // Retired (#1293): pinned here so its redirect entry cannot be dropped.
  'quickstart',
];

const workflow = fs.readFileSync('.github/workflows/journeys.yml', 'utf8');
const block = workflow.match(/declare -A JOURNEY_SLUGS=\(\n([\s\S]*?)\n\s*\)\n/)?.[1] ?? '';
const slugs = new Map([...block.matchAll(/\["([^"]+)"\]="([^"]+)"/g)].map((m) => [m[1], m[2]]));
const retired: { slug: string }[] = JSON.parse(fs.readFileSync('e2e/docs-template/retired-pages.json', 'utf8'));
const journeys = fs
  .readdirSync('e2e/journeys')
  .filter((f) => f.endsWith('.journey.ts'))
  .map((f) => f.replace('.journey.ts', ''));

describe('published walkthrough pages', () => {
  it('pins every JOURNEY_SLUGS value', () => {
    expect(slugs.size).toBeGreaterThan(0);
    expect([...slugs.values()].filter((s) => !PUBLISHED.includes(s))).toEqual([]);
  });

  it('keeps every published slug built or retired', () => {
    const current = new Set([...slugs.values(), ...retired.map((e) => e.slug)]);
    expect(PUBLISHED.filter((s) => !current.has(s))).toEqual([]);
  });

  it('matches JOURNEY_SLUGS keys and journey files one to one', () => {
    expect([...slugs.keys()].sort()).toEqual(journeys.sort());
  });
});
