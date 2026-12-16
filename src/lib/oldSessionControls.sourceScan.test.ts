/**
 * #905c (part of #799), spec `docs/spec/home-views.md` §42.8: the Sessions
 * drawer on Home and the session header on project pages are gone. The
 * switcher in the composer is the one session control. This scans the source
 * so neither comes back by an import, a mount, or a leftover hand-off.
 *
 * Red on the code before #905c: both component files exist, `+page.svelte`
 * imports the drawer and holds `chatSidebarRef`, and `ChatSidebar` exports
 * `handleSessionSwitch`.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(__dirname, '../..');
const SRC = join(ROOT, 'src');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

describe('the old session controls are gone (#905c)', () => {
  it('neither component file exists', () => {
    expect(existsSync(join(SRC, 'lib/components/SessionsDrawer.svelte'))).toBe(false);
    expect(existsSync(join(SRC, 'lib/components/SessionDropdownHeader.svelte'))).toBe(false);
  });

  it('no source file imports or mounts either component', () => {
    const offenders = walk(SRC)
      .filter((f) => /\.(svelte|ts)$/.test(f) && !f.endsWith('oldSessionControls.sourceScan.test.ts'))
      .filter((f) => {
        const src = readFileSync(f, 'utf8');
        return /from\s+['"][^'"]*(SessionsDrawer|SessionDropdownHeader)(\.svelte)?['"]/.test(src)
          || /<(SessionsDrawer|SessionDropdownHeader)[\s>/]/.test(src);
      });
    expect(offenders).toEqual([]);
  });

  it('+page.svelte and ChatPanel.svelte name neither, and keep no switch hand-off', () => {
    const page = read('src/routes/+page.svelte');
    const panel = read('src/lib/components/ChatPanel.svelte');
    for (const src of [page, panel]) {
      expect(src).not.toMatch(/SessionsDrawer|SessionDropdownHeader/);
    }
    expect(page).not.toMatch(/chatSidebarRef/);
    expect(panel).not.toMatch(/onSessionSwitch|showHeader|headerTitle/);
  });

  it('ChatSidebar no longer exports handleSessionSwitch or takes a showHeader prop', () => {
    const sidebar = read('src/lib/components/ChatSidebar.svelte');
    expect(sidebar).not.toMatch(/handleSessionSwitch|showHeader/);
  });
});

// Two pins that lived in the deleted `SessionDropdownHeader.test.ts` but are about
// files that stay, so they moved here rather than going with it.
describe('pins kept from the deleted header test (#905c)', () => {
  it('D-5: +page.svelte startResize caps the chat column at 900, not 700', () => {
    const source = read('src/routes/+page.svelte');
    const at = source.indexOf('function startResize');
    expect(at).toBeGreaterThan(-1);
    const block = source.slice(at, at + 400);
    expect(block).toContain('Math.min(900,');
    expect(block).not.toContain('Math.min(700,');
  });

  it('ChatPanel.svelte has no onResetThread, new-thread button, or "Start a new conversation" confirm', () => {
    const source = read('src/lib/components/ChatPanel.svelte');
    expect(source).not.toContain('onResetThread');
    expect(source).not.toContain('new-thread-btn');
    expect(source).not.toContain("confirm('Start a new conversation");
  });
});
