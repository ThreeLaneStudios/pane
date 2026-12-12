/**
 * #555: the Backups section in Settings says that backups do not hold API
 * keys (docs/spec/backup.md, ADR-0044 Addendum C). Settings.svelte cannot be
 * mounted here (full Tauri window context), so this reads the source.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = readFileSync(resolve(__dirname, 'Settings.svelte'), 'utf8');
const LINE =
  "Backups don't include your API keys. After restoring on another computer, enter your keys again in Settings.";

function backupsSection(): string {
  const start = source.indexOf('<div class="section-title">BACKUPS</div>');
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf('<div class="section-title">', start + 1);
  return source.slice(start, end === -1 ? undefined : end);
}

describe('Settings: Backups keys line (#555)', () => {
  it('shows the exact line in the Backups section', () => {
    expect(backupsSection()).toContain(LINE);
  });

  it('shows the line once in Settings', () => {
    expect(source.split(LINE).length - 1).toBe(1);
  });

  it('does not name a computer brand in the line', () => {
    const found = [...backupsSection().matchAll(/<div class="form-row-sublabel">([^<]*)<\/div>/g)]
      .map((m) => m[1])
      .filter((text) => text.includes('API keys'));
    expect(found.length).toBe(1);
    expect(found[0].toLowerCase()).not.toMatch(/\bmac\b|macos|windows|linux/);
  });
});
