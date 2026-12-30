// #1208 (§25.13 "Docs build"): removes a retired docs page from the site and
// leaves a redirect. Pure logic, no `main()` (see `retire.ts`), the same split
// `known-journeys.ts` keeps from `generate.ts`.
//
// The whole list is checked before any file changes.
import fs from 'node:fs';
import path from 'node:path';

export interface RetireOptions {
  siteDir: string;
  listPath: string;
  walkthroughSlugs: Set<string>;
  builtSlugs: Set<string>;
}

type Entry = { slug: string; to: string; why: string };
type Retired = { slug: string; to: string; pageFound: boolean; imagesRemoved: { dir: string; files: number }[] };

export interface RetireReport {
  retired: Retired[];
  held: { slug: string; to: string }[];
}

// Marks a redirect as this script's own, so a hand-written one is never
// overwritten or deleted.
const MARKER = "// Written by pane's docs publish for a retired page (pane #1208).";

const NAV = 'src/lib/docs/nav.ts';
const INDEX = 'src/routes/docs/+page.svelte';
const route = (slug: string) => `src/routes/docs/${slug === 'index' ? '' : `${slug}/`}`;
const href = (slug: string) => (slug === 'index' ? '/docs' : `/docs/${slug}`);

function redirectSource(to: string): string {
  return `${MARKER}
import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = () => {
  redirect(301, '${href(to)}');
};
`;
}

function readIfExists(file: string): string | null {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

function readList(listPath: string): Entry[] {
  let list: unknown;
  try {
    list = JSON.parse(fs.readFileSync(listPath, 'utf8'));
  } catch (err) {
    throw new Error(`retired-pages: ${listPath} is not valid JSON: ${(err as Error).message}`);
  }
  if (!Array.isArray(list)) throw new Error('retired-pages: the file must be a list');
  list.forEach((entry, i) => {
    for (const field of ['slug', 'to', 'why']) {
      const value = entry?.[field];
      if (typeof value !== 'string' || value.trim() === '') {
        throw new Error(`retired-pages: entry ${i + 1} needs a "${field}"`);
      }
      if (field !== 'why' && !/^[a-z0-9-]+$/.test(value)) {
        throw new Error(`retired-pages: entry ${i + 1} has a "${field}" that is not a docs slug: ${value}`);
      }
    }
  });
  return list as Entry[];
}

function checkList(list: Entry[], options: RetireOptions, held: Set<Entry>): void {
  const slugs = new Set<string>();
  for (const { slug } of list) {
    if (slugs.has(slug)) throw new Error(`retired-pages: "${slug}" is listed twice`);
    slugs.add(slug);
  }
  for (const entry of list) {
    const { slug, to } = entry;
    const fail = (why: string) => {
      throw new Error(`retired-pages: "${slug}" ${why}`);
    };
    if (slug === to) fail('redirects to itself');
    if (slugs.has(to)) fail(`redirects to "${to}", which is also retired`);
    if (options.walkthroughSlugs.has(slug)) fail('is still a walkthrough in JOURNEY_SLUGS');
    const target = `${route(to)}+page.svelte`;
    if (!held.has(entry) && !fs.existsSync(path.join(options.siteDir, target))) {
      fail(`redirects to "${to}", but ${target} does not exist`);
    }
    const server = readIfExists(path.join(options.siteDir, route(slug), '+page.server.ts'));
    if (server !== null && !server.startsWith(MARKER)) {
      fail('already has a +page.server.ts that this script did not write');
    }
  }
}

/** Removes every object literal holding `href: '<link>'`, with its comma.
 * Strings and comments are skipped, so braces inside them do not count.
 * `from` is where the scan starts: markup before it is never read as code. */
function removeObjects(text: string, link: string, from = 0): string {
  const needle = new RegExp(`\\bhref:\\s*(['"])${link}\\1`);
  const token = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|[{}]/g;
  token.lastIndex = from;
  const open: number[] = [];
  for (let match = token.exec(text); match; match = token.exec(text)) {
    if (match[0] === '{') open.push(match.index);
    if (match[0] !== '}') continue;
    let start = open.pop() ?? 0;
    let end = match.index + 1;
    if (!needle.test(text.slice(start, end))) continue;
    const comma = text.slice(end).match(/^\s*,/);
    if (comma) {
      end += comma[0].length;
      end += text.slice(end).match(/^[ \t]*\n/)?.[0].length ?? 0;
      while (text[start - 1] === ' ' || text[start - 1] === '\t') start--;
    } else {
      // Last in its array: take the comma before it instead.
      start -= text.slice(0, start).match(/,?\s*$/)![0].length;
    }
    return removeObjects(text.slice(0, start) + text.slice(end), link, from);
  }
  return text;
}

/** Rewrites one file if the edit changes it. Returns whether it did. */
function editFile(file: string, edit: (text: string) => string): boolean {
  const before = readIfExists(file);
  if (before === null) return false;
  const after = edit(before);
  if (after === before) return false;
  fs.writeFileSync(file, after);
  return true;
}

function sourceText(dir: string): string {
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .map((e) => (e.isDirectory() ? sourceText(path.join(dir, e.name)) : fs.readFileSync(path.join(dir, e.name), 'utf8')))
    .join('\n');
}

export function retirePages(options: RetireOptions): RetireReport {
  const { siteDir, walkthroughSlugs, builtSlugs } = options;
  const at = (file: string) => path.join(siteDir, file);

  const list = readList(options.listPath);
  // Held: the target is a walkthrough that did not build in this run.
  const held = new Set(list.filter((e) => walkthroughSlugs.has(e.to) && !builtSlugs.has(e.to)));
  checkList(list, options, held);

  // A walkthrough that is back must not stay hidden behind an old redirect.
  for (const slug of builtSlugs) {
    const server = at(`${route(slug)}+page.server.ts`);
    if (readIfExists(server)?.startsWith(MARKER)) fs.rmSync(server);
  }

  const applied: { result: Retired; changed: boolean; dirs: string[] }[] = [];
  for (const entry of list) {
    const { slug, to } = entry;
    if (held.has(entry)) continue;
    const page = at(`${route(slug)}+page.svelte`);
    const server = at(`${route(slug)}+page.server.ts`);

    const source = readIfExists(page);
    const dirs = [...(source ?? '').matchAll(/\/assets\/tutorials\/([A-Za-z0-9_-]+)/g)].map((m) => m[1]);
    const oldRedirect = readIfExists(server);
    if (source !== null) fs.rmSync(page);

    const redirect = redirectSource(to);
    if (oldRedirect !== redirect) {
      fs.mkdirSync(path.dirname(server), { recursive: true });
      fs.writeFileSync(server, redirect);
    }
    const navChanged = editFile(at(NAV), (text) => removeObjects(text, href(slug)));
    const cardChanged = editFile(at(INDEX), (text) => {
      const array = text.search(/\bconst tutorials\b/);
      return array === -1 ? text : removeObjects(text, href(slug), array);
    });

    applied.push({
      // A redirect already there means the page was retired before, not mistyped.
      result: { slug, to, pageFound: source !== null || oldRedirect !== null, imagesRemoved: [] },
      changed: source !== null || oldRedirect !== redirect || navChanged || cardChanged,
      dirs: [...new Set([...dirs, slug])],
    });
  }

  // Images last, so that no removed page or card still counts as a user.
  const stillUsed = applied.length > 0 ? sourceText(at('src')) : '';
  for (const item of applied) {
    for (const dir of item.dirs) {
      const folder = at(`static/assets/tutorials/${dir}`);
      if (!fs.existsSync(folder)) continue;
      if (new RegExp(`assets/tutorials/${dir}(?![A-Za-z0-9_-])`).test(stillUsed)) continue;
      const entries = fs.readdirSync(folder, { recursive: true, withFileTypes: true });
      item.result.imagesRemoved.push({ dir, files: entries.filter((e) => e.isFile()).length });
      item.changed = true;
      fs.rmSync(folder, { recursive: true });
    }
  }

  return {
    retired: applied.filter((a) => a.changed).map((a) => a.result),
    held: [...held].map(({ slug, to }) => ({ slug, to })),
  };
}

/** The **Retired** and **Held** sections of the site pull request body. */
export function formatReport(report: RetireReport): string {
  const lines: string[] = [];
  if (report.retired.length > 0) lines.push('**Retired:**');
  for (const { slug, to, pageFound, imagesRemoved } of report.retired) {
    const images = imagesRemoved
      .map((i) => `\`static/assets/tutorials/${i.dir}/\` (${i.files} ${i.files === 1 ? 'file' : 'files'})`)
      .join(', ');
    const missing = pageFound ? '' : `no page was found at \`${href(slug)}\`, `;
    lines.push(`- \`${href(slug)}\` → \`${href(to)}\` (${missing}images removed: ${images || 'none'})`);
  }
  if (report.held.length > 0) lines.push(`${lines.length ? '\n' : ''}**Held (nothing changed):**`);
  for (const { slug, to } of report.held) {
    lines.push(`- \`${href(slug)}\` → \`${href(to)}\` (the \`${to}\` walkthrough did not build in this run)`);
  }
  return lines.join('\n');
}
