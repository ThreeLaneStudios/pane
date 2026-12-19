/**
 * DeskFrame.motion.test.ts: #1139 PR 4 (part of #799), spec `docs/spec/home-views.md` §42.3.
 *
 * The motion is plain CSS in `src/app.css`, from named tokens that #925 reuses. A change of
 * content arrives (slide in and fade in) and never exits: the old page and the new page are
 * never mounted at once. jsdom has no animation engine, so what the engine computes is proven
 * in the c65 real-engine tests; here the source is held to the rules that keep that true.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const root = resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf-8');
const css = read('src/app.css');
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
const appCss = strip(css);

/** The body of the first `{ ... }` block that follows `header` (nested braces counted). */
function block(source: string, header: RegExp): string {
  const m = header.exec(source);
  if (!m) return '';
  let i = source.indexOf('{', m.index);
  const start = i + 1;
  let depth = 0;
  for (; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i);
  }
  return '';
}

describe('the arrival motion tokens and keyframe (src/app.css)', () => {
  it('names the distance and the duration once each, in :root, with the ruled values (56px, 0.22s)', () => {
    expect(appCss.match(/--desk-motion-distance\s*:/g)).toHaveLength(1);
    expect(appCss.match(/--desk-motion-in\s*:/g)).toHaveLength(1);
    expect(appCss).toMatch(/--desk-motion-distance\s*:\s*56px/);
    expect(appCss).toMatch(/--desk-motion-in\s*:\s*0\.22s/);
  });

  it('the keyframe slides from the token distance and fades from 0, and types no number of its own', () => {
    const frames = block(appCss, /@keyframes\s+desk-arrive\b/);
    expect(frames).toMatch(/opacity\s*:\s*0/);
    expect(frames).toMatch(/opacity\s*:\s*1/);
    expect(frames).toMatch(/translateX\([^)]*var\(--desk-motion-distance\)/);
    expect(frames.replace(/translateX\(0\)/g, '').replace(/opacity\s*:\s*[01]/g, '')).not.toMatch(/\d+(px|s|ms)\b/);
  });

  it('the arrival class takes its duration from the token and its curve from --ease', () => {
    const rule = block(appCss, /\.desk-arrive\s*\{/);
    expect(rule).toMatch(/animation\s*:[^;]*desk-arrive[^;]*var\(--desk-motion-in\)[^;]*var\(--ease\)|animation\s*:[^;]*var\(--desk-motion-in\)[^;]*var\(--ease\)[^;]*desk-arrive/);
    expect(rule).not.toMatch(/\d(px|ms)\b|\b0?\.\d+s\b/);
  });

  it('no fill-mode keeps the transform or the opacity after the end (that would leave a stacking context on the body)', () => {
    const rule = block(appCss, /\.desk-arrive\s*\{/);
    expect(rule).not.toMatch(/\b(forwards|both)\b/);
    expect(rule).not.toMatch(/animation-fill-mode/);
    expect(rule).not.toMatch(/will-change/);
    // The class sets nothing but the animation: no resting transform, opacity, or filter.
    expect(rule.replace(/animation\s*:[^;]*;?/, '')).not.toMatch(/\b(transform|opacity|filter|z-index)\s*:/);
  });

  it('prefers-reduced-motion: reduce removes the animation, in the one place', () => {
    const media = block(appCss, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)[^{]*\{[^}]*\.desk-arrive/);
    expect(media).toMatch(/\.desk-arrive[^}]*animation\s*:\s*none/);
    expect(appCss.match(/\.desk-arrive[^{]*\{[^}]*animation\s*:\s*none/g)).toHaveLength(1);
  });

  it('has no exit keyframe for a swap (the exit belongs to the Desk closing, #925)', () => {
    expect(appCss).not.toMatch(/@keyframes\s+desk-(leave|exit|out)\b/);
  });
});

describe('where the motion is and is not wired', () => {
  const frame = strip(read('src/lib/components/DeskFrame.svelte').replace(/<!--[\s\S]*?-->/g, ''));
  const renderer = read('src/lib/components/CanvasRenderer.svelte');

  it('DeskFrame puts the class on the body only, and types no duration, distance, or keyframe', () => {
    expect(frame).toMatch(/desk-arrive/);
    const style = frame.slice(frame.indexOf('<style'));
    expect(style).not.toMatch(/@keyframes|animation\s*:|transition\s*:/);
    expect(frame).not.toMatch(/\b0?\.22s\b|\b56px\b|\b220\b/);
  });

  it('no Svelte transition or out: directive keeps an old page mounted on the Desk', () => {
    for (const [name, src] of [['DeskFrame', frame], ['CanvasRenderer markup', renderer.slice(0, renderer.indexOf('<style'))]] as const) {
      expect(src, name).not.toMatch(/\b(transition|out|in):[a-z]+/);
    }
  });

  it('the motion has no timer and no frame wait', () => {
    expect(frame).not.toMatch(/setTimeout|requestAnimationFrame|animationend/);
  });
});
