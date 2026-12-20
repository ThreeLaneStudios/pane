/**
 * zAboveChat.contract.test.ts: #916 (part of #799), scope amendment 1 §3.
 *
 * One shared value says "above the chat panel": `--z-above-chat` in `:root`
 * of `src/app.css`. It must stay greater than the chat panel's own z-index
 * (`.chat-panel` in `src/routes/+page.svelte`), and every note popover #916
 * raises in `Editor.svelte` uses it, never a literal. The other `1002`
 * literals in the app are #1107's, not checked here.
 *
 * Red at base: there is no token, and the rules carry literals (100, 1000,
 * 200, 299, 300).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const root = resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf-8');

/** The body of the first CSS rule whose selector list is exactly `selector`. */
function ruleBody(css: string, selector: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(^|[}\\s])${escaped}\\s*\\{([^}]*)\\}`, 'm').exec(css);
  return m ? m[2] : null;
}

function chatZ(): number {
  const page = read('src/routes/+page.svelte');
  const body = ruleBody(page, '.chat-panel');
  expect(body, 'the .chat-panel rule in +page.svelte').not.toBeNull();
  const z = /z-index:\s*(\d+)\s*;/.exec(body!);
  expect(z, 'the chat panel has a numeric z-index').not.toBeNull();
  return Number(z![1]);
}

function tokenZ(): number | null {
  const css = read('src/app.css');
  const rootBody = ruleBody(css, ':root');
  if (!rootBody) return null;
  const m = /--z-above-chat:\s*(\d+)\s*;/.exec(rootBody);
  return m ? Number(m[1]) : null;
}

const RAISED = ['.folder-picker-dropdown', '.pill-dropdown', '.pill-date-picker', '.tpl-menu', '.tpl-scrim', '.tpl-dialog'];

describe('--z-above-chat (#916)', () => {
  it('the token is declared once in :root of app.css and is greater than the chat panel z-index', () => {
    const t = tokenZ();
    expect(t, '--z-above-chat in :root of src/app.css').not.toBeNull();
    expect(t!).toBeGreaterThan(chatZ());
    expect(read('src/app.css').match(/--z-above-chat\s*:/g)?.length ?? 0, 'declared once').toBe(1);
  });

  it("every popover #916 raises in Editor.svelte uses the token and no literal z-index", () => {
    const editor = read('src/lib/components/Editor.svelte');
    const style = editor.slice(editor.indexOf('<style'));
    for (const sel of RAISED) {
      const body = ruleBody(style, sel);
      expect(body, `${sel} rule in Editor.svelte`).not.toBeNull();
      const zs = [...body!.matchAll(/z-index:\s*([^;]+);/g)].map((m) => m[1].trim());
      expect(zs, `${sel} sets one z-index`).toHaveLength(1);
      expect(zs[0], `${sel} uses the token`).toBe('var(--z-above-chat)');
    }
  });

  it("Editor.svelte's wiki-link autocomplete rule declares no z-index (the widget sets it inline)", () => {
    const editor = read('src/lib/components/Editor.svelte');
    const body = ruleBody(editor.slice(editor.indexOf('<style')), ':global(.wiki-link-autocomplete)');
    expect(body, 'the rule is still there').not.toBeNull();
    expect(body!).not.toMatch(/z-index/);
  });

  it('--z-desk-glide-divider (#925) is declared once, is below the chat panel, and only the glide divider rule uses it', () => {
    const css = read('src/app.css');
    const rootBody = ruleBody(css, ':root');
    expect(rootBody, ':root in app.css').not.toBeNull();
    const m = /--z-desk-glide-divider:\s*(\d+)\s*;/.exec(rootBody!);
    expect(m, '--z-desk-glide-divider in :root of src/app.css').not.toBeNull();
    const z = Number(m![1]);
    expect(z).toBeGreaterThan(0);
    expect(z).toBeLessThan(chatZ());
    expect(css.match(/--z-desk-glide-divider\s*:/g)?.length ?? 0, 'declared once').toBe(1);
    const body = ruleBody(css, ".app[data-desk-glide] > .chat-resize-handle");
    expect(body, 'the glide divider rule').not.toBeNull();
    const zs = [...body!.matchAll(/z-index:\s*([^;]+);/g)].map((x) => x[1].trim());
    expect(zs).toEqual(['var(--z-desk-glide-divider)']);
    // No other rule uses the token, and the Desk gains no z-index or pointer-events during the glide.
    expect(css.match(/var\(--z-desk-glide-divider\)/g)?.length ?? 0, 'used once').toBe(1);
    for (const sel of ['.app[data-desk-glide] > .main-content', ".app[data-chat-side='right'][data-desk-glide] > .main-content"]) {
      const b = ruleBody(css, sel);
      expect(b, sel).not.toBeNull();
      expect(b!, `${sel} has no z-index or pointer-events`).not.toMatch(/z-index|pointer-events/);
    }
  });
});
