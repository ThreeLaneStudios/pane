/**
 * #1226: `categoryPalette.json` is the one list of category colours. Settings' picker and the agent's
 * `set_category` tool both read it, so a new colour is one edit.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import palette from './categoryPalette.json';

const ROOT = resolve(__dirname, '../../..');
const read = (file: string) => readFileSync(resolve(ROOT, file), 'utf-8');

describe('#1226 Settings and the agent use one palette', () => {
  it('is the list Settings had: the same colours in the same order, each with a name', () => {
    expect(palette).toEqual([
      { name: 'teal', color: '#00E4E4' },
      { name: 'red', color: '#F87171' },
      { name: 'green', color: '#34D399' },
      { name: 'yellow', color: '#FBBF24' },
      { name: 'blue', color: '#60A5FA' },
      { name: 'gray', color: '#888888' },
      { name: 'orange', color: '#FB923C' },
      { name: 'purple', color: '#A855F7' },
    ]);
  });

  it('is read by Settings, which holds no list of its own', () => {
    const settings = read('src/lib/components/Settings.svelte');
    const holds = (text: string) => settings.includes(text);
    expect(holds("import categoryPalette from '$lib/constants/categoryPalette.json'"), 'the import').toBe(true);
    expect(holds('const presetColors = categoryPalette.map('), 'the picker reads it').toBe(true);
    expect(holds(palette.map((c) => `'${c.color}'`).join(', ')), 'the old list').toBe(false);
  });

  it('is read by the agent\'s side', () => {
    const include = 'include_str!("../../src/lib/constants/categoryPalette.json")';
    expect(read('src-tauri/src/projects.rs').includes(include), include).toBe(true);
  });
});
