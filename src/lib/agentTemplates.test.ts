/**
 * agentTemplates.test.ts (#1288 PR 3): the templates New agent offers, read
 * from the bundled recipe files in recipes/agents/.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { agentTemplates, loadAgentTemplates, parseAgentTemplate } from './agentTemplates';

const DIR = resolve(process.cwd(), 'recipes/agents');
const files = readdirSync(DIR).filter((f) => f.endsWith('.md'));
const read = (f: string) => readFileSync(resolve(DIR, f), 'utf8');
/** The fenced block under "## The prompt", cut out without the parser under test. */
const fenced = (raw: string) => raw.split('## The prompt')[1].split('```')[1].replace(/^text\n/, '').replace(/\n$/, '');

const recipe = (front: string, prompt = '```text\nBe brief.\n\nSecond line.\n```') =>
  `---\n${front}\n---\n\n## What it does\n\nx\n\n## The prompt\n\n${prompt}\n\n## What it touches\n\nNothing.\n`;
const SHOWN = 'name: "Zed"\ndescription: "Does a thing."\napp_template: true';

afterEach(() => vi.restoreAllMocks());

describe('the bundled recipe files', () => {
  it('shows exactly Researcher, Strategist, and Writer, in that order', () => {
    expect(agentTemplates.map((t) => t.name)).toEqual(['Researcher', 'Strategist', 'Writer']);
  });

  it('holds Developer and Auditor back: in the repo, with no app_template line', () => {
    for (const f of ['developer.md', 'auditor.md']) {
      expect(files).toContain(f);
      expect(read(f)).not.toContain('app_template');
      expect(fenced(read(f)).startsWith('You are the ')).toBe(true);
    }
  });

  it.each(['researcher', 'strategist', 'writer'])('gives %s the fenced block of its file as its Soul', (slug) => {
    const template = agentTemplates.find((t) => t.name.toLowerCase() === slug)!;
    expect(template.soul).toBe(fenced(read(`${slug}.md`)));
    expect(template.description.length).toBeGreaterThan(0);
  });

  // A recipe that opts in without a name, description, or prompt throws here.
  it.each(files)('%s parses', (f) => {
    expect(() => parseAgentTemplate(read(f))).not.toThrow();
  });
});

describe('parseAgentTemplate', () => {
  it('reads the name, the description, and the prompt of a shown recipe', () => {
    expect(parseAgentTemplate(recipe(SHOWN))).toEqual({
      name: 'Zed',
      description: 'Does a thing.',
      soul: 'Be brief.\n\nSecond line.',
    });
  });

  it('reads a file saved with Windows line endings the same way', () => {
    expect(parseAgentTemplate(recipe(SHOWN).replace(/\n/g, '\r\n'))?.soul).toBe('Be brief.\n\nSecond line.');
  });

  it.each([
    ['no app_template line', 'name: "Zed"\ndescription: "d"'],
    ['app_template: false', 'name: "Zed"\ndescription: "d"\napp_template: false'],
  ])('hides a recipe with %s', (_label, front) => {
    expect(parseAgentTemplate(recipe(front))).toBeNull();
  });

  it.each([
    ['name', recipe('description: "d"\napp_template: true')],
    ['description', recipe('name: "Zed"\ndescription: ""\napp_template: true')],
    ['prompt', recipe(SHOWN, 'No fence here.')],
  ])('throws for a shown recipe with no %s', (part, raw) => {
    expect(() => parseAgentTemplate(raw)).toThrow(part);
  });
});

describe('loadAgentTemplates', () => {
  it('sorts by name, and skips and logs a broken recipe', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const loaded = loadAgentTemplates({
      '/recipes/agents/b.md': recipe(SHOWN.replace('Zed', 'Bee')),
      '/recipes/agents/bad.md': recipe('name: "Bad"\napp_template: true'),
      '/recipes/agents/a.md': recipe(SHOWN.replace('Zed', 'Ay')),
    });

    expect(loaded.map((t) => t.name)).toEqual(['Ay', 'Bee']);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('/recipes/agents/bad.md'), expect.anything());
  });
});
