// Permanent self-test for `_driver.ts` -- #585 PR 2 of 4. Covers the pure
// logic directly: `parseQuery` (no DOM needed) and `READ_SCRIPT` (run
// against a real jsdom DOM via `eval`, same technique `_fill.test.ts`
// already established for exercising a webview-bound script string
// outside a real webview -- see that file's own header for why `eval`
// here is standing in for the socket round trip, not mocking the script's
// own logic).
import { describe, it, expect, afterEach } from 'vitest';
import { parseQuery, resolveQuery, READ_SCRIPT, VERBS, isKnownVerb, assertUnambiguous, type ReadResult } from './_driver';
import type { TauriPage } from '@srsholmes/tauri-playwright';

describe('VERBS / isKnownVerb (#632: select, press)', () => {
  it('lists exactly the six verbs this tool supports -- no hover', () => {
    expect(VERBS).toEqual(['read', 'click', 'fill', 'select', 'press', 'screenshot']);
  });

  it('accepts "select" and "press" as known verbs; still refuses "hover"', () => {
    expect(isKnownVerb('select')).toBe(true);
    expect(isKnownVerb('press')).toBe(true);
    expect(isKnownVerb('hover')).toBe(false);
  });
});

describe('parseQuery', () => {
  it('splits a recognized prefix from its value', () => {
    expect(parseQuery('testid=ns-start-btn')).toEqual({ kind: 'testid', value: 'ns-start-btn' });
    expect(parseQuery('title=Settings')).toEqual({ kind: 'title', value: 'Settings' });
    expect(parseQuery('text=+ New agent')).toEqual({ kind: 'text', value: '+ New agent' });
    expect(parseQuery('placeholder=Search')).toEqual({ kind: 'placeholder', value: 'Search' });
    expect(parseQuery('label=Email')).toEqual({ kind: 'label', value: 'Email' });
    expect(parseQuery('css=.sidebar')).toEqual({ kind: 'css', value: '.sidebar' });
  });

  it('splits "role=<role>:<name>" into role and name', () => {
    expect(parseQuery('role=button:Settings')).toEqual({ kind: 'role', role: 'button', name: 'Settings' });
  });

  it('treats a bare "role=<role>" (no colon) as a role with no name filter', () => {
    expect(parseQuery('role=button')).toEqual({ kind: 'role', role: 'button' });
  });

  it('treats a string with no "=" at all as a plain CSS selector', () => {
    expect(parseQuery('.sidebar')).toEqual({ kind: 'css', value: '.sidebar' });
    expect(parseQuery('button.ns-start-btn')).toEqual({ kind: 'css', value: 'button.ns-start-btn' });
  });

  it('treats an unrecognized prefix as a plain CSS selector over the WHOLE original string -- never drops the part before "="', () => {
    expect(parseQuery('[data-x="y"]')).toEqual({ kind: 'css', value: '[data-x="y"]' });
  });
});

describe('resolveQuery', () => {
  /** A minimal double exposing only the `getBy*` methods `resolveQuery`
   * actually calls -- each returns a distinct sentinel so this test can
   * assert the CORRECT method was called with the correct argument(s),
   * not merely that some locator came back. */
  function fakePage(): TauriPage {
    const sentinel = (name: string) => ({ __sentinel: name }) as unknown as ReturnType<TauriPage['locator']>;
    return {
      getByTestId: (v: string) => sentinel(`testid:${v}`),
      getByTitle: (v: string) => sentinel(`title:${v}`),
      getByText: (v: string) => sentinel(`text:${v}`),
      getByPlaceholder: (v: string) => sentinel(`placeholder:${v}`),
      getByLabel: (v: string) => sentinel(`label:${v}`),
      getByRole: (role: string, options?: { name?: string }) => sentinel(`role:${role}:${options?.name ?? ''}`),
    } as unknown as TauriPage;
  }

  it('dispatches each query kind to its matching getBy* method', () => {
    const page = fakePage();
    expect(resolveQuery(page, { kind: 'testid', value: 'ns-start-btn' })).toEqual({ locator: { __sentinel: 'testid:ns-start-btn' } });
    expect(resolveQuery(page, { kind: 'title', value: 'Settings' })).toEqual({ locator: { __sentinel: 'title:Settings' } });
    expect(resolveQuery(page, { kind: 'text', value: 'Go' })).toEqual({ locator: { __sentinel: 'text:Go' } });
    expect(resolveQuery(page, { kind: 'placeholder', value: 'Search' })).toEqual({ locator: { __sentinel: 'placeholder:Search' } });
    expect(resolveQuery(page, { kind: 'label', value: 'Email' })).toEqual({ locator: { __sentinel: 'label:Email' } });
    expect(resolveQuery(page, { kind: 'role', role: 'button', name: 'Settings' })).toEqual({
      locator: { __sentinel: 'role:button:Settings' },
    });
  });

  it('a css query never calls any getBy* method -- it is handed back as a bare selector', () => {
    const page = fakePage();
    expect(resolveQuery(page, { kind: 'css', value: '.sidebar' })).toEqual({ selector: '.sidebar' });
  });
});

/** Stands in for `tauriPage.evaluate` -- runs the real script string
 * against the real jsdom DOM this suite mounts, same shape
 * `_fill.test.ts`'s `jsdomPage` uses. */
function evalReadScript(): ReadResult {
  // eslint-disable-next-line no-eval
  return eval(READ_SCRIPT) as ReadResult;
}

function mount(html: string): void {
  document.body.innerHTML = html;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('READ_SCRIPT -- the "read" verb\'s extraction logic (run against a real DOM)', () => {
  it('reports visible text and a visible button, with a testid-based query', () => {
    mount('<p>Hello world</p><button data-testid="go-btn">Go</button>');
    // jsdom lays out every element at 0x0 by default (no real layout
    // engine) -- `getBoundingClientRect` returning a real box is this
    // suite's job to fake, same approach any jsdom-based geometry test
    // in this repo already takes (`_frame.test.ts`, `_image.test.ts`).
    const btn = document.querySelector('button') as HTMLElement;
    btn.getBoundingClientRect = () => ({ x: 0, y: 0, width: 80, height: 30, top: 0, left: 0, right: 80, bottom: 30 }) as DOMRect;

    const result = evalReadScript();
    expect(result.text).toContain('Hello world');
    expect(result.elements).toHaveLength(1);
    expect(result.elements[0]).toEqual({ role: 'button', label: 'Go', query: 'testid=go-btn' });
  });

  it('skips a disabled element and an element with a zero-size box', () => {
    mount('<button id="disabled-one" disabled>Disabled</button><button id="zero-size">Zero</button>');
    const disabledBtn = document.getElementById('disabled-one') as HTMLElement;
    disabledBtn.getBoundingClientRect = () => ({ x: 0, y: 0, width: 80, height: 30, top: 0, left: 0, right: 80, bottom: 30 }) as DOMRect;
    const zeroBtn = document.getElementById('zero-size') as HTMLElement;
    zeroBtn.getBoundingClientRect = () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }) as DOMRect;

    const result = evalReadScript();
    expect(result.elements).toHaveLength(0);
  });

  it('prefers title, then placeholder, then text, as both the label and the emitted query when no data-testid is present', () => {
    mount('<button id="b" title="Settings">gear-icon</button>');
    const btn = document.getElementById('b') as HTMLElement;
    btn.getBoundingClientRect = () => ({ x: 0, y: 0, width: 24, height: 24, top: 0, left: 0, right: 24, bottom: 24 }) as DOMRect;

    const result = evalReadScript();
    expect(result.elements[0].label).toBe('Settings');
    expect(result.elements[0].query).toBe('title=Settings');
  });

  it('truncates the elements list at 40 and reports both the cap and the real total', () => {
    const buttons = Array.from({ length: 45 }, (_, i) => `<button data-testid="btn-${i}">Button ${i}</button>`).join('');
    mount(buttons);
    document.querySelectorAll('button').forEach((el) => {
      (el as HTMLElement).getBoundingClientRect = () =>
        ({ x: 0, y: 0, width: 80, height: 30, top: 0, left: 0, right: 80, bottom: 30 }) as DOMRect;
    });

    const result = evalReadScript();
    expect(result.elementCountTotal).toBe(45);
    expect(result.elements).toHaveLength(40);
    expect(result.elementsTruncated).toBe(true);
  });

  it('truncates the page text at 2000 characters and reports it', () => {
    mount(`<p>${'a'.repeat(3000)}</p>`);
    const result = evalReadScript();
    expect(result.textTruncated).toBe(true);
    expect(result.text.length).toBe(2001); // 2000 chars + the trailing ellipsis mark
  });
});

/** `assertUnambiguous`'s own generated script runs for real against a
 * real jsdom DOM here -- the same `eval`-backed `evaluate()` technique
 * `_fill.test.ts`/`_press.test.ts` already established, standing in only
 * for the socket round trip, never mocking the ambiguity logic itself
 * (#632 Piece 3). */
function fakeEvalPage(): TauriPage {
  return { evaluate: <T>(script: string) => Promise.resolve(eval(script) as T) } as unknown as TauriPage;
}

describe('assertUnambiguous -- #632 Piece 3 (ambiguity detection)', () => {
  it('is a no-op when a testid query matches exactly one real, visible element', async () => {
    mount('<button data-testid="send-btn">Send</button>');
    const btn = document.querySelector('button') as HTMLElement;
    btn.getBoundingClientRect = () => ({ x: 0, y: 0, width: 80, height: 30, top: 0, left: 0, right: 80, bottom: 30 }) as DOMRect;

    await expect(
      assertUnambiguous(fakeEvalPage(), 'testid=send-btn', { kind: 'testid', value: 'send-btn' }),
    ).resolves.toBeUndefined();
  });

  it('is a no-op when a query matches nothing -- the caller\'s own "not found" handling runs unchanged', async () => {
    mount('<div></div>');
    await expect(
      assertUnambiguous(fakeEvalPage(), 'testid=does-not-exist', { kind: 'testid', value: 'does-not-exist' }),
    ).resolves.toBeUndefined();
  });

  it('throws, naming the query and listing every real match, for a text query matching two visible elements -- the exact #632 "text=Send" shape (a Send button AND a "Send proposal" task card)', async () => {
    mount('<button data-testid="send-btn">Send</button><div class="task-card">Send proposal</div>');
    document.querySelectorAll('button, div.task-card').forEach((el) => {
      (el as HTMLElement).getBoundingClientRect = () =>
        ({ x: 0, y: 0, width: 80, height: 30, top: 0, left: 0, right: 80, bottom: 30 }) as DOMRect;
    });

    const query = { kind: 'text' as const, value: 'Send' };
    await expect(assertUnambiguous(fakeEvalPage(), 'text=Send', query)).rejects.toThrow(
      /matched 2 elements, refusing to guess which one/,
    );
    await expect(assertUnambiguous(fakeEvalPage(), 'text=Send', query)).rejects.toThrow(/testid=send-btn/);
  });

  it('throws for a css query matching several real elements (a bare selector is not exempt from the guard)', async () => {
    mount('<button class="btn">One</button><button class="btn">Two</button><button class="btn">Three</button>');
    document.querySelectorAll('.btn').forEach((el) => {
      (el as HTMLElement).getBoundingClientRect = () =>
        ({ x: 0, y: 0, width: 80, height: 30, top: 0, left: 0, right: 80, bottom: 30 }) as DOMRect;
    });

    await expect(
      assertUnambiguous(fakeEvalPage(), 'css=.btn', { kind: 'css', value: '.btn' }),
    ).rejects.toThrow(/matched 3 elements/);
  });

  it('does not count a hidden (zero-size) duplicate as ambiguous -- only real, visible, enabled matches count', async () => {
    mount('<button data-testid="add-btn">Add</button><button data-testid="add-btn-ghost" style="display:none">Add</button>');
    const visible = document.querySelector('[data-testid="add-btn"]') as HTMLElement;
    visible.getBoundingClientRect = () => ({ x: 0, y: 0, width: 80, height: 30, top: 0, left: 0, right: 80, bottom: 30 }) as DOMRect;
    const hidden = document.querySelector('[data-testid="add-btn-ghost"]') as HTMLElement;
    hidden.getBoundingClientRect = () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0 }) as DOMRect;

    await expect(
      assertUnambiguous(fakeEvalPage(), 'text=Add', { kind: 'text', value: 'Add' }),
    ).resolves.toBeUndefined();
  });

  it('does not count a disabled duplicate as ambiguous', async () => {
    mount('<button data-testid="save-btn">Save</button><button data-testid="save-btn-disabled" disabled>Save</button>');
    document.querySelectorAll('button').forEach((el) => {
      (el as HTMLElement).getBoundingClientRect = () =>
        ({ x: 0, y: 0, width: 80, height: 30, top: 0, left: 0, right: 80, bottom: 30 }) as DOMRect;
    });

    await expect(
      assertUnambiguous(fakeEvalPage(), 'text=Save', { kind: 'text', value: 'Save' }),
    ).resolves.toBeUndefined();
  });

  it('throws for a label query matching two labeled controls (the #632 "text=Sable" agent-list-vs-picker shape, generalized to <label>)', async () => {
    mount(
      '<label for="a">Model</label><select id="a"></select>' +
      '<label for="b">Model</label><select id="b"></select>',
    );
    document.querySelectorAll('select').forEach((el) => {
      (el as HTMLElement).getBoundingClientRect = () =>
        ({ x: 0, y: 0, width: 80, height: 30, top: 0, left: 0, right: 80, bottom: 30 }) as DOMRect;
    });

    await expect(
      assertUnambiguous(fakeEvalPage(), 'label=Model', { kind: 'label', value: 'Model' }),
    ).rejects.toThrow(/matched 2 elements/);
  });

  it('throws for a role query (with a name filter) matching two elements', async () => {
    mount(
      '<div role="tab" aria-label="Settings">A</div><div role="tab" aria-label="Settings">B</div>',
    );
    document.querySelectorAll('[role="tab"]').forEach((el) => {
      (el as HTMLElement).getBoundingClientRect = () =>
        ({ x: 0, y: 0, width: 80, height: 30, top: 0, left: 0, right: 80, bottom: 30 }) as DOMRect;
    });

    await expect(
      assertUnambiguous(fakeEvalPage(), 'role=tab:Settings', { kind: 'role', role: 'tab', name: 'Settings' }),
    ).rejects.toThrow(/matched 2 elements/);
  });

  it('caps the listed matches at 6 and reports "...and N more" for the rest', async () => {
    const buttons = Array.from({ length: 9 }, (_, i) => `<button data-testid="btn-${i}">Row</button>`).join('');
    mount(buttons);
    document.querySelectorAll('button').forEach((el) => {
      (el as HTMLElement).getBoundingClientRect = () =>
        ({ x: 0, y: 0, width: 80, height: 30, top: 0, left: 0, right: 80, bottom: 30 }) as DOMRect;
    });

    await expect(
      assertUnambiguous(fakeEvalPage(), 'text=Row', { kind: 'text', value: 'Row' }),
    ).rejects.toThrow(/matched 9 elements.*and 3 more/s);
  });
});
