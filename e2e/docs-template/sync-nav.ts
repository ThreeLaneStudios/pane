#!/usr/bin/env node
// #470 Coverage PR 1 -- generalizes journeys.yml's "Stage the takeover"
// nav.ts handling from a single hardcoded rename
// (`grep -q "title: 'Creating an agent'"` -> `sed`, with an `exit 1` if
// neither the old nor already-renamed title is found) into real,
// data-driven code: each journey declares its own `title` and
// `docsSection` (see `e2e/journeys/_runner.ts`'s `Journey` type); this
// script reads one entry per built journey and, for each one:
//
//   - If `nav.ts`'s named `docsSection` group already has a link at
//     `href`, and its `title` already matches: NO-OP (this is what makes
//     the already-landed "Creating an agent" rename a clean no-op on this
//     run, not a re-apply).
//   - If the group has a link at `href` with a DIFFERENT title: rename it
//     in place (the general case the old hardcoded rename only handled
//     for one specific href/title pair).
//   - If the group has no link at `href` at all: insert one, as the new
//     last entry in that group's `links` array. This is the case the old
//     step could never handle -- "a brand-new page with no existing nav
//     entry" -- and is this PR's actual blocking need (connect-anthropic/
//     connect-venice have no prior nav.ts entry to rename).
//   - If the named `docsSection` group doesn't exist in nav.ts at all:
//     hard failure (`exit 1`), same shape the old step used for its one
//     "neither string found" case -- this script inserts links into an
//     existing group; it never invents a new top-level docs-sidebar
//     section on its own.
//
// Usage: node sync-nav.ts --nav <path/to/nav.ts> --entries <path/to/entries.jsonl>
// `entries.jsonl` is one JSON object per line: {"href","title","docsSection"}.
// Prints one line per entry ("ADDED"/"RENAMED"/"NOACTION ... no change") and
// writes the (possibly unchanged) file back to `--nav` -- the caller
// decides whether to `git add` it based on its own diff, same as every
// other file this step stages.
import fs from 'node:fs';
import { parseArgs } from 'node:util';

type NavEntry = { href: string; title: string; docsSection: string };

function escapeForSingleQuoteLiteral(s: string): string {
  // nav.ts's own link/group literals are plain single-quoted strings with
  // no escape sequences anywhere today (confirmed by direct read) -- this
  // only guards against a future title/href containing a literal `'`,
  // which would otherwise produce invalid TypeScript.
  return s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

/** Finds the [start, end) character range of a DocGroup's own `links: [ ... ]`
 * array body (the content strictly between the brackets), given the
 * group's exact `title`. Requires `defaultOpen:` to appear between the
 * title and the array, so this can't accidentally match a DocLink whose
 * own `title` happens to equal a group's title string. */
function findGroupLinksBody(navText: string, groupTitle: string): { start: number; end: number } | null {
  const titleNeedle = `title: '${escapeForSingleQuoteLiteral(groupTitle)}'`;
  const titleIdx = navText.indexOf(titleNeedle);
  if (titleIdx === -1) return null;

  const afterTitle = navText.slice(titleIdx, titleIdx + 400);
  if (!/defaultOpen:/.test(afterTitle)) return null;

  const linksKeyIdx = navText.indexOf('links:', titleIdx);
  if (linksKeyIdx === -1) return null;
  const openBracketIdx = navText.indexOf('[', linksKeyIdx);
  if (openBracketIdx === -1) return null;

  let depth = 0;
  for (let i = openBracketIdx; i < navText.length; i++) {
    if (navText[i] === '[') depth++;
    else if (navText[i] === ']') {
      depth--;
      if (depth === 0) {
        return { start: openBracketIdx + 1, end: i };
      }
    }
  }
  return null;
}

/** Finds an existing `{ title: '...', href: '<href>' }` DocLink entry
 * (either field order) within `body` -- returns its [start, end) range
 * (the whole `{ ... }` object literal) and its current title, or `null`
 * if no link at that href exists in this body yet. */
function findLinkEntry(body: string, href: string): { start: number; end: number; currentTitle: string } | null {
  const hrefNeedle = `href: '${escapeForSingleQuoteLiteral(href)}'`;
  const hrefIdx = body.indexOf(hrefNeedle);
  if (hrefIdx === -1) return null;

  const entryStart = body.lastIndexOf('{', hrefIdx);
  const entryEnd = body.indexOf('}', hrefIdx);
  if (entryStart === -1 || entryEnd === -1) {
    throw new Error(`sync-nav: found "${hrefNeedle}" but could not find its enclosing { } -- nav.ts entry shape may have changed`);
  }
  const entryText = body.slice(entryStart, entryEnd + 1);
  const titleMatch = entryText.match(/title:\s*'([^']*)'/);
  if (!titleMatch) {
    throw new Error(`sync-nav: entry at ${hrefNeedle} has no title: '...' field -- nav.ts entry shape may have changed`);
  }
  return { start: entryStart, end: entryEnd + 1, currentTitle: titleMatch[1] };
}

/** The indentation used by this group's existing link entries -- read
 * from the body itself rather than hardcoded, so this still works if
 * nav.ts's own formatting style ever changes. Falls back to 6 spaces
 * (today's real indentation) only if the body has no existing entry to
 * read it from (an empty `links: []` group). */
function detectEntryIndent(body: string): string {
  const m = body.match(/\n(\s*)\{\s*title:/);
  return m ? m[1] : '      ';
}

function applyEntry(navText: string, entry: NavEntry): { navText: string; result: string } {
  const range = findGroupLinksBody(navText, entry.docsSection);
  if (!range) {
    throw new Error(
      `sync-nav: docs section "${entry.docsSection}" (declared by journey publishing to ${entry.href}) ` +
      `does not exist in nav.ts as a DocGroup -- add that group by hand first; this script inserts ` +
      `links into an existing section, it never invents a new one.`,
    );
  }
  const body = navText.slice(range.start, range.end);
  const existing = findLinkEntry(body, entry.href);

  if (existing) {
    if (existing.currentTitle === entry.title) {
      return { navText, result: `NOACTION ${entry.href} (title already '${entry.title}')` };
    }
    const newEntryText = body.slice(existing.start, existing.end).replace(
      /title:\s*'[^']*'/,
      `title: '${escapeForSingleQuoteLiteral(entry.title)}'`,
    );
    const newBody = body.slice(0, existing.start) + newEntryText + body.slice(existing.end);
    const newNavText = navText.slice(0, range.start) + newBody + navText.slice(range.end);
    return { navText: newNavText, result: `RENAMED ${entry.href} ('${existing.currentTitle}' -> '${entry.title}')` };
  }

  // Insert as the new last entry. Every existing entry before the last
  // one ends in `,`; the last one doesn't (matches nav.ts's own existing
  // style, confirmed by direct read) -- so inserting means adding a `,`
  // after whatever is currently the last entry, then the new entry
  // (itself with no trailing comma) right before the closing bracket.
  const indent = detectEntryIndent(body);
  const trimmedBody = body.replace(/\s+$/, '');
  const newLinkLiteral = `{ title: '${escapeForSingleQuoteLiteral(entry.title)}', href: '${escapeForSingleQuoteLiteral(entry.href)}' }`;
  const newBody = `${trimmedBody},\n${indent}${newLinkLiteral}\n    `;
  const newNavText = navText.slice(0, range.start) + newBody + navText.slice(range.end);
  return { navText: newNavText, result: `ADDED ${entry.href} ('${entry.title}' under "${entry.docsSection}")` };
}

function main(): void {
  const { values } = parseArgs({
    options: {
      nav: { type: 'string' },
      entries: { type: 'string' },
    },
  });
  if (!values.nav || !values.entries) {
    throw new Error('usage: sync-nav.ts --nav <path/to/nav.ts> --entries <path/to/entries.jsonl>');
  }

  let navText = fs.readFileSync(values.nav, 'utf8');
  const lines = fs.readFileSync(values.entries, 'utf8').split('\n').filter((l: string) => l.trim() !== '');

  for (const line of lines) {
    const entry = JSON.parse(line) as NavEntry;
    const applied = applyEntry(navText, entry);
    navText = applied.navText;
    console.log(`nav.ts: ${applied.result}`);
  }

  fs.writeFileSync(values.nav, navText);
}

main();
