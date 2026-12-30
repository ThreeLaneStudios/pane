// #1409: self-test for `_context_menu.ts`, the runner's right-click
// primitive (docs/spec/testing.md §25.13). jsdom, a real listener, the real
// generated script. It cannot prove the real webview opens a menu; the
// walkthroughs prove that.
import { describe, it, expect, afterEach } from 'vitest';
import {
  openContextMenu,
  CONTEXT_MENU_TARGET_MISSING_MARKER,
  CONTEXT_MENU_TARGET_AMBIGUOUS_MARKER,
  type EvaluatablePage,
} from './_context_menu';

const jsdomPage: EvaluatablePage = {
  evaluate: <T>(script: string) => Promise.resolve(eval(script) as T),
};

afterEach(() => {
  document.body.innerHTML = '';
});

function row(text: string): HTMLDivElement {
  const el = document.createElement('div');
  el.className = 'row';
  el.textContent = text;
  el.getBoundingClientRect = () => ({ left: 10, top: 20, width: 100, height: 40 }) as DOMRect;
  document.body.appendChild(el);
  return el;
}

function listen(): MouseEvent[] {
  const seen: MouseEvent[] = [];
  document.body.addEventListener('contextmenu', (e) => seen.push(e as MouseEvent), { once: true });
  return seen;
}

describe('openContextMenu', () => {
  it('sends a cancelable, bubbling contextmenu just above the lower edge of the element, centre x', async () => {
    const el = row('App Launch');
    const seen = listen();
    await openContextMenu(jsdomPage, '.row');
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeInstanceOf(MouseEvent);
    expect(seen[0].target).toBe(el);
    expect([seen[0].clientX, seen[0].clientY, seen[0].button]).toEqual([60, 59, 2]);
    expect(seen[0].cancelable).toBe(true);
  });

  it('picks the one element whose text matches exactly', async () => {
    row('App Launch notes');
    const wanted = row('  App Launch  ');
    const seen = listen();
    await openContextMenu(jsdomPage, '.row', 'App Launch');
    expect(seen.map((e) => e.target)).toEqual([wanted]);
  });

  it('fails by name on no match, and sends nothing', async () => {
    row('App Launch');
    const seen = listen();
    await expect(openContextMenu(jsdomPage, '.row', 'Newsletter')).rejects.toThrow(
      new RegExp(`${CONTEXT_MENU_TARGET_MISSING_MARKER}.*Newsletter`),
    );
    expect(seen).toHaveLength(0);
  });

  it('fails by name on two matches, and sends nothing', async () => {
    row('App Launch');
    row('App Launch');
    const seen = listen();
    await expect(openContextMenu(jsdomPage, '.row', 'App Launch')).rejects.toThrow(
      CONTEXT_MENU_TARGET_AMBIGUOUS_MARKER,
    );
    expect(seen).toHaveLength(0);
  });
});
