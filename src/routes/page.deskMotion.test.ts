/**
 * page.deskMotion.test.ts: #925 Piece B (part of #799, fixes #1155), spec `docs/spec/home-views.md`
 * §42.3 and §42.11. Source pins on the page shell: the Desk's opening and closing is one phase machine
 * in the page, event based, with no timer, hidden by the phase and not by Home, and every number a
 * token. What the engine computes is proven in the c65 real-engine tests (B1 to B13).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const raw = readFileSync(resolve(__dirname, '+page.svelte'), 'utf-8');
const strip = (s: string) => s.replace(/<!--[\s\S]*?-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const code = strip(raw);
const scriptEnd = code.indexOf('</script>');
const script = code.slice(0, scriptEnd);
const markup = code.slice(scriptEnd, code.indexOf('<style'));
const style = code.slice(code.indexOf('<style'));
// The motion block, between its two marker comments (comments are stripped from `code`, so cut `raw`).
const MOTION_START = '// #925 desk motion: start';
const MOTION_END = '// #925 desk motion: end';
const motion = strip(raw.slice(raw.indexOf(MOTION_START), raw.indexOf(MOTION_END)));

/** The text of a function: from its header to its matching close brace. */
function fn(source: string, header: RegExp): string {
  const m = header.exec(source);
  if (!m) return '';
  let i = source.indexOf('{', m.index + m[0].length - 1);
  const start = i;
  let depth = 0;
  for (; i < source.length; i++) {
    if (source[i] === '{') depth++;
    else if (source[i] === '}' && --depth === 0) return source.slice(start, i + 1);
  }
  return '';
}

describe('#925 B the motion path has no timer and no frame wait', () => {
  it('the page script has no setTimeout, setInterval, or requestAnimationFrame in the motion code', () => {
    expect(raw).toContain(MOTION_START);
    expect(raw).toContain(MOTION_END);
    expect(motion.length).toBeGreaterThan(200);
    expect(motion).not.toMatch(/setTimeout|setInterval|requestAnimationFrame/);
  });

  it('the motion code types no number (every duration, distance, delay, and width is a token)', () => {
    expect(motion.length).toBeGreaterThan(200);
    const noStrings = motion.replace(/'[^']*'|`[^`]*`|"[^"]*"/g, '');
    expect(noStrings.replace(/\.length\s*===?\s*0/g, '')).not.toMatch(/(?<![\w$.])\d+(\.\d+)?(px|s|ms)?\b/);
  });
});

describe('#925 B the phase, not Home, hides and shows the Desk', () => {
  it('class:hidden is driven by the phase', () => {
    expect(markup).toMatch(/class="main-content"[^>]*class:hidden=\{deskPhase === 'closed'\}/);
    expect(markup).not.toMatch(/class:hidden=\{isHome\}/);
  });

  it('the phase comes from deskMotion.ts and is stepped in an $effect.pre on isHome', () => {
    expect(script).toMatch(/from '\$lib\/utils\/deskMotion'/);
    const pre = [...script.matchAll(/\$effect\.pre\(\(\)\s*=>\s*\{/g)].map((m) => fn(script.slice(m.index!), /\$effect\.pre\(\(\)\s*=>\s*\{/)).find((b) => /nextDeskPhase\(/.test(b)) ?? '';
    expect(pre).toMatch(/isHome/);
    expect(pre).toMatch(/nextDeskPhase\(/);
    expect(pre).toMatch(/[gG]lide\s*=/);
  });

  it('.app carries data-desk and data-desk-glide, and the frame gets the phase as its motion', () => {
    expect(markup).toMatch(/data-desk=\{deskPhase\}/);
    expect(markup).toMatch(/data-desk-glide=\{deskGlide/);
    expect(markup).toMatch(/<CanvasRenderer\s+motion=\{deskPhase\}/);
  });

  it('the Desk is inert while it leaves', () => {
    expect(markup).toMatch(/use:inertWhen=\{deskPhase === 'leaving'\}/);
    expect(script).toMatch(/setAttribute\('inert', ''\)/);
  });
});

describe('#925 B settled is event based', () => {
  it('onanimationend and onanimationcancel on the Desk act only for the frame, once it has no running animation', () => {
    expect(markup).toMatch(/onanimationend=\{onDeskAnimationDone\}/);
    expect(markup).toMatch(/use:onAnimationCancel=\{onDeskAnimationDone\}/);
    expect(script).toMatch(/addEventListener\('animationcancel', handler\)/);
    const handler = fn(script, /function onDeskAnimationDone\([^)]*\)\s*\{/);
    expect(handler).toMatch(/event\.target/);
    expect(handler).toMatch(/desk-frame/);
    const check = fn(script, /function deskSettled\([^)]*\)\s*\{/);
    expect(check).toMatch(/getAnimations\(\)/);
    expect(check).toMatch(/\.length/);
  });

  it('the glide ends on the chat\'s own width transitionend, and at once on a divider gesture', () => {
    expect(markup).toMatch(/ontransitionend=\{onChatTransitionDone\}/);
    expect(fn(script, /function onChatTransitionDone\([^)]*\)\s*\{/)).toMatch(/propertyName === 'width'/);
    expect(markup).toMatch(/onmousedown=\{startResize\}/);
    expect(fn(script, /function startResize\([^)]*\)\s*\{/)).toMatch(/endGlide\(\)/);
    expect(fn(script, /function resetChatWidth\([^)]*\)\s*\{/)).toMatch(/endGlide\(\)/);
    expect(fn(script, /function onDividerKey\([^)]*\)\s*\{/)).toMatch(/endGlide\(\)/);
  });

  it('endGlide ends the motion itself: it clears the glide, then cancels only the chat\'s width transitions (#925, WebKit keeps a held one)', () => {
    const body = fn(script, /function endGlide\([^)]*\)\s*\{/);
    expect(body).toMatch(/getAnimations/);
    expect(body).toMatch(/CSSTransition/);
    expect(body).toMatch(/'width'/);
    expect(body).toMatch(/\.cancel\(\)/);
    expect(body).toMatch(/if \(deskGlide === null\) return;/);
    expect(body.indexOf('deskGlide = null')).toBeGreaterThan(-1);
    expect(body.indexOf('deskGlide = null')).toBeLessThan(body.indexOf('.cancel()'));
    // Only the chat's own width transition: no cancel on every animation, no frame, no timer.
    expect(body).toMatch(/chatEl/);
    expect(body).not.toMatch(/desk-frame|setTimeout|requestAnimationFrame/);
  });
});

describe('#925 B the chat rules in the page', () => {
  const firstChatRule = style.search(/\.chat-panel\s*\{/);

  it('every .chat-panel rule that follows the z-index rule sits after the first `.chat-panel {` rule', () => {
    expect(firstChatRule).toBeGreaterThanOrEqual(0);
    const positions = [...style.matchAll(/\.chat-panel[.:\w-]*[^{]*\{/g)].map((m) => m.index!);
    expect(positions[0]).toBe(firstChatRule);
    expect(style.slice(firstChatRule)).toMatch(/z-index:\s*1001/);
  });

  it('.chat-panel.home-view is a width from the rail token, with no flex: 1', () => {
    const rule = /\.chat-panel\.home-view\s*\{([^}]*)\}/.exec(style)?.[1] ?? '';
    expect(rule).toMatch(/width:\s*calc\(100%\s*-\s*var\(--sidebar-rail-width\)\)/);
    expect(rule).toMatch(/flex:\s*0 1 auto/);
    expect(rule).toMatch(/min-width:\s*0/);
    expect(rule).not.toMatch(/flex:\s*1\b/);
    expect(rule).toMatch(/flex-direction:\s*row/);
  });

  it('the glide transitions are not in the page: they are in app.css, under data-desk-glide, from the tokens', () => {
    expect(style).not.toMatch(/transition\s*:\s*width/);
    const css = strip(readFileSync(resolve(__dirname, '../app.css'), 'utf-8'));
    expect(css).toMatch(/\.app\[data-desk-glide='in'\]\s*>\s*\.chat-panel[^{]*\{[^}]*var\(--desk-motion-in\)/);
    expect(css).toMatch(/\.app\[data-desk-glide='out'\]\s*>\s*\.chat-panel[^{]*\{[^}]*var\(--desk-motion-out\)/);
  });
});

describe('#1155 a drag or a double-click with no room refuses, like the strip and the keys', () => {
  it('startResize returns on noRoom before it sets isResizing, writes the intent, or calls preventDefault effects', () => {
    const body = fn(script, /function startResize\([^)]*\)\s*\{/);
    const guard = body.search(/chatLayout\.noRoom/);
    expect(guard, 'a noRoom guard').toBeGreaterThan(-1);
    expect(body).toMatch(/Drag refused/);
    for (const write of [/isResizing\s*=\s*true/, /\$chatSidebarOpen\s*=/, /dragWidth\s*=/, /addEventListener/]) {
      expect(body.search(write), String(write)).toBeGreaterThan(guard);
    }
  });

  it('resetChatWidth returns on noRoom before it writes the intent or the saved width', () => {
    const body = fn(script, /function resetChatWidth\([^)]*\)\s*\{/);
    const guard = body.search(/chatLayout\.noRoom/);
    expect(guard, 'a noRoom guard').toBeGreaterThan(-1);
    expect(body).toMatch(/Double-click refused/);
    for (const write of [/\$chatSidebarOpen\s*=/, /saveChatWidth\(/]) {
      expect(body.search(write), String(write)).toBeGreaterThan(guard);
    }
  });
});

describe('#925 B the Desk keeps its final box while it opens and closes (amendment 1, section 1.3)', () => {
  const css = strip(readFileSync(resolve(__dirname, '../app.css'), 'utf-8'));

  it('the page writes --desk-glide-inset with a style: directive on .app', () => {
    expect(markup).toMatch(/style:--desk-glide-inset=\{/);
    expect(motion).toMatch(/lastInset/);
  });

  it('the page script types no unit: the inset is a number or null, the default lives in app.css (#1157)', () => {
    expect(script).not.toMatch(/['"`]0px['"`]/);
    expect(script).not.toMatch(/\}px`/);
    expect(css).toMatch(/\.app\s*\{[^}]*--desk-glide-inset:\s*0px/);
    expect(markup).toMatch(/style:--desk-glide-inset=\{px\(/);
  });

  it('app.css takes .main-content out of the flow only while data-desk-glide is set, with no z-index or other stacking context, and no number', () => {
    const rule = /\.app\[data-desk-glide\]\s*>\s*\.main-content\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(rule).toMatch(/position:\s*absolute/);
    expect(rule).toMatch(/top:\s*0\b|inset-block/);
    expect(rule).toMatch(/var\(--desk-glide-inset\)/);
    expect(rule).not.toMatch(/z-index|transform|opacity|filter|will-change|isolation/);
    const rules = [...css.matchAll(/\.app\[data-(?:desk-glide|chat-side='right'\]\[data-desk-glide)[^{]*>\s*\.main-content[^{]*\{([^}]*)\}/g)].map((m) => m[1]).join('\n');
    expect(rules.replace(/\b(top|bottom):\s*0\b/g, '')).not.toMatch(/\d+(px|s|ms)\b/);
  });

  it('the right side keeps the chat on the window edge while the Desk is out of the flow', () => {
    expect(css).toMatch(/\.app\[data-chat-side='right'\]\[data-desk-glide\]\s*>\s*\.main-content\s*\{[^}]*right:\s*var\(--desk-glide-inset\)/);
    expect(css).toMatch(/\.app\[data-chat-side='right'\]\[data-desk-glide\]\s*>\s*\.chat-resize-handle\s*\{[^}]*margin-left:\s*auto/);
  });
});
