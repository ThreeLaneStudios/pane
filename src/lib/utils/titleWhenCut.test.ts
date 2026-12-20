/**
 * titleWhenCut.test.ts: #1151 (part of #799). A name the band cuts with an ellipsis shows its full
 * text as a native tooltip, and only while it is cut. jsdom has no layout, so the two widths are
 * set by hand; what the engine does with real boxes is proven in c65.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { titleWhenCut, isCut } from './titleWhenCut';

function node(scrollWidth: number, clientWidth: number): HTMLElement {
  const el = document.createElement('h2');
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scrollWidth });
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: clientWidth });
  return el;
}

let observers: { cb: () => void; observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[] = [];

beforeEach(() => {
  observers = [];
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
      constructor(public cb: () => void) {
        observers.push(this as never);
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('isCut', () => {
  it('is true only when the text is wider than the box by more than the rounding allowance', () => {
    expect(isCut(node(300, 200))).toBe(true);
    expect(isCut(node(200, 200))).toBe(false);
    expect(isCut(node(201, 200))).toBe(false);
    expect(isCut(node(202, 200))).toBe(true);
  });
});

describe('titleWhenCut', () => {
  it('sets the title to the full text while the node is cut', () => {
    const el = node(300, 200);
    titleWhenCut(el, 'A very long project name');
    expect(el.getAttribute('title')).toBe('A very long project name');
  });

  it('leaves no title attribute on a node that is not cut', () => {
    const el = node(200, 200);
    el.setAttribute('title', 'stale');
    titleWhenCut(el, 'Short');
    expect(el.hasAttribute('title')).toBe(false);
  });

  it('re-evaluates when the text changes', () => {
    const el = node(300, 200);
    const action = titleWhenCut(el, 'First long name');
    Object.defineProperty(el, 'scrollWidth', { configurable: true, value: 100 });
    action.update('Second');
    expect(el.hasAttribute('title')).toBe(false);
    Object.defineProperty(el, 'scrollWidth', { configurable: true, value: 400 });
    action.update('Third long name');
    expect(el.getAttribute('title')).toBe('Third long name');
  });

  it('re-evaluates when the node is resized, and disconnects on destroy', () => {
    const el = node(300, 200);
    const action = titleWhenCut(el, 'A long name');
    expect(observers).toHaveLength(1);
    expect(observers[0].observe).toHaveBeenCalledWith(el);
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: 400 });
    observers[0].cb();
    expect(el.hasAttribute('title')).toBe(false);
    action.destroy();
    expect(observers[0].disconnect).toHaveBeenCalledTimes(1);
  });
});
