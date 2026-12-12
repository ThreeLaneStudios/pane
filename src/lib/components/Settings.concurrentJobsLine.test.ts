/**
 * #834: the "Concurrent jobs" row in Settings keeps its label and says what
 * the limit does (docs/spec/runtime.md section 36.2.2). Settings.svelte cannot
 * be mounted here (full Tauri window context), so this reads the source.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const source = readFileSync(resolve(__dirname, 'Settings.svelte'), 'utf8');

describe('Settings: Concurrent jobs line (#834)', () => {
  it('keeps the label "Concurrent jobs"', () => {
    expect(source).toContain('<div class="form-row-label">Concurrent jobs</div>');
  });

  it('shows the exact line under the label', () => {
    expect(source).toContain(
      '<div class="form-row-sublabel">The most scheduled jobs that run at the same time. Others queue until one finishes. Reminders and chat turns are never counted.</div>',
    );
  });

  it('does not use the old line or the word slot in the row', () => {
    expect(source).not.toContain('How many scheduled jobs the scheduler runs at once');
    const start = source.indexOf('<div class="form-row-label">Concurrent jobs</div>');
    expect(source.slice(start, start + 600).toLowerCase()).not.toContain('slot');
  });

  it('keeps the input range 1 to 20', () => {
    const start = source.indexOf('<div class="form-row-label">Concurrent jobs</div>');
    const block = source.slice(start, start + 1600);
    expect(block).toContain('min="1"');
    expect(block).toContain('max="20"');
  });
});
