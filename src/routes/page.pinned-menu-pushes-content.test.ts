/**
 * #771 — a menu pinned open with the toggle moves the page over instead of
 * covering it. Hover-open still overlays (#3190, unchanged).
 *
 * Matt's ruling (2026-12-09, option B): replaces #502 ruling 2 ("overlay in
 * every open state") for the pinned case only. Pinned pushes at every width,
 * narrow included.
 *
 * Source-level assertions (same house pattern as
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

  it('the pinned rule is not wrapped in a media query, so it pushes at narrow widths too', () => {
    const idx = pageSource.indexOf('.app.menu-pinned');
    expect(idx).toBeGreaterThan(-1);
    const styleStart = pageSource.indexOf('<style>');
    const before = pageSource.slice(styleStart, idx);
    const opens = (before.match(/\{/g) || []).length;
    const closes = (before.match(/\}/g) || []).length;
    expect(opens).toBe(closes);
  });

  it('the rest-state rail width stays 40px on .app (hover and closed do not push)', () => {
    const body = ruleBody(pageSource, /\n  \.app\s*\{([^}]*)\}/);
    expect(body).not.toBeNull();
    expect(body).toMatch(/--sidebar-rail-width:\s*40px/);
  });

  it('the Home chat-panel left edge follows the shared variable at narrow widths', () => {
    expect(pageSource).toMatch(
      /\.chat-panel\.home-view\s*\{\s*left:\s*var\(--sidebar-rail-width, 40px\);/
    );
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
