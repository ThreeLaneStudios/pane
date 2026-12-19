/**
 * DeskFrame.test.ts: #1139 PR 2 (part of #799, #1130), spec `docs/spec/home-views.md` §42.3.
 *
 * The frame is one box that is never keyed or remounted. The body inside it is
 * keyed by the page's identity: a new key is a new scroll box (so a new page
 * starts at the top by construction), and the same key keeps its place. jsdom
 * has no layout, so sizes are proven in the c65 real-engine tests; here is the
 * structure.
 */
import './_window-event-shim';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/svelte/svelte5';
import { tick } from 'svelte';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import DeskFrameHost from './_DeskFrameHost.svelte';
import { canvasState } from '$lib/stores/canvas';
import { projects } from '$lib/stores/app';

const frame = () => document.querySelector<HTMLElement>('[data-testid="desk-frame"]')!;
const body = () => document.querySelector<HTMLElement>('[data-testid="desk-frame-body"]')!;

beforeEach(() => {
  (globalThis as any).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  projects.set([{ id: 'p-1', name: 'Project One', parent_id: null, sort_order: 0, created_at: '', updated_at: '' }] as any);
  canvasState.set({ view: 'kanban', data: {}, context: { projectId: 'p-1', projectName: 'Project One' } } as any);
});
afterEach(() => {
  cleanup();
  projects.set([]);
  canvasState.set({ view: 'home', data: {}, context: {} } as any);
});

describe('DeskFrame structure', () => {
  it('has the frame and one body, with the test ids the tests and journeys use', () => {
    render(DeskFrameHost, { props: { pageKey: 'a' } });
    expect(frame()).not.toBeNull();
    expect(body()).not.toBeNull();
    expect(frame().contains(body())).toBe(true);
    expect(body().textContent).toContain('page content a');
  });

  it('a new page key builds a new body and keeps the very same frame', async () => {
    const { rerender } = render(DeskFrameHost, { props: { pageKey: 'a' } });
    const f = frame();
    const b = body();
    await rerender({ pageKey: 'b' });
    await tick();
    expect(frame(), 'the frame is never remounted').toBe(f);
    expect(body(), 'a new key is a new scroll box').not.toBe(b);
    expect(b.isConnected).toBe(false);
  });

  it('the same page key keeps the body, and its place', async () => {
    const { rerender } = render(DeskFrameHost, { props: { pageKey: 'a' } });
    const b = body();
    // jsdom has no layout: scrollTop is a plain recorded value.
    let top = 0;
    Object.defineProperty(b, 'scrollTop', { configurable: true, get: () => top, set: (v: number) => { top = v; } });
    b.scrollTop = 120;
    await rerender({ pageKey: 'a', text: 'changed' });
    await tick();
    expect(body()).toBe(b);
    expect(b.scrollTop).toBe(120);
    expect(b.textContent).toContain('changed');
  });

  it('a page that scrolls itself asks for scroll="self" and the body then clips instead of scrolling', async () => {
    const { rerender } = render(DeskFrameHost, { props: { pageKey: 'a', scroll: 'self' } });
    expect(body().classList.contains('desk-frame__body--self')).toBe(true);
    await rerender({ pageKey: 'b', scroll: 'frame' });
    await tick();
    expect(body().classList.contains('desk-frame__body--self')).toBe(false);
  });

  it('the band is drawn only when asked, and is the same band element across page keys', async () => {
    const { rerender } = render(DeskFrameHost, { props: { pageKey: 'a', band: false } });
    expect(document.querySelector('[data-testid="desk-band"]')).toBeNull();
    await rerender({ pageKey: 'a', band: true });
    await tick();
    const band = document.querySelector('[data-testid="desk-band"]');
    expect(band).not.toBeNull();
    // The band is a sibling before the body, not inside it: a page change never remounts it.
    expect(band!.parentElement).toBe(frame());
    expect(body().contains(band)).toBe(false);
    await rerender({ pageKey: 'b', band: true });
    await tick();
    expect(document.querySelector('[data-testid="desk-band"]')).toBe(band);
  });
});

describe('DeskFrame source: no stacking context, no scroll effect', () => {
  const src = readFileSync(resolve(__dirname, 'DeskFrame.svelte'), 'utf-8');
  const css = src.slice(src.indexOf('<style'));
  const code = src.slice(0, src.indexOf('<style')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');

  it('the frame and body start no stacking context (no z-index, transform, opacity, or filter), so popovers compare against the chat directly', () => {
    expect(css).not.toMatch(/z-index\s*:/);
    expect(css).not.toMatch(/\btransform\s*:/);
    expect(css).not.toMatch(/\bopacity\s*:/);
    expect(css).not.toMatch(/\bfilter\s*:/);
  });

  it('takes its edge, ground, and radius from tokens, never typed here', () => {
    expect(css).toMatch(/var\(--desk-frame-radius\)/);
    expect(css).toMatch(/var\(--desk-frame-border\)/);
    expect(css).toMatch(/var\(--desk-frame-bg\)/);
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css.replace(/1px solid/g, '')).not.toMatch(/\d+px/);
  });

  it('has no scroll effect, timer, or frame wait: the key is the whole rule', () => {
    expect(code).not.toMatch(/scrollTop|scrollTo|\$effect|setTimeout|requestAnimationFrame/);
  });
});

describe('DeskFrame arrival (#1139 PR 4): the new content arrives, arrival only', () => {
  const arrived = () => body().classList.contains('desk-arrive');

  it('the first page the frame draws does not carry the arrival (the Desk opening is #925)', () => {
    render(DeskFrameHost, { props: { pageKey: 'a' } });
    expect(arrived()).toBe(false);
  });

  it('a new page key gives the new body the arrival class, and the old body is gone at once (no exit, never two pages mounted)', async () => {
    const { rerender } = render(DeskFrameHost, { props: { pageKey: 'a' } });
    const old = body();
    await rerender({ pageKey: 'b' });
    await tick();
    expect(arrived()).toBe(true);
    expect(old.isConnected, 'the old page is not kept for an exit').toBe(false);
    expect(document.querySelectorAll('[data-testid="desk-frame-body"]')).toHaveLength(1);
  });

  it('the same page re-rendering keeps its body and does not replay the arrival', async () => {
    const { rerender } = render(DeskFrameHost, { props: { pageKey: 'a' } });
    await rerender({ pageKey: 'b' });
    await tick();
    const b = body();
    expect(arrived()).toBe(true);
    await rerender({ pageKey: 'b', text: 'changed' });
    await tick();
    expect(body(), 'the same element, so the animation cannot restart').toBe(b);
    expect(b.textContent).toContain('changed');
    await rerender({ pageKey: 'b', scroll: 'self' });
    await tick();
    expect(body()).toBe(b);
  });

  it('every later change arrives, including a return to an earlier page', async () => {
    const { rerender } = render(DeskFrameHost, { props: { pageKey: 'a' } });
    await rerender({ pageKey: 'b' });
    await tick();
    await rerender({ pageKey: 'a' });
    await tick();
    expect(arrived()).toBe(true);
    expect(body().textContent).toContain('page content a');
  });

  it('Home (nothing on the Desk) to a page, and a page back to Home, do not arrive: that is the Desk opening and closing, #925', async () => {
    const { rerender } = render(DeskFrameHost, { props: { pageKey: 'home:', empty: true } });
    await rerender({ pageKey: 'kanban:p', empty: false });
    await tick();
    expect(arrived(), 'Home to a page').toBe(false);
    await rerender({ pageKey: 'home:', empty: true });
    await tick();
    expect(arrived(), 'a page to Home').toBe(false);
    await rerender({ pageKey: 'kanban:p', empty: false });
    await rerender({ pageKey: 'note_editor:p', empty: false });
    await tick();
    expect(arrived(), 'a page to another page').toBe(true);
  });

  it('the frame and the band are never given the arrival: only the body is', async () => {
    const { rerender } = render(DeskFrameHost, { props: { pageKey: 'a', band: true } });
    await rerender({ pageKey: 'b', band: true });
    await tick();
    expect(frame().classList.contains('desk-arrive')).toBe(false);
    expect(document.querySelector('[data-testid="desk-band"]')!.classList.contains('desk-arrive')).toBe(false);
    expect(document.querySelectorAll('.desk-arrive')).toHaveLength(1);
  });
});

describe('DeskFrame motion (#925 B): the frame opens and leaves, the body arrives, never both', () => {
  it('motion="opening" puts desk-opening on the frame and nothing on the body', () => {
    render(DeskFrameHost, { props: { pageKey: 'a', motion: 'opening' } });
    expect(frame().classList.contains('desk-opening')).toBe(true);
    expect(frame().classList.contains('desk-leaving')).toBe(false);
    expect(body().className).not.toMatch(/desk-(opening|leaving|arrive)/);
  });

  it('motion="leaving" puts desk-leaving on the frame and not desk-opening', () => {
    render(DeskFrameHost, { props: { pageKey: 'a', motion: 'leaving' } });
    expect(frame().classList.contains('desk-leaving')).toBe(true);
    expect(frame().classList.contains('desk-opening')).toBe(false);
  });

  it('motion="open", "closed", and no motion put neither class on the frame', () => {
    for (const motion of ['open', 'closed', undefined] as const) {
      cleanup();
      render(DeskFrameHost, { props: { pageKey: 'a', motion } });
      expect(frame().classList.contains('desk-opening'), String(motion)).toBe(false);
      expect(frame().classList.contains('desk-leaving'), String(motion)).toBe(false);
    }
  });

  it('a change of content in an open Desk still arrives on the body and puts no class on the frame', async () => {
    const { rerender } = render(DeskFrameHost, { props: { pageKey: 'a', motion: 'open' } });
    await rerender({ pageKey: 'b', motion: 'open' });
    await tick();
    expect(body().classList.contains('desk-arrive')).toBe(true);
    expect(frame().classList.contains('desk-opening')).toBe(false);
    expect(frame().classList.contains('desk-leaving')).toBe(false);
  });

  it('opening and a body arrival never both: Home to a page while opening gives the frame the class and the body none', async () => {
    const { rerender } = render(DeskFrameHost, { props: { pageKey: 'home:', empty: true, motion: 'closed' } });
    await rerender({ pageKey: 'kanban:p', empty: false, motion: 'opening' });
    await tick();
    expect(frame().classList.contains('desk-opening')).toBe(true);
    expect(body().classList.contains('desk-arrive')).toBe(false);
  });

  it('the frame class follows the prop through a reversal', async () => {
    const { rerender } = render(DeskFrameHost, { props: { pageKey: 'a', motion: 'opening' } });
    await rerender({ pageKey: 'a', motion: 'leaving' });
    await tick();
    expect(frame().classList.contains('desk-leaving')).toBe(true);
    expect(frame().classList.contains('desk-opening')).toBe(false);
    await rerender({ pageKey: 'a', motion: 'opening' });
    await tick();
    expect(frame().classList.contains('desk-opening')).toBe(true);
    expect(frame().classList.contains('desk-leaving')).toBe(false);
  });

  it('a body that arrived keeps its class when the page only changes how it scrolls (the animation is not cancelled)', async () => {
    const { rerender } = render(DeskFrameHost, { props: { pageKey: 'a' } });
    await rerender({ pageKey: 'b' });
    await tick();
    const b = body();
    expect(b.classList.contains('desk-arrive')).toBe(true);
    await rerender({ pageKey: 'b', scroll: 'self' });
    await tick();
    expect(body()).toBe(b);
    expect(b.classList.contains('desk-arrive')).toBe(true);
  });
});
