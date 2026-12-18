/**
 * WikiLink.autocomplete-above-chat.test.ts: #916 (part of #799), scope
 * amendment 1 §2.
 *
 * The `[[` autocomplete is appended to `document.body` with an inline style,
 * so its stacking is decided at the source, in `WikiLink.ts`, not by a
 * stylesheet. It must use the shared `--z-above-chat` value, which is
 * greater than the chat panel's z-index, so it paints over the open chat.
 *
 * Red at base: the inline value is the literal 1000, below the chat (1001).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { renderWidget, type SuggestionState } from './WikiLink';

const root = resolve(__dirname, '../../..');

function fakeView() {
  return { coordsAtPos: (_pos: number) => ({ top: 0, bottom: 20, left: 0, right: 0 }) };
}

const state: SuggestionState = {
  active: true,
  range: { from: 0, to: 2 },
  query: 'Pla',
  items: [{ title: 'Plan One' } as any],
  selectedIndex: 0,
};

function resolvedZ(inline: string): number | null {
  const css = readFileSync(resolve(root, 'src/app.css'), 'utf-8');
  const v = /^var\((--[\w-]+)\)$/.exec(inline.trim());
  if (!v) return /^\d+$/.test(inline.trim()) ? Number(inline) : null;
  const m = new RegExp(`${v[1]}:\\s*(\\d+)\\s*;`).exec(css);
  return m ? Number(m[1]) : null;
}

function chatZ(): number {
  const page = readFileSync(resolve(root, 'src/routes/+page.svelte'), 'utf-8');
  const rule = /(^|[}\s])\.chat-panel\s*\{([^}]*)\}/m.exec(page);
  const z = rule && /z-index:\s*(\d+)\s*;/.exec(rule[2]);
  expect(z, 'the chat panel has a numeric z-index').toBeTruthy();
  return Number(z![1]);
}

describe('wiki-link autocomplete above the chat (#916)', () => {
  it('the widget sets its inline z-index to the shared --z-above-chat value', () => {
    const widget = renderWidget(fakeView(), state)!;
    expect(widget).not.toBeNull();
    expect(widget.style.zIndex).toBe('var(--z-above-chat)');
  });

  it('that value resolves above the chat panel', () => {
    const widget = renderWidget(fakeView(), state)!;
    const z = resolvedZ(widget.style.zIndex);
    expect(z, `the widget's z-index resolves to a number (${widget.style.zIndex})`).not.toBeNull();
    expect(z!).toBeGreaterThan(chatZ());
  });
});
