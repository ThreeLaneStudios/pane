// #1208: a retired docs page is removed and leaves a redirect (§25.13 "Docs build").
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { retirePages, formatReport } from './retire-pages.ts';

let root: string;
let site: string;

const read = (file: string) => fs.readFileSync(path.join(site, file), 'utf8');
const exists = (file: string) => fs.existsSync(path.join(site, file));
function write(file: string, text: string): void {
  fs.mkdirSync(path.dirname(path.join(site, file)), { recursive: true });
  fs.writeFileSync(path.join(site, file), text);
}

const page = (dir: string) => `<script>\n  const base = '/assets/tutorials/${dir}';\n</script>\n`;
const card = (slug: string, dir: string) =>
  `    {\n      title: '${slug}',\n      description: "Braces { and Pane's apostrophe",\n      thumbnail: '/assets/tutorials/${dir}/a.png',\n      href: '/docs/${slug}'\n    }`;

/** A small site: `old-page` (images under `old-images`, shared with nothing) and `kept`. */
function makeSite(): void {
  write('src/lib/docs/nav.ts', `// Pane's nav.\nexport const docsNav = [\n  {\n    title: 'Start',\n    links: [\n      { title: 'Kept', href: '/docs/kept' },\n      { title: 'Old', href: '/docs/old-page' }\n    ]\n  }\n];\n`);
  write('src/routes/docs/+page.svelte', `<script lang="ts">\n  const tutorials: Tutorial[] = [\n${card('old-page', 'old-images')},\n${card('kept', 'kept')}\n  ];\n</script>\n<p>It's here.</p>\n`);
  write('src/routes/docs/old-page/+page.svelte', page('old-images'));
  write('src/routes/docs/kept/+page.svelte', page('kept'));
  for (const dir of ['old-images', 'old-page', 'kept']) write(`static/assets/tutorials/${dir}/a.png`, 'x');
}

function setList(list: unknown): string {
  const file = path.join(root, 'retired-pages.json');
  fs.writeFileSync(file, typeof list === 'string' ? list : JSON.stringify(list));
  return file;
}
const entry = (slug: string, to: string) => ({ slug, to, why: 'test' });

function run(list: unknown, walkthroughs: string[] = ['walk'], built: string[] = []) {
  return retirePages({
    siteDir: site,
    listPath: setList(list),
    walkthroughSlugs: new Set(walkthroughs),
    builtSlugs: new Set(built),
  });
}

function snapshot(): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of fs.readdirSync(site, { recursive: true }) as string[]) {
    const full = path.join(site, name);
    if (fs.statSync(full).isFile()) files[name] = fs.readFileSync(full, 'utf8');
  }
  return files;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pane-retire-'));
  site = path.join(root, 'paneapp-ai-site');
  makeSite();
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('retirePages', () => {
  it('removes the page, nav link, card, and image folders, and writes the redirect', () => {
    const report = run([entry('old-page', 'kept')]);

    expect(exists('src/routes/docs/old-page/+page.svelte')).toBe(false);
    expect(read('src/routes/docs/old-page/+page.server.ts')).toContain("redirect(301, '/docs/kept');");
    expect(read('src/lib/docs/nav.ts')).toContain("      { title: 'Kept', href: '/docs/kept' }\n    ]");
    expect(read('src/lib/docs/nav.ts')).not.toContain('old-page');
    const index = read('src/routes/docs/+page.svelte');
    expect(index).not.toContain('old-page');
    expect(index).toContain(`  const tutorials: Tutorial[] = [\n${card('kept', 'kept')}\n  ];`);
    expect(exists('static/assets/tutorials/old-images')).toBe(false);
    expect(exists('static/assets/tutorials/old-page')).toBe(false);
    expect(exists('static/assets/tutorials/kept/a.png')).toBe(true);
    expect(report.retired).toHaveLength(1);
    expect(formatReport(report)).toContain('`/docs/old-page` → `/docs/kept`');
    expect(formatReport(report)).toContain('`static/assets/tutorials/old-images/` (1 file)');
  });

  it('keeps an image folder that another page or card still names', () => {
    write('src/routes/docs/kept/+page.svelte', page('old-images'));
    run([entry('old-page', 'kept')]);
    expect(exists('src/routes/docs/old-page/+page.svelte')).toBe(false);
    expect(exists('static/assets/tutorials/old-images/a.png')).toBe(true);
    expect(exists('static/assets/tutorials/old-page')).toBe(false);
  });

  it('matches the whole folder name, not a prefix of another', () => {
    write('src/routes/docs/kept/+page.svelte', page('old-images-two'));
    run([entry('old-page', 'kept')]);
    expect(exists('static/assets/tutorials/old-images')).toBe(false);
  });

  it('redirects to /docs when "to" is "index"', () => {
    run([entry('old-page', 'index')]);
    expect(read('src/routes/docs/old-page/+page.server.ts')).toContain("redirect(301, '/docs');");
  });

  it('holds an entry whose target walkthrough did not build, and applies it when it did', () => {
    write('src/routes/docs/walk/+page.svelte', page('kept'));
    const before = snapshot();
    const held = run([entry('old-page', 'walk')], ['walk'], []);
    expect(snapshot()).toEqual(before);
    expect(held.held).toEqual([{ slug: 'old-page', to: 'walk' }]);
    expect(formatReport(held)).toContain('Held');

    run([entry('old-page', 'walk')], ['walk'], ['walk']);
    expect(exists('src/routes/docs/old-page/+page.svelte')).toBe(false);
  });

  it('changes nothing on a second run', () => {
    run([entry('old-page', 'kept')]);
    const after = snapshot();
    expect(Object.keys(after)).toContain('src/routes/docs/old-page/+page.server.ts');
    const second = run([entry('old-page', 'kept')]);
    expect(snapshot()).toEqual(after);
    expect(formatReport(second)).toBe('');
  });

  it('rewrites the redirect when "to" is updated', () => {
    run([entry('old-page', 'kept')]);
    const report = run([entry('old-page', 'index')]);
    expect(read('src/routes/docs/old-page/+page.server.ts')).toContain("redirect(301, '/docs');");
    expect(report.retired).toHaveLength(1);
  });

  it('says so when no page was found, and still writes the redirect', () => {
    const report = run([entry('typo', 'kept')]);
    expect(exists('src/routes/docs/typo/+page.server.ts')).toBe(true);
    expect(formatReport(report)).toContain('no page was found');
  });

  const failures: [string, unknown, RegExp][] = [
    ['malformed JSON', '[{', /not valid JSON/],
    ['a list that is not an array', '{}', /must be a list/],
    ['a missing field', [{ slug: 'old-page', to: 'kept' }], /"why"/],
    ['a bad slug', [entry('../x', 'kept')], /"slug"/],
    ['a bad target', [entry('old-page', '/docs/kept')], /"to"/],
    ['a slug listed twice', [entry('old-page', 'kept'), entry('old-page', 'index')], /twice/],
    ['slug equal to "to"', [entry('old-page', 'old-page')], /to itself/],
    ['a retired target', [entry('old-page', 'gone'), entry('gone', 'kept')], /also retired/],
    ['a walkthrough slug', [entry('walk', 'kept')], /walkthrough/],
    ['a missing target page', [entry('old-page', 'nowhere')], /does not exist/],
  ];
  it.each(failures)('fails on %s and changes no file', (_name, list, message) => {
    // A good entry first: the whole list is checked before anything changes.
    const full = typeof list === 'string' ? list : [entry('typo', 'kept'), ...(list as object[])];
    const before = snapshot();
    expect(() => run(full)).toThrow(message);
    expect(snapshot()).toEqual(before);
  });

  it('fails on a redirect it did not write, and changes no file', () => {
    write('src/routes/docs/old-page/+page.server.ts', "redirect(301, '/docs/kept');\n");
    const before = snapshot();
    expect(() => run([entry('old-page', 'kept')])).toThrow(/did not write/);
    expect(snapshot()).toEqual(before);
  });

  it('removes its own old redirect at a walkthrough that built', () => {
    run([entry('old-page', 'kept')]);
    write('src/routes/docs/hand/+page.server.ts', 'hand-written\n');
    run([], ['old-page', 'hand'], ['old-page', 'hand']);
    expect(exists('src/routes/docs/old-page/+page.server.ts')).toBe(false);
    expect(read('src/routes/docs/hand/+page.server.ts')).toBe('hand-written\n');
  });
});

/** The `run:` block of one step in journeys.yml. */
function runBlock(stepName: string): string {
  const lines = fs.readFileSync('.github/workflows/journeys.yml', 'utf8').split('\n');
  const start = lines.findIndex((l) => l.includes(`- name: ${stepName}`));
  const runAt = lines.findIndex((l, i) => i > start && /^\s+run: \|$/.test(l));
  if (start === -1 || runAt === -1) throw new Error(`no run block for "${stepName}"`);
  const indent = lines[runAt].indexOf('run:');
  const block: string[] = [];
  for (const line of lines.slice(runAt + 1)) {
    if (line.trim() !== '' && line.search(/\S/) <= indent) break;
    block.push(line.slice(indent + 2));
  }
  return block.join('\n');
}

describe('journeys.yml "Stage the takeover"', () => {
  it('stages the removed page and its redirect', () => {
    const tmp = path.join(root, 'tmp');
    fs.mkdirSync(path.join(tmp, 'journey-status'), { recursive: true });
    fs.writeFileSync(path.join(tmp, 'journey-status/built.txt'), '');
    fs.writeFileSync(path.join(tmp, 'journey-status/walkthroughs.txt'), 'walk\n');
    fs.cpSync('e2e/docs-template', path.join(root, 'e2e/docs-template'), { recursive: true });
    fs.writeFileSync(path.join(root, 'e2e/docs-template/retired-pages.json'), JSON.stringify([entry('old-page', 'kept')]));

    const git = (...args: string[]) => execFileSync('git', args, { cwd: site, encoding: 'utf8' });
    git('init', '-q');
    git('add', '-A');
    git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-qm', 'site');

    const script = runBlock('Stage the takeover')
      .replaceAll('${{ steps.branch.outputs.name }}', 'docs-publish/test')
      .replaceAll('/tmp/', `${tmp}/`);
    fs.writeFileSync(path.join(root, 'step.sh'), script);
    execFileSync('bash', ['-e', path.join(root, 'step.sh')], { cwd: site, stdio: 'pipe' });

    const staged = git('diff', '--cached', '--name-status', '--no-renames');
    expect(staged).toContain('D\tsrc/routes/docs/old-page/+page.svelte');
    expect(staged).toContain('A\tsrc/routes/docs/old-page/+page.server.ts');
    expect(staged).toContain('D\tstatic/assets/tutorials/old-images/a.png');
    expect(staged).toContain('M\tsrc/lib/docs/nav.ts');
  });
});
