/**
 * #756 piece B: Settings (internal Ollama provider) says "This is not Ollama".
 * Settings.svelte needs the full Tauri window context, so, as in the sibling
 * Settings.*.test.ts files, these are source-level assertions.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SOURCE = readFileSync(resolve(__dirname, 'Settings.svelte'), 'utf-8');
const probeFn = SOURCE.slice(SOURCE.indexOf('async function probeInternalOllama'), SOURCE.indexOf('async function loadInternalProviderModels'));

describe('#756 Settings probeInternalOllama', () => {
  it('handles not_ollama through the shared helper', () => {
    expect(SOURCE).toMatch(/import \{[^}]*notOllamaBody[^}]*\} from '\$lib\/utils\/ollama'/);
    expect(probeFn).toContain("'not_ollama'");
    expect(probeFn).toMatch(/notOllamaBody\(endpoint, !!result\.looks_openai_compatible/);
  });

  it('the not_ollama branch is an error and records the class', () => {
    const branch = probeFn.slice(probeFn.indexOf("'not_ollama'"));
    expect(branch.slice(0, 400)).toContain("internalConnectionStatus = 'error'");
    expect(branch.slice(0, 400)).toContain("internalOllamaErrorClass = 'not_ollama'");
  });

  it('no longer claims "Found Ollama" for a non-Ollama server', () => {
    const branch = probeFn.slice(probeFn.indexOf("'not_ollama'"), probeFn.indexOf("'tags_failed'") > probeFn.indexOf("'not_ollama'") ? probeFn.indexOf("'tags_failed'") : undefined);
    expect(branch).not.toContain('Connected to Ollama');
  });
});
