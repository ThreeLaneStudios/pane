// Permanent self-test for `_press.ts` -- #632 Piece 2. Same technique
// `_fill.test.ts` already established (see that file's own header for
// why `eval`-backed `evaluate()` is standing in for the socket round
// trip, not mocking `universalPress`'s own logic): the generated script
// string runs for real, against a real jsdom DOM, every time this runs.
import { describe, it, expect, afterEach } from 'vitest';
import { parseKeySpec, universalPress, PRESS_NO_ELEMENT_MARKER, type EvaluatablePage } from './_press';

const jsdomPage: EvaluatablePage = {
  evaluate: <T>(script: string) => Promise.resolve(eval(script) as T),
};

function mount(el: Element): void {
  document.body.appendChild(el);
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('parseKeySpec', () => {
  it('parses a bare named key with no modifiers', () => {
    expect(parseKeySpec('Enter')).toEqual({
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
    });
  });

  it('parses "Escape"/"Esc" the same way', () => {
    expect(parseKeySpec('Escape').key).toBe('Escape');
    expect(parseKeySpec('Esc').key).toBe('Escape');
  });

  it('parses a single printable character, deriving a letter code', () => {
    expect(parseKeySpec('k')).toEqual({
      key: 'k',
      code: 'KeyK',
      keyCode: 75,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
    });
  });

  it('parses a single digit, deriving a digit code', () => {
    expect(parseKeySpec('5')).toEqual({
      key: '5',
      code: 'Digit5',
      keyCode: 53,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
    });
  });

  it('parses "Control+k" (#624\'s own motivating case) into ctrlKey + the bare key', () => {
    expect(parseKeySpec('Control+k')).toEqual({
      key: 'k',
      code: 'KeyK',
      keyCode: 75,
      ctrlKey: true,
      shiftKey: false,
      altKey: false,
      metaKey: false,
    });
  });

  it('accepts "Ctrl", "Meta"/"Cmd"/"Command", "Alt"/"Option", and "Shift" as modifier aliases', () => {
    expect(parseKeySpec('Ctrl+a').ctrlKey).toBe(true);
    expect(parseKeySpec('Meta+a').metaKey).toBe(true);
    expect(parseKeySpec('Cmd+a').metaKey).toBe(true);
    expect(parseKeySpec('Command+a').metaKey).toBe(true);
    expect(parseKeySpec('Alt+a').altKey).toBe(true);
    expect(parseKeySpec('Option+a').altKey).toBe(true);
    expect(parseKeySpec('Shift+a').shiftKey).toBe(true);
  });

  it('stacks multiple modifiers', () => {
    const parsed = parseKeySpec('Control+Shift+k');
    expect(parsed.ctrlKey).toBe(true);
    expect(parsed.shiftKey).toBe(true);
    expect(parsed.key).toBe('k');
  });

  it('is case-preserving for the real key -- "Shift+K" sets key "K", never lowercased', () => {
    expect(parseKeySpec('Shift+K').key).toBe('K');
  });

  it('passes an unrecognized multi-character key name through verbatim, best-effort', () => {
    expect(parseKeySpec('F5')).toEqual({
      key: 'F5',
      code: 'F5',
      keyCode: 0,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      metaKey: false,
    });
  });

  it('throws naming the real problem on an empty spec', () => {
    expect(() => parseKeySpec('')).toThrow(/empty key spec/);
    expect(() => parseKeySpec('  ')).toThrow(/empty key spec/);
  });

  it('throws naming the real problem on an unrecognized modifier', () => {
    expect(() => parseKeySpec('Banana+k')).toThrow(/unrecognized modifier "Banana"/);
  });
});

describe('universalPress', () => {
  it('fires keydown then keyup on the resolved element, with the right key/code/keyCode', () => {
    const input = document.createElement('input');
    input.id = 'the-input';
    mount(input);

    const seen: { type: string; key: string; code: string; keyCode: number }[] = [];
    input.addEventListener('keydown', (e) => {
      const ke = e as KeyboardEvent;
      seen.push({ type: e.type, key: ke.key, code: ke.code, keyCode: ke.keyCode });
    });
    input.addEventListener('keyup', (e) => {
      const ke = e as KeyboardEvent;
      seen.push({ type: e.type, key: ke.key, code: ke.code, keyCode: ke.keyCode });
    });

    return universalPress(jsdomPage, `document.getElementById('the-input')`, 'Enter').then(() => {
      expect(seen.map((s) => s.type)).toEqual(['keydown', 'keyup']);
      expect(seen[0]).toEqual({ type: 'keydown', key: 'Enter', code: 'Enter', keyCode: 13 });
    });
  });

  it('focuses the element before dispatching', async () => {
    const input = document.createElement('input');
    input.id = 'the-input';
    mount(input);

    await universalPress(jsdomPage, `document.getElementById('the-input')`, 'Enter');

    expect(document.activeElement).toBe(input);
  });

  it('sets ctrlKey/metaKey/shiftKey/altKey on the dispatched event for a modifier combo', async () => {
    const div = document.createElement('div');
    div.id = 'the-target';
    div.tabIndex = 0;
    mount(div);

    let captured: KeyboardEvent | null = null;
    div.addEventListener('keydown', (e) => {
      captured = e as KeyboardEvent;
    });

    await universalPress(jsdomPage, `document.getElementById('the-target')`, 'Control+k');

    expect(captured).not.toBeNull();
    expect(captured!.key).toBe('k');
    expect(captured!.ctrlKey).toBe(true);
    expect(captured!.metaKey).toBe(false);
  });

  it('bubbles -- a document-level shortcut listener sees a press on a descendant (the global-shortcut case, #624)', async () => {
    let documentSaw = false;
    const handler = (e: Event) => {
      const ke = e as KeyboardEvent;
      if (ke.key === 'k' && ke.metaKey) documentSaw = true;
    };
    document.addEventListener('keydown', handler);
    try {
      mount(document.createElement('body')); // no-op mount; body already exists
      await universalPress(jsdomPage, `document.body`, 'Meta+k');
      expect(documentSaw).toBe(true);
    } finally {
      document.removeEventListener('keydown', handler);
    }
  });

  it('rejects with a message containing PRESS_NO_ELEMENT_MARKER when nothing resolved', async () => {
    await expect(
      universalPress(jsdomPage, `document.getElementById('does-not-exist')`, 'Enter'),
    ).rejects.toThrow(PRESS_NO_ELEMENT_MARKER);
  });
});
