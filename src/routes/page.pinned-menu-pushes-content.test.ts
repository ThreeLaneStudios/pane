/**
 * #771 — a menu pinned open with the toggle moves the page over instead of
 * covering it. Hover-open still overlays (#3190, unchanged).
 *
 * Matt's ruling (2026-12-09, option B): replaces #502 ruling 2 ("overlay in
 * every open state") for the pinned case only. Pinned pushes at every width,
 * narrow included.
 *
 * Source-level assertions for the consumers jsdom cannot resolve (it does not
 * evaluate `var()` inside `width`/`left`). The mounted proof of the class, the
 * variable, hover, and the not-in-a-media-query check is in
 * `page.pinned-menu-render.test.ts`. House pattern as
 * `page.scheduled-panel-dock.test.ts`): jsdom has no CSS layout engine, and
 * #3190 bans width and position assertions, so this checks the wiring that
 * makes the push happen, not pixels.
 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// CSS comments in these files contain braces; strip them before matching rules.
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const rawPageSource = readFileSync(resolve(__dirname, '+page.svelte'), 'utf-8');
const pageSource = stripComments(rawPageSource);
const sidebarSource = stripComments(
  readFileSync(resolve(__dirname, '../lib/components/Sidebar.svelte'), 'utf-8')
);

function ruleBody(source: string, selectorPattern: RegExp): string | null {
  const m = source.match(selectorPattern);
  return m ? m[1] : null;
}

describe('#771 — pinned menu pushes the content', () => {
  it('.app carries a pinned class driven by $sidebarMenuOpen (the toggle), not by hover', () => {
    const appTag = pageSource.match(/<div class="app"[^>]*>/);
    expect(appTag).not.toBeNull();
    expect(appTag![0]).toMatch(/class:menu-pinned=\{\$sidebarMenuOpen\}/);
  });

  it('.app.menu-pinned widens the shared rail variable to the menu width', () => {
    const body = ruleBody(pageSource, /\.app\.menu-pinned\s*\{([^}]*)\}/);
    expect(body).not.toBeNull();
    expect(body).toMatch(/--sidebar-rail-width:\s*220px/);
  });

  it('the rest-state rail width stays 40px on .app (hover and closed do not push)', () => {
    const body = ruleBody(pageSource, /\n  \.app\s*\{([^}]*)\}/);
    expect(body).not.toBeNull();
    expect(body).toMatch(/--sidebar-rail-width:\s*40px/);
  });

  // #925 (amendment 1, row R1): the narrow slide-over is gone, so the Home
  // chat's `left` bound went with it. The chat is in flow after the rail
  // spacer at every width, so a pinned menu pushes it like everything else.
  it('the Home chat sits in flow after the rail spacer, at every width', () => {
    const mediaConditions = [...pageSource.matchAll(/@media\s*([^{]*)\{/g)].map((m) => m[1]);
    expect(mediaConditions.filter((c) => /max-width:\s*899px/.test(c))).toEqual([]);
    const rules = [...pageSource.matchAll(/([^{}]*)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1], body: m[2] }));
    const fixedChat = rules.filter((r) => r.sel.includes('.chat-panel') && /position:\s*fixed/.test(r.body));
    expect(fixedChat.map((r) => r.sel.trim())).toEqual([]);
    const homeLeft = rules.filter((r) => /\.chat-panel\.home-view/.test(r.sel) && /(^|[\s;])left\s*:/.test(r.body));
    expect(homeLeft.map((r) => r.sel.trim())).toEqual([]);
  });

  it('the spacer animates its width, so the push matches the menu grow', () => {
    const body = ruleBody(sidebarSource, /\.sidebar-rail-spacer\s*\{([^}]*)\}/);
    expect(body).not.toBeNull();
    expect(body).toMatch(/width:\s*var\(--sidebar-rail-width, 40px\)/);
    expect(body).toMatch(/transition:\s*width 0\.15s ease/);
  });

  it('hover still overlays: .sidebar stays absolute and .expanded sets no rail variable', () => {
    const sidebarBody = ruleBody(sidebarSource, /\n  \.sidebar\s*\{([^}]*)\}/);
    expect(sidebarBody).toMatch(/position:\s*absolute/);
    const expandedBody = ruleBody(sidebarSource, /\.sidebar\.expanded\s*\{([^}]*)\}/);
    expect(expandedBody).not.toBeNull();
    expect(expandedBody).not.toMatch(/--sidebar-rail-width/);
  });
});
