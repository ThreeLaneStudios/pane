// Permanent self-test for `_driver.ts` -- #585 PR 2 of 4. Covers the pure
// logic directly: `parseQuery` (no DOM needed) and `READ_SCRIPT` (run
// against a real jsdom DOM via `eval`, same technique `_fill.test.ts`
// already established for exercising a webview-bound script string
// outside a real webview -- see that file's own header for why `eval`
// here is standing in for the socket round trip, not mocking the script's
// own logic).
import { describe, it, expect, afterEach } from 'vitest';
import { parseQuery, resolveQuery, READ_SCRIPT, VERBS, isKnownVerb, assertUnambiguous, runVerb, type ReadResult } from './_driver';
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

  it('#641: reports a boolean "checked" field from aria-checked for a radio, and omits it entirely for a plain button', () => {
    mount(
      '<button role="radio" aria-checked="true" data-testid="r1">On</button>' +
        '<button role="radio" aria-checked="false" data-testid="r2">Off</button>' +
        '<button data-testid="plain">Plain</button>',
    );
    document.querySelectorAll('button').forEach((el) => {
      (el as HTMLElement).getBoundingClientRect = () =>
        ({ x: 0, y: 0, width: 80, height: 30, top: 0, left: 0, right: 80, bottom: 30 }) as DOMRect;
    });

    const result = evalReadScript();
    const byTestId = (id: string) => result.elements.find((e) => e.query === `testid=${id}`);
    expect(byTestId('r1')?.checked).toBe(true);
    expect(byTestId('r2')?.checked).toBe(false);
    expect(byTestId('plain')?.checked).toBeUndefined();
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

describe('runVerb("click") -- #641 (click must accept the exact text= query read reports for a radio whose label spans child elements)', () => {
  /** The real shape (`AgentPickerRows.svelte`/`AgentCreateOverlay.svelte`,
   * confirmed against the source, not invented): a `role="radio"` button
   * whose visible text is split across sibling `<span>` children, with
   * no text node directly under the button itself -- the exact DOM
   * `@srsholmes/tauri-playwright`'s own `getByText` (direct-child-text-
   * only) can never match, which is the literal #641 bug. */
  function mountRadioGroup(): void {
    // A literal whitespace text node between the two <span>s -- the same
    // shape Svelte's own compiled markup leaves between adjacent sibling
    // elements from the template source's indentation/newlines (confirmed
    // against `AgentPickerRows.svelte` directly) -- is what makes
    // `compact(el.textContent)` read "JU Juno" rather than "JUJuno".
    // jsdom has no `innerText` (not undefined-checked away, genuinely
    // absent), so the broadened match's `el.textContent` fallback is
    // exactly what this test exercises, same as the real webview would
    // reach for an element whose layout engine isn't available either.
    mount(
      '<div role="radiogroup">' +
        '<button role="radio" aria-checked="true" data-sel><span>SA</span> <span>Scout</span></button>' +
        '<button role="radio" aria-checked="false" data-sel><span>JU</span> <span>Juno</span></button>' +
        '</div>',
    );
    document.querySelectorAll('[role="radio"]').forEach((el) => {
      (el as HTMLElement).getBoundingClientRect = () =>
        ({ x: 0, y: 0, width: 160, height: 40, top: 0, left: 0, right: 160, bottom: 40 }) as DOMRect;
      // jsdom implements no real layout engine, so `scrollIntoView`
      // (real in every browser `universalClick` targets) doesn't exist
      // at all here -- stubbed as a no-op purely so this test can run
      // under jsdom; not something `universalClick` itself needed
      // changed.
      (el as HTMLElement).scrollIntoView = () => {};
    });
  }

  it('resolves and clicks the SAME query read\'s own queryFor() would emit for the radio -- the library\'s native getByText cannot match this element at all', async () => {
    mountRadioGroup();
    const juno = document.querySelectorAll('[role="radio"]')[1] as HTMLElement;
    let clicked = 0;
    juno.onclick = () => {
      clicked += 1;
    };
    // The exact string `queryFor()` (JS_SHARED_HELPERS) would compute for
    // this element: compact(innerText) across both child <span>s.
    const query = 'text=JU Juno';

    const result = await runVerb(fakeEvalPage(), 'click', [query]);

    expect(result).toEqual({ clicked: query });
    expect(clicked).toBe(1);
  });

  it('refuses, still, when the SAME broadened query matches two real radios -- #641 does not reopen the #632 first-match-wins gap it closed', async () => {
    mount(
      '<div role="radiogroup">' +
        '<button role="radio" data-sel><span>SA</span> <span>Scout</span></button>' +
        '<button role="radio" data-sel><span>SA</span> <span>Scout</span></button>' +
        '</div>',
    );
    document.querySelectorAll('[role="radio"]').forEach((el) => {
      (el as HTMLElement).getBoundingClientRect = () =>
        ({ x: 0, y: 0, width: 160, height: 40, top: 0, left: 0, right: 160, bottom: 40 }) as DOMRect;
    });

    await expect(runVerb(fakeEvalPage(), 'click', ['text=SA Scout'])).rejects.toThrow(
      /matched 2 elements, refusing to guess which one/,
    );
  });

  it('throws a named error, not a hang, when the broadened query matches nothing real', async () => {
    mountRadioGroup();
    await expect(runVerb(fakeEvalPage(), 'click', ['text=does not exist anywhere'])).rejects.toThrow(
      /no element matched -- nothing to click/,
    );
  });

  it('a testid-carrying ANCESTOR of the radio does not become a false extra match just because its own full descendant text happens to contain the query -- caught live against the real app (ns-sheet/sessions-drawer/app-loaded all matched text=JU Juno llama3.2 before this guard existed)', async () => {
    mount(
      '<div data-testid="app-loaded">' +
        '<div data-testid="ns-sheet">' +
        '<div role="radiogroup">' +
        '<button role="radio" aria-checked="false" data-sel><span>JU</span> <span>Juno</span></button>' +
        '</div>' +
        '</div>' +
        '</div>',
    );
    document.querySelectorAll('[data-testid], [role="radio"]').forEach((el) => {
      (el as HTMLElement).getBoundingClientRect = () =>
        ({ x: 0, y: 0, width: 160, height: 40, top: 0, left: 0, right: 160, bottom: 40 }) as DOMRect;
      (el as HTMLElement).scrollIntoView = () => {};
    });

    const radio = document.querySelector('[role="radio"]') as HTMLElement;
    let clicked = 0;
    radio.onclick = () => {
      clicked += 1;
    };

    const result = await runVerb(fakeEvalPage(), 'click', ['text=JU Juno']);

    expect(result).toEqual({ clicked: 'text=JU Juno' });
    expect(clicked).toBe(1);
  });
});
