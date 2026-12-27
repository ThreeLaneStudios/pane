/**
 * #1301 (onboarding.md §6.8): every app label a Pane Help lesson names is still
 * shown by the app, so a renamed button breaks the build and not the lesson.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { agentTemplates } from './agentTemplates';
import { ANCHORS, FROM_HEADER } from './helpLessonLabels.table';

const SRC = resolve(__dirname, '..');
const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
const lessons = read(resolve(SRC, '../src-tauri/src/help/lessons.md'));

/** The comma-separated values of every `**<field>:** a, b.` line. */
function named(field: string): string[] {
  const lines = [...lessons.matchAll(new RegExp(`^\\*\\*${field}:\\*\\* (.+)\\.$`, 'gm'))];
  return [...new Set(lines.flatMap((line) => line[1].split(', ')))];
}

/** Every file the app's routes import, directly or through other files. */
function renderedFiles(): Set<string> {
  const seen = new Set<string>();
  const queue = ['routes/+layout.svelte', 'routes/+page.svelte'].map((file) => join(SRC, file));
  while (queue.length) {
    const file = queue.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    const code = read(file).replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
    for (const [, spec] of code.matchAll(/(?:^\s*import\s+(?!type\s)(?:[^'";]*?\sfrom\s+)?|\bimport\()\s*['"]((?:\$lib|\.)[^'"]*)['"]/gm)) {
      const base = spec.startsWith('$lib') ? join(SRC, 'lib', spec.slice(4)) : resolve(dirname(file), spec);
      const found = [base, `${base}.ts`, join(base, 'index.ts')].find((p) => /\.(svelte|ts)$/.test(p) && existsSync(p));
      if (found) queue.push(found);
    }
  }
  return seen;
}

describe('Pane Help lesson labels', () => {
  const labels = named('Menu labels named');

  it('gives every named label an anchor or a header value', () => {
    expect(labels.length).toBeGreaterThan(0);
    const known = { ...ANCHORS, ...FROM_HEADER };
    expect(labels.filter((label) => !(label in known))).toEqual([]);
  });

  it('holds no entry that no lesson names', () => {
    const entries = [ANCHORS, FROM_HEADER].flatMap((table) => Object.keys(table));
    expect(entries.filter((label) => !labels.includes(label))).toEqual([]);
  });

  it('anchors Next in the lesson bar (#1304)', () => {
    expect(labels).toContain('Next');
    expect(ANCHORS.Next?.map((a) => a.file)).toEqual(['lib/components/LessonBar.svelte']);
  });

  it('finds each snippet in its file', () => {
    expect(labels.length).toBeGreaterThan(0);
    const gone = Object.entries(ANCHORS).flatMap(([label, anchors]) =>
      anchors
        .filter((a) => !read(join(SRC, a.file)).includes(a.snippet))
        .map((a) => `${label}: ${a.file} no longer holds ${a.snippet}`)
    );
    expect(gone).toEqual([]);
  });

  it('anchors only in files the app renders', () => {
    expect(labels.length).toBeGreaterThan(0);
    const rendered = renderedFiles();
    expect(rendered.has(join(SRC, 'lib/components/Sidebar.svelte'))).toBe(true);
    expect(rendered.has(join(SRC, 'lib/components/TodayTaskQuickAdd.svelte'))).toBe(false);
    expect(rendered.has(join(SRC, 'lib/components/TaskMetadataHeader.svelte'))).toBe(false);
    const files = Object.values(ANCHORS).flat().map((a) => a.file);
    expect(files.length).toBeGreaterThan(0);
    expect(files.filter((file) => !rendered.has(join(SRC, file)))).toEqual([]);
  });

  it('checks header labels against the lesson file header', () => {
    for (const [label, field] of Object.entries(FROM_HEADER)) {
      expect(lessons.split('\n')).toContain(`- **${field}:** ${label}`);
    }
  });

  it('names only agent templates the app offers', () => {
    const templates = named('Templates named');
    expect(templates.length).toBeGreaterThan(0);
    const offered = agentTemplates.map((t) => t.name);
    expect(templates.filter((name) => !offered.includes(name))).toEqual([]);
  });
});
