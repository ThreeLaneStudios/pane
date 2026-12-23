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
  // #925 (amendment 1, row R5): the cap is a token read by the one layout rule, not a
  // literal in the drag handler. #1223: it is half the window now, never a pixel number.
  it('D-5: the chat column is capped at half the window by the --chat-max-share token the layout rule reads, never a pixel cap', () => {
    const css = read('src/app.css');
    expect(css.match(/--chat-max-share:\s*[^;]+;/g) ?? []).toEqual(['--chat-max-share: 0.5;']);
    expect(css).not.toMatch(/--chat-max-width/);
    const source = read('src/routes/+page.svelte');
    // The layout code (the rule's call, the drag, the keys, the strip) sits
    // between two markers, found by the call to the rule.
    const start = source.indexOf('// #925 chat layout: start');
    const end = source.indexOf('// #925 chat layout: end');
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const layout = source.slice(start, end);
    expect(layout).toContain('resolveChatLayout(');
    expect(layout).toContain('function startResize');
    expect(layout).not.toMatch(/Math\.(min|max)\([^)]*\b\d+\b/);
    const script = source.slice(0, source.indexOf('</script>'));
    expect(script).not.toMatch(/\b(700|900)\b/);
  });

  it('ChatPanel.svelte has no onResetThread, new-thread button, or "Start a new conversation" confirm', () => {
    const source = read('src/lib/components/ChatPanel.svelte');
    expect(source).not.toContain('onResetThread');
    expect(source).not.toContain('new-thread-btn');
    expect(source).not.toContain("confirm('Start a new conversation");
  });
});
