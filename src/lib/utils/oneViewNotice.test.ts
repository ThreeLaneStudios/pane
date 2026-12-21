/**
 * oneViewNotice.test.ts — #921 (Part of #799, §42.7)
 *
 * The line Pane draws under a reply that asked for a second view. It is derived
 * from the saved tool results, never stored, and the text is the Rust constant
 * `ONE_VIEW_LOG` in `src-tauri/src/ai/chat.rs`, pinned here by reading that file.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ONE_VIEW_NOTICE, hasOneViewNotice } from './oneViewNotice';

const RS_PATH = resolve(__dirname, '../../../src-tauri/src/ai/chat.rs');

/** The text of `const ONE_VIEW_LOG: &str = "...";` in a chat.rs source, or null. */
function extractRustOneViewLog(source: string): string | null {
  const m = source.match(/const ONE_VIEW_LOG:\s*&str\s*=\s*"([^"]*)";/);
  return m ? m[1] : null;
}

describe('hasOneViewNotice', () => {
  it('true for the exact saved string', () => {
    expect(hasOneViewNotice(JSON.stringify(['✅ Showing kanban view', ONE_VIEW_NOTICE]))).toBe(true);
  });

  it('true when the results are all it has, with no tool calls saved anywhere', () => {
    expect(hasOneViewNotice(JSON.stringify([ONE_VIEW_NOTICE]))).toBe(true);
  });

  it('false for Already opening, and for a prefixed or longer copy of the line', () => {
    expect(hasOneViewNotice(JSON.stringify(["ℹ️ Already opening 'Alpha'."]))).toBe(false);
    expect(hasOneViewNotice(JSON.stringify(['✅ show_view: Already opening: board.']))).toBe(false);
    expect(hasOneViewNotice(JSON.stringify([`✅ ${ONE_VIEW_NOTICE}`]))).toBe(false);
    expect(hasOneViewNotice(JSON.stringify([`${ONE_VIEW_NOTICE} and more`]))).toBe(false);
    expect(hasOneViewNotice(JSON.stringify(['✅ connection_tool_call(x)']))).toBe(false);
  });

  it('false for bad JSON, empty input, a non-array, and non-string entries', () => {
    for (const bad of [undefined, null, '', '   ', 'not json', '{"a":1}', '"just text"', '[1,null,{"a":1}]']) {
      expect(hasOneViewNotice(bad as any)).toBe(false);
    }
  });

  it('reads results without caring where in the list the line sits', () => {
    expect(hasOneViewNotice(JSON.stringify([ONE_VIEW_NOTICE, 'a', 'b']))).toBe(true);
    expect(hasOneViewNotice(JSON.stringify(['a', 'b', ONE_VIEW_NOTICE]))).toBe(true);
  });
});

describe('the TS constant and the Rust constant', () => {
  const rsSource = readFileSync(RS_PATH, 'utf-8');

  it('the TS constant equals the Rust constant in chat.rs', () => {
    expect(extractRustOneViewLog(rsSource)).toBe(ONE_VIEW_NOTICE);
  });

  it('the parity check fails on a mutated copy of the Rust source', () => {
    const mutated = rsSource.replace(ONE_VIEW_NOTICE, `${ONE_VIEW_NOTICE} (changed)`);
    expect(mutated).not.toBe(rsSource);
    expect(extractRustOneViewLog(mutated)).not.toBe(ONE_VIEW_NOTICE);
    expect(extractRustOneViewLog('no constant here')).toBeNull();
  });

  it('names no agent', () => {
    expect(ONE_VIEW_NOTICE).toBe('Only one view shows at a time.');
  });
});
