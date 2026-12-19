/**
 * Editor.folderPickerAnchor.test.ts: #925 Piece B (part of #799), the Folder picker's left edge
 * (Kitteh's audit of PR #1153, nit 3). The picker's left edge is worked out once, when it opens,
 * and the box and `fitMenuToWindow` both read that one number. Source pins: the app's own layout
 * is proven in the c65 real-engine tests (item 8, both sides).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const src = readFileSync(resolve(__dirname, 'Editor.svelte'), 'utf-8')
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/^\s*\/\/.*$/gm, '');

describe('#925 B the Folder picker anchor stores its left edge once', () => {
  it('the expression "window.innerWidth - <right> - FOLDER_PICKER_WIDTH" appears at most once', () => {
    const hits = src.match(/window\.innerWidth\s*-\s*[\w.]*\bright\b\s*-\s*FOLDER_PICKER_WIDTH/g) ?? [];
    expect(hits.length).toBeLessThanOrEqual(1);
  });

  it('the anchor holds { top, left } and nothing reads a stored right edge', () => {
    expect(src).not.toMatch(/pillFolderAnchor\.right/);
    expect(src).toMatch(/pillFolderAnchor\s*=\s*\{\s*top:[^}]*left:\s*window\.innerWidth\s*-\s*r\.right\s*-\s*FOLDER_PICKER_WIDTH\s*\}/);
  });

  it('the box and the window fit both read the stored left', () => {
    expect(src).toMatch(/use:fitMenuToWindow=\{\{\s*x:\s*pillFolderAnchor\.left\s*,/);
    expect(src).toMatch(/style:left="\{pillFolderAnchor\.left\}px"/);
  });
});
