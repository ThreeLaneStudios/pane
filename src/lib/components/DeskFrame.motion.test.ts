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

  it('the exit keyframe desk-leave exists once, uses only tokens and no typed number, is used only by the leaving frame, and not by the body arrival (#925 B)', () => {
    expect(appCss.match(/@keyframes\s+desk-leave\b/g)).toHaveLength(1);
    const frames = block(appCss, /@keyframes\s+desk-leave\b/);
    expect(frames).toMatch(/translateX\([^)]*var\(--desk-motion-distance\)/);
    expect(frames.replace(/translateX\(0\)/g, '').replace(/opacity\s*:\s*[01]/g, '')).not.toMatch(/\d+(px|s|ms)\b/);
    const users = [...appCss.matchAll(/([^{}]*)\{[^{}]*animation\s*:[^;}]*desk-leave\b/g)].map((m) => m[1].trim());
    expect(users).toEqual(['.desk-frame.desk-leaving']);
    expect(block(appCss, /\.desk-arrive\s*\{/)).not.toMatch(/desk-leave/);
    expect(block(appCss, /\.desk-frame\.desk-opening\s*\{/)).not.toMatch(/desk-leave/);
  });
});

describe('the opening and closing motion tokens, keyframes, and rules (#925 B, src/app.css)', () => {
  it('declares the four new tokens once each, in :root, with the ruled values', () => {
    for (const [name, value] of [
      ['--desk-motion-out', '0.18s'],
      ['--desk-edge-in', '0.7s'],
      ['--desk-edge-delay', '0.12s'],
      ['--desk-edge-from', '0 0 0 1px rgba(0, 228, 228, 0.42), 0 18px 60px rgba(0, 0, 0, 0.55)'],
    ] as const) {
      expect(appCss.match(new RegExp(`${name}\\s*:`, 'g')), name).toHaveLength(1);
      expect(appCss, name).toContain(`${name}: ${value};`);
    }
    const root = block(appCss, /:root\s*\{/);
    for (const name of ['--desk-motion-out', '--desk-edge-in', '--desk-edge-delay', '--desk-edge-from']) expect(root, name).toContain(name);
  });

  it('the edge keyframe goes from the bright edge token to the frame shadow token', () => {
    const frames = block(appCss, /@keyframes\s+desk-edge\b/);
    expect(frames).toMatch(/from\s*\{\s*box-shadow\s*:\s*var\(--desk-edge-from\)\s*;?\s*\}/);
    expect(frames).toMatch(/to\s*\{\s*box-shadow\s*:\s*var\(--desk-frame-shadow\)\s*;?\s*\}/);
    expect(frames).not.toMatch(/\d+(px|s|ms)\b/);
  });

  it('the opening rule plays the arrival and the edge from tokens, with no forwards or both fill', () => {
    const rule = block(appCss, /\.desk-frame\.desk-opening\s*\{/);
    expect(rule).toMatch(/desk-arrive\s+var\(--desk-motion-in\)\s+var\(--ease\)/);
    expect(rule).toMatch(/desk-edge\s+var\(--desk-edge-in\)[^;]*var\(--desk-edge-delay\)/);
    expect(rule).not.toMatch(/\b(forwards|both)\b/);
    expect(rule).not.toMatch(/will-change/);
    expect(rule).not.toMatch(/\d(px|ms)\b|\b0?\.\d+s\b/);
  });

  it('the leaving rule takes its duration from the out token and is the only rule with forwards', () => {
    const rule = block(appCss, /\.desk-frame\.desk-leaving\s*\{/);
    expect(rule).toMatch(/desk-leave\s+var\(--desk-motion-out\)\s+var\(--ease\)\s+forwards/);
    expect(rule).not.toMatch(/\d(px|ms)\b|\b0?\.\d+s\b/);
    expect(appCss.match(/\bforwards\b/g)).toHaveLength(1);
  });

  it('the glide is a width transition on the chat, keyed by data-desk-glide, from the two duration tokens', () => {
    const inn = block(appCss, /\.app\[data-desk-glide='in'\]\s*>\s*\.chat-panel\s*\{/);
    const out = block(appCss, /\.app\[data-desk-glide='out'\]\s*>\s*\.chat-panel\s*\{/);
    expect(inn).toMatch(/transition\s*:\s*width\s+var\(--desk-motion-in\)\s+var\(--ease\)/);
    expect(out).toMatch(/transition\s*:\s*width\s+var\(--desk-motion-out\)\s+var\(--ease\)/);
    expect(appCss.match(/\.chat-panel[^{]*\{[^}]*\btransition\s*:/g), 'no chat transition outside the glide, a folded chat, and the reduced-motion off switch').toHaveLength(4);
  });

  it('one reduced-motion block names every new animated selector and the glide', () => {
    expect(appCss.match(/@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/g)).toHaveLength(1);
    const media = block(appCss, /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/);
    expect(media).toMatch(/\.desk-arrive[^{]*\.desk-frame\.desk-opening[^{]*\.desk-frame\.desk-leaving[^{]*\{[^}]*animation\s*:\s*none/);
    expect(media).toMatch(/\.app\[data-desk-glide\]\s*>\s*\.chat-panel\s*\{[^}]*transition\s*:\s*none/);
  });

  it('the side flip is one rule, and --desk-motion-dir is set nowhere else but :root', () => {
    expect(appCss.match(/\.app\[data-chat-side='right'\]\s*\{[^}]*--desk-motion-dir\s*:\s*-1/g)).toHaveLength(1);
    expect(appCss.match(/--desk-motion-dir\s*:/g)).toHaveLength(2);
  });
});

describe('DeskFrame.svelte stays pure (#1145 finding 2, #925 B)', () => {
  const src = read('src/lib/components/DeskFrame.svelte').replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  it('no assignment to `drawn` happens inside a $derived (a derived value never writes); the one write is in the mount action', () => {
    const derived = [...src.matchAll(/\$derived(?:\.by)?\(([\s\S]*?)\n\s*\}\);|\$derived\(([^;]*)\);/g)].map((m) => m[1] ?? m[2] ?? '').join('\n');
    expect(derived).not.toMatch(/\bdrawn\s*=[^=]/);
    expect(src).not.toMatch(/\$effect/);
    const writes = src.match(/\bdrawn\s*=[^=]/g) ?? [];
    expect(writes.length, 'one write, in the action').toBe(1);
    const action = /function arrival\([^)]*\)\s*\{([\s\S]*?)\n  \}/.exec(src)?.[1] ?? '';
    expect(action).toMatch(/\bdrawn\s*=[^=]/);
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

  it('DeskFrame has no setTimeout, requestAnimationFrame, or animationend (the listener is in the page)', () => {
    expect(frame).not.toMatch(/setTimeout|requestAnimationFrame|animationend/);
  });

  it('DeskFrame puts desk-opening and desk-leaving on the frame itself and types no duration, distance, or shadow for them (#925 B)', () => {
    expect(frame).toMatch(/desk-opening/);
    expect(frame).toMatch(/desk-leaving/);
    const style = frame.slice(frame.indexOf('<style'));
    expect(style).not.toMatch(/@keyframes|animation\s*:|transition\s*:/);
  });

  it('CanvasRenderer only passes the motion to the frame (one prop)', () => {
    expect(renderer).toMatch(/<DeskFrame[^>]*\{motion\}/);
    expect(renderer).not.toMatch(/desk-opening|desk-leaving/);
  });
});
