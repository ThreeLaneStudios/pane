import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// #1144: All Projects scrolls in the Desk frame's body, under the frame's one rule. The page grows to
// its content (min-height, never height) and carries no scroll rule of its own.
const dir = resolve(__dirname);
const read = (f: string) => readFileSync(resolve(dir, f), 'utf8');
const style = (src: string) => /<style[^>]*>([\s\S]*)<\/style>/.exec(src)![1];
const rule = (css: string, selector: string) => {
  const m = new RegExp(`(^|\\n)\\s*${selector.replace(/\./g, '\\.')}\\s*\\{([^}]*)\\}`).exec(css);
  return m ? m[2] : '';
};

describe('ProjectsView scroll rule (#1144)', () => {
  const css = style(read('ProjectsView.svelte'));

  it('the page grows to its content: min-height 100%, no height', () => {
    const r = rule(css, '.all-projects-view');
    expect(r).toMatch(/min-height:\s*100%/);
    expect(r).not.toMatch(/(^|[;\s])height:\s*100%/);
  });

  it('the page has no scroll rule of its own', () => {
    expect(css).not.toMatch(/overflow(-y)?:\s*(auto|scroll)/);
    expect(css).not.toMatch(/max-height/);
    expect(read('ProjectsView.svelte')).not.toMatch(/scrollTop/);
  });

  it('the frame still scrolls All Projects: it is not a self-scrolling view', () => {
    const m = /SELF_SCROLLING_VIEWS[^=]*=\s*(\[[^\]]*\])/.exec(read('CanvasRenderer.svelte'));
    expect(m).not.toBeNull();
    expect(m![1].replace(/\s/g, '')).toBe("['kanban','note_editor','all_tasks','trash']");
  });

  it('the rule reader fails on a sample with a fixed height', () => {
    const bad = '.all-projects-view {\n height: 100%;\n}';
    expect(rule(bad, '.all-projects-view')).toMatch(/(^|[;\s])height:\s*100%/);
  });
});
