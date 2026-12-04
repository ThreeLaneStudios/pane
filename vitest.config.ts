import { defineConfig } from 'vitest/config';
import { resolve } from 'path';
import { compile } from 'svelte/compiler';
import type { Plugin } from 'vite';

/**
 * Minimal Svelte compiler transform for Vitest.
 *
 * @sveltejs/vite-plugin-svelte v6 requires vite 6+ (server.environments API),
 * but vitest bundles vite 5. This lightweight plugin uses svelte/compiler
 * directly, which works with any vite version and avoids the incompatibility.
 *
 * Covers: .svelte file compile → ESM JS (client output).
 * Does NOT cover: HMR, CSS extraction, SSR, preprocessors — not needed for unit tests.
 */
// TODO: Replace with @sveltejs/vite-plugin-svelte v6 once vitest bundles Vite 6 (currently stuck on Vite 5).
const svelteLite: Plugin = {
  name: 'svelte-lite-test',
  transform(code: string, id: string) {
    if (!id.endsWith('.svelte')) return null;
    try {
      const result = compile(code, {
        filename: id,
        generate: 'client',
        dev: false,
        css: 'injected',
      });
      return {
        code: result.js.code,
        map: result.js.map,
      };
    } catch (e: any) {
      this.error(`svelte-lite-test: failed to compile ${id}: ${e.message}`);
    }
  },
};

export default defineConfig({
  plugins: [svelteLite],
  resolve: {
    // Use browser exports (index-client.js) for packages that distinguish
    // server vs browser (e.g. svelte's mount/unmount are browser-only).
    conditions: ['browser', 'import', 'module', 'default'],
    alias: {
      '$lib': resolve(__dirname, './src/lib'),
      '$app': resolve(__dirname, './src/app-mocks'),
    },
  },
  test: {
    // #470 PR 547: also collects `e2e/journeys/**/*.test.ts` -- the
    // runner's own permanent self-tests (e.g. `_fill.test.ts`, §25.13 rule
    // 14), which need the same jsdom environment as every `src/` unit
    // test and nothing Tauri-specific. Scoped to `journeys/`, not all of
    // `e2e/` -- `e2e/tests/**/*.spec.ts` and `e2e/journeys/**/*.journey.ts`
    // are Playwright specs (Playwright's own `test()`, a different runner,
    // already collected by `e2e/playwright.config.ts`'s own projects) and
    // must never be picked up here too.
    // #470 Coverage PR 1: also collects `e2e/docs-template/**/*.test.ts` --
    // the self-tests for `generate.ts`'s `discoverKnownJourneys` and
    // `page.ts`'s multi-fork rendering (§25.13 rule 18), same jsdom-free,
    // plain-Node-API shape `e2e/journeys/**/*.test.ts` was already widened
    // for (see that glob's own comment below).
    // #585 PR 2 of 4: also collects `e2e/pane-driver/**/*.test.ts` -- the
    // driver CLI's own self-test (`_driver.test.ts`), same jsdom
    // environment `_fill.test.ts` already needs for the identical reason
    // (exercising a webview-bound script string via `eval` against a
    // real DOM, not a mock of its own logic).
    include: [
      'src/**/*.{test,spec}.{js,ts}',
      'e2e/journeys/**/*.test.ts',
      'e2e/docs-template/**/*.test.ts',
      'e2e/pane-driver/**/*.test.ts',
    ],
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./vitest-setup.ts'],
  },
});
