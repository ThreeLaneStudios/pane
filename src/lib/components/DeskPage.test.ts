/**
 * #1221 (part of #799), spec `docs/spec/home-views.md` §42.3: one page size. A centred Desk page
 * (the due list, Jobs, Trash, the search results, Getting started) is sized by `DeskPage.svelte` and the `--page-*`
 * tokens in `app.css`, and by nothing else. jsdom has no layout, so what the column measures is
 * proven in `tests/e2e/c65-sidebar-overlay-visual.spec.ts`; here are the source rules.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte/svelte5';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRawSnippet } from 'svelte';

const read = (rel: string) => {
  const path = resolve(__dirname, rel);
  return existsSync(path) ? readFileSync(path, 'utf-8') : '';
};
const css = read('../../app.css');
const sources: Record<string, string> = {
  DeskPage: read('DeskPage.svelte'),
  DueTodayView: read('DueTodayView.svelte'),
  ScheduledPanel: read('ScheduledPanel.svelte'),
  Trash: read('Trash.svelte'),
  CanvasRenderer: read('CanvasRenderer.svelte'),
  GettingStarted: read('GettingStarted.svelte'),
};
const PAGES = ['DueTodayView', 'ScheduledPanel', 'Trash', 'CanvasRenderer', 'GettingStarted'];

/** The rules of a component's style block, one per selector of each list. */
function rules(source: string): Array<{ selector: string; body: string }> {
  const style = source.slice(source.indexOf('<style')).replace(/^<style[^>]*>/, '').replace(/\/\*[\s\S]*?\*\//g, '');
  return Array.from(style.matchAll(/([^{}]+)\{([^{}]*)\}/g)).flatMap((m) =>
    m[1].split(',').map((s) => ({ selector: s.trim().replace(/\s+/g, ' '), body: m[2] })),
  );
}

/** The page's own boxes, whose width and side room are the column's to set, and its rows' text. */
const BOXES: Record<string, string[]> = {
  DueTodayView: ['.due__block', '.due__row'],
  ScheduledPanel: ['.jobs-block'],
  Trash: ['.subtitle', '.trash-content', '.trash-item'],
  CanvasRenderer: ['.search-results-view'],
  GettingStarted: ['.gs__progress', '.gs__list', '.gs__row'],
};
const TEXT: Record<string, string[]> = {
  DueTodayView: ['.due__heading', '.due__date', '.due__summary', '.due__state', '.due__title', '.due__note', '.due__project', '.due__pill'],
  ScheduledPanel: ['.sp-tabs span', '.sc-t', '.sc-m', '.sc-r', '.lnk', '.review', '.jobs-page .sp-status', '.jobs-page .row-err'],
  Trash: ['.item-title', '.item-meta', '.restore-btn', '.delete-btn', '.empty-state h3', '.empty-state p'],
  CanvasRenderer: ['.search-results-view .section h3', '.search-results-view .note-title', '.search-results-view .note-meta'],
  GettingStarted: ['.gs__title', '.gs__subtitle', '.gs__status', '.gs__state'],
};
const BOX_PROPS = /^(font-size|width|max-width|padding|padding-block|padding-inline|padding-left|padding-right|padding-top|padding-bottom)$/;
const TEXT_PROPS = /^font-size$/;

/** Every width, side, or text size a page types for itself instead of naming a token. */
function typedSizes(files: Record<string, string>): string[] {
  const out: string[] = [];
  for (const [selectors, props] of [[BOXES, BOX_PROPS], [TEXT, TEXT_PROPS]] as const) {
    for (const [file, list] of Object.entries(selectors)) {
      const all = rules(files[file]);
      for (const selector of list) {
        for (const rule of all.filter((r) => r.selector === selector)) {
          for (const decl of rule.body.split(';')) {
            const at = decl.indexOf(':');
            if (at < 0) continue;
            const prop = decl.slice(0, at).trim();
            const value = decl.slice(at + 1).trim();
            if (props.test(prop) && /\d*\.?\d+(px|rem|em)\b/.test(value)) out.push(`${file} ${selector} { ${prop}: ${value} }`);
          }
        }
      }
    }
  }
  return out;
}

/** Every colour Trash types for itself, every Jobs token it reads, and every text colour dimmer than --fg-2, in its style. */
function trashProblems(source: string): string[] {
  const style = source.slice(source.indexOf('<style')).replace(/\/\*[\s\S]*?\*\//g, '');
  return [
    ...Array.from(style.matchAll(/#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/g), (m) => `a typed colour: ${m[0]}`),
    ...Array.from(new Set(Array.from(style.matchAll(/--jobs-[a-z-]+/g), (m) => m[0])), (t) => `a Jobs token: ${t}`),
    ...Array.from(style.matchAll(/--fg-3\b|--fg-4\b|--text-tertiary\b/g), (m) => `dim text: ${m[0]}`),
  ];
}

afterEach(cleanup);

describe('#1221 one page size', () => {
  it('#1221 the page sizes are tokens: no page types a width, side, or text size', () => {
    // app.css holds the numbers, once.
    for (const token of ['--page-max-width', '--page-pad-x', '--page-pad-top', '--page-gap', '--page-text-title', '--page-text-name', '--page-text-meta', '--page-text-lead', '--page-row-pad-y', '--board-pad-x']) {
      expect(css, `${token} is declared in app.css`).toMatch(new RegExp(`^\\s*${token}:`, 'm'));
    }
    // The old per-page sizes are gone.
    for (const token of ['--due-block-max-width', '--due-block-top-grow', '--due-pad-x', '--jobs-block-max-width', '--jobs-block-pad-top']) {
      expect(css, `${token} is gone from app.css`).not.toContain(`${token}:`);
    }
    // DeskPage sizes by tokens alone.
    const style = sources.DeskPage.slice(sources.DeskPage.indexOf('<style'));
    expect(style, 'DeskPage has a style').toContain('var(--page-max-width)');
    expect(style.match(/\d*\.?\d+(px|rem|em)\b/g) ?? [], 'DeskPage types no length').toEqual([]);
    // Every centred page is drawn through it, and every rule the scan reads exists.
    for (const page of PAGES) expect(sources[page], `${page} draws a DeskPage`).toContain('<DeskPage');
    for (const [file, selectors] of [...Object.entries(BOXES), ...Object.entries(TEXT)]) {
      const have = new Set(rules(sources[file]).map((r) => r.selector));
      for (const s of selectors) expect(have.has(s), `${file} has a rule for ${s}`).toBe(true);
    }
    expect(typedSizes(sources)).toEqual([]);
  });

  it('#1203 Trash types no colour and reads no Jobs token', () => {
    expect(trashProblems(sources.Trash)).toEqual([]);
  });

  it('#1222 Trash uses no dim text token', () => {
    expect(trashProblems(sources.Trash).filter((p) => p.startsWith('dim text'))).toEqual([]);
    const injected = sources.Trash.replace('</style>', '.a { color: var(--fg-3); } .b { color: var(--fg-4); } .c { color: var(--text-tertiary); }\n</style>');
    expect(trashProblems(injected), 'injection proof').toEqual(['dim text: --fg-3', 'dim text: --fg-4', 'dim text: --text-tertiary']);
  });

  it('the Trash scan reports a typed colour and a Jobs token (injection proof)', () => {
    const injected = sources.Trash.replace('</style>', '.item-title { color: #123456; padding: var(--jobs-gap); }\n</style>');
    expect(trashProblems(injected)).toEqual(['a typed colour: #123456', 'a Jobs token: --jobs-gap']);
  });

  it('the scan reports a typed size put into a page (injection proof)', () => {
    const injected = { ...sources, Trash: sources.Trash.replace('</style>', '.item-title { font-size: 16px; }\n</style>') };
    expect(typedSizes(injected)).toContain('Trash .item-title { font-size: 16px }');
  });
});

describe('DeskPage', () => {
  const child = () => createRawSnippet(() => ({ render: () => '<p>hello</p>' }));
  async function column(props: Record<string, unknown>) {
    const DeskPage = (await import(/* @vite-ignore */ './DeskPage.svelte')).default;
    const { container } = render(DeskPage, { props: { children: child(), ...props } });
    return container.querySelector('[data-testid="desk-page-column"]') as HTMLElement;
  }

  it('draws its children in the one column', async () => {
    const el = await column({});
    expect(el.textContent).toContain('hello');
    expect(el.classList.contains('desk-page__column--continues')).toBe(false);
    expect(el.classList.contains('desk-page__column--followed')).toBe(false);
  });

  it('a column that follows another, or is followed, says so, so the page is not spaced twice', async () => {
    const el = await column({ continues: true, followed: true });
    expect(el.classList.contains('desk-page__column--continues')).toBe(true);
    expect(el.classList.contains('desk-page__column--followed')).toBe(true);
  });
});
