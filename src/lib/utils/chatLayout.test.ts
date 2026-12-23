/**
 * chatLayout.test.ts: #925 (part of #799), fixes #1108. Spec
 * `docs/spec/home-views.md` §42.11.
 *
 * The one layout rule for the chat and the Desk. It is called for the load,
 * every window resize, every drag step, every divider key, and the strip's
 * open, so these cases are the whole of the chat's width behaviour. The real
 * boxes (the tokens are the measured needs) are proven in the real engine in
 * `tests/e2e/c65-sidebar-overlay-visual.spec.ts` ("#925 ...").
 */
import { describe, it, expect } from 'vitest';
import { get } from 'svelte/store';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  resolveChatLayout,
  dragChatWidth,
  dragIntent,
  keyIntent,
  readChatTokens,
  type ChatLayoutInput,
} from './chatLayout';
import { chatSide, toChatSide } from '$lib/stores/app';

// Made-up numbers: the rule takes every number as an input, so none of these
// is a copy of a token.
const base: ChatLayoutInput = {
  appWidth: 1800, // the chat's widest is a share of this: 900
  available: 1360,
  desired: 420,
  open: true,
  chatMin: 280,
  deskMin: 424,
  divider: 4,
  maxShare: 0.5,
  defaultWidth: 420,
};
const at = (over: Partial<ChatLayoutInput>) => resolveChatLayout({ ...base, ...over });

describe('#925 resolveChatLayout', () => {
  it('fits: the desired width is used as is', () => {
    expect(at({})).toEqual({ width: 420, folded: false, noRoom: false, room: 900 });
  });

  it('#1108: a wide saved width is clamped to leave the Desk its minimum', () => {
    // 900 window, 40 rail: 860 - 4 - 424 = 432.
    const r = at({ available: 860, desired: 600 });
    expect(r.width).toBe(432);
    expect(r.folded).toBe(false);
    expect(860 - 4 - r.width).toBeGreaterThanOrEqual(424);
  });

  it('a closed intent folds whatever the room', () => {
    expect(at({ open: false })).toMatchObject({ folded: true, noRoom: false });
  });

  it('desired values that are not a usable width give the default, never written back', () => {
    for (const desired of [Number.NaN, 0, -50, '600', null, undefined, 279, Infinity]) {
      expect(at({ desired }).width, String(desired)).toBe(420);
    }
  });

  it('a desired width above the max is clamped to the max', () => {
    expect(at({ available: 3000, desired: 5000 }).width).toBe(900);
  });

  it('the pinned menu: the same window with a rail 180 wider leaves less room', () => {
    const rest = at({ available: 1160, desired: 900 });
    const pinned = at({ available: 1160 - 180, desired: 900 });
    expect(rest.width - pinned.width).toBe(180);
  });

  it('both minimums not fitting folds the chat, says why, and the Desk keeps the rest', () => {
    // 900 window, menu pinned: 900 - 220 = 680; 680 - 4 - 424 = 252 < 280.
    const r = at({ available: 680 });
    expect(r.folded).toBe(true);
    expect(r.noRoom).toBe(true);
  });

  it('room exactly at the chat minimum still opens', () => {
    const r = at({ available: 280 + 4 + 424 });
    expect(r).toMatchObject({ width: 280, folded: false, noRoom: false });
  });

  it('the same inputs give the same output', () => {
    expect(at({ available: 900, desired: 777 })).toEqual(at({ available: 900, desired: 777 }));
  });

  it('widening after narrowing gives the desired width back (no state)', () => {
    expect(at({ available: 700, desired: 600 }).folded).toBe(true);
    expect(at({ available: 860, desired: 600 }).width).toBe(432);
    expect(at({ available: 1400, desired: 600 }).width).toBe(600);
  });

  it('pin: an open chat never leaves the Desk under its minimum, at any window width', () => {
    for (let available = 0; available <= 2400; available += 7) {
      for (const desired of [280, 420, 600, 900, 5000]) {
        const r = at({ available, desired });
        if (!r.folded) {
          expect(available - base.divider - r.width, `${available}/${desired}`).toBeGreaterThanOrEqual(base.deskMin);
          expect(r.width).toBeGreaterThanOrEqual(base.chatMin);
        }
      }
    }
  });
});

describe('#1223 the widest chat is half the window, and the Desk keeps its minimum', () => {
  // The app's own numbers: a 40 rail, a 4 divider, and the Desk's 400 plus its gap on both sides.
  const widest = (appWidth: number, rail = 40) => at({ appWidth, available: appWidth - rail, desired: 5000 });

  it('half of the window at 1440, 1920, and 2560', () => {
    expect([1440, 1920, 2560].map((w) => widest(w).width)).toEqual([720, 960, 1280]);
    expect(widest(1920).room, "the divider's maximum is the same number").toBe(960);
  });

  it("the Desk's minimum wins where half the window would take from it", () => {
    expect(widest(900).width).toBe(432); // 860 - 4 - 424, under the 450 half
    expect(widest(1000, 220).width).toBe(352); // the menu pinned
  });

  it('half of an odd window is a whole number of pixels', () => {
    expect(widest(1441).width).toBe(720);
  });

  it('a saved width over the half is drawn at the half and given back on a wider window', () => {
    expect(at({ appWidth: 1440, available: 1400, desired: 880 }).width).toBe(720);
    expect(at({ appWidth: 1920, available: 1880, desired: 880 }).width).toBe(880);
  });
});

describe('#925 the drag maths', () => {
  it('the sign follows the side: toward the Desk grows the chat on either side', () => {
    expect(dragChatWidth({ startWidth: 420, startX: 500, x: 550, side: 'left' })).toBe(470);
    expect(dragChatWidth({ startWidth: 420, startX: 500, x: 550, side: 'right' })).toBe(370);
    expect(dragChatWidth({ startWidth: 420, startX: 500, x: 450, side: 'right' })).toBe(470);
  });

  it('a raw width below the minimum snaps shut and keeps the saved width', () => {
    expect(dragIntent(200, 280, 520)).toEqual({ desired: 520, open: false });
  });

  it('a raw width at or above the minimum opens at that width', () => {
    expect(dragIntent(280, 280, 520)).toEqual({ desired: 280, open: true });
    expect(dragIntent(640, 280, 520)).toEqual({ desired: 640, open: true });
  });

  it('above the max, the rule clamps the dragged width', () => {
    const i = dragIntent(5000, 280, 420);
    expect(at({ available: 3000, desired: i.desired, open: i.open }).width).toBe(900);
  });
});

describe('#925 the divider keys (window splitter)', () => {
  const k = (over: Partial<Parameters<typeof keyIntent>[0]>) =>
    keyIntent({ key: 'ArrowRight', side: 'left', width: 420, folded: false, step: 16, chatMin: 280, saved: 420, ...over });

  it('the arrow toward the Desk grows the chat by one step, on either side', () => {
    expect(k({})).toEqual({ desired: 436, open: true });
    expect(k({ key: 'ArrowLeft' })).toEqual({ desired: 404, open: true });
    expect(k({ side: 'right', key: 'ArrowLeft' })).toEqual({ desired: 436, open: true });
  });

  it('stepping below the minimum folds and keeps the saved width', () => {
    expect(k({ key: 'ArrowLeft', width: 290, saved: 290 })).toEqual({ desired: 290, open: false });
  });

  it('growing from folded opens at the saved width', () => {
    expect(k({ folded: true, saved: 510 })).toEqual({ desired: 510, open: true });
  });

  it('Enter folds and unfolds', () => {
    expect(k({ key: 'Enter' })).toEqual({ desired: 420, open: false });
    expect(k({ key: 'Enter', folded: true })).toEqual({ desired: 420, open: true });
  });

  it('other keys do nothing', () => {
    expect(k({ key: 'a' })).toBeNull();
  });
});

describe('#925 readChatTokens', () => {
  it('reads every number from the CSS tokens on the element', () => {
    const el = document.createElement('div');
    const tokens: Record<string, string> = {
      '--chat-min-width': '281px', '--chat-max-share': '0.4', '--chat-default-width': '421px',
      '--desk-min-width': '401px', '--desk-frame-gap': '13px', '--divider-width': '5px',
      '--divider-key-step': '17px', '--chat-strip-width': '37px', '--sidebar-rail-width': '41px',
    };
    for (const [k, v] of Object.entries(tokens)) el.style.setProperty(k, v);
    document.body.appendChild(el);
    expect(readChatTokens(el)).toEqual({
      chatMin: 281, maxShare: 0.4, defaultWidth: 421, deskMin: 401 + 2 * 13, divider: 5, keyStep: 17, strip: 37, rail: 41,
    });
    el.remove();
  });

  it('a missing token is an error, not a guess', () => {
    const el = document.createElement('div');
    document.body.appendChild(el);
    expect(() => readChatTokens(el)).toThrow(/--chat-min-width/);
    el.remove();
  });
});

describe('#925 the chatSide store', () => {
  it('defaults to left', () => {
    expect(get(chatSide)).toBe('left');
  });

  it('accepts right, and anything else is left', () => {
    chatSide.set('right');
    expect(get(chatSide)).toBe('right');
    chatSide.set('middle' as any);
    expect(get(chatSide)).toBe('left');
    chatSide.set('right');
    chatSide.update(() => 42 as any);
    expect(get(chatSide)).toBe('left');
    expect(toChatSide(undefined)).toBe('left');
    expect(toChatSide('right')).toBe('right');
  });
});

describe('#925 source pins on the page shell', () => {
  const page = readFileSync(resolve(__dirname, '../../routes/+page.svelte'), 'utf8');
  const stripped = page.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '');

  it('no narrow slide-over: no @media (max-width: 899px) in the page', () => {
    expect(stripped).not.toMatch(/max-width:\s*899px/);
  });

  it('the layout code names no width: every number comes from a token', () => {
    const start = page.indexOf('// #925 chat layout: start');
    const end = page.indexOf('// #925 chat layout: end');
    expect(start).toBeGreaterThan(-1);
    const layout = page.slice(start, end).replace(/\/\/.*$/gm, '');
    expect(layout.match(/\b(36|4|8|40|220|280|380|400|420|900)\b/g) ?? []).toEqual([]);
  });

  it('the chat fold is not a breakpoint flag any more', () => {
    expect(page).not.toMatch(/autoChatCollapsed/);
  });

  it('the fold button is gone from the page and the chat', () => {
    const panel = readFileSync(resolve(__dirname, '../components/ChatPanel.svelte'), 'utf8');
    expect(page + panel).not.toMatch(/fold-btn/);
  });

  it('the side is set in one place: data-chat-side on .app, from the chatSide store', () => {
    const appTag = stripped.match(/<div class="app"[^>]*>/);
    expect(appTag?.[0]).toMatch(/data-chat-side=\{\$chatSide\}/);
  });
});
