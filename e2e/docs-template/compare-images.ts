#!/usr/bin/env node
// #470 Coverage PR 1 -- "make unchanged-detection REAL" (§470 batch scope
// §3): journeys.yml's old guard compared PNG *bytes* via `git diff
// --cached --quiet` across the whole staged tree. Reed's audit named why
// that's not a real check at N>1: §25.13's own determinism rule only
// binds manifest.json's content, explicitly allowing PNG bytes to vary
// run to run (anti-aliasing/render-timing noise) -- so a byte-diff over
// images is expected to show "changed" almost every run, whether or not
// the screen being captured actually looks any different.
//
// This script answers the real question -- "do these two PNGs decode to
// the same pixels" -- using the SAME dependency-free decoder
// `e2e/helpers/screenshot.ts` already has (no new PNG-decoding package).
//
// Usage: node compare-images.ts <old-path> <new-path>
// Exit code 0  -- both files exist and decode to identical pixels (same
//                 width/height/colorType, byte-identical pixel buffer).
//                 Nothing is printed on this path except on explicit
//                 request, so a caller can test `$?` directly in a loop.
// Exit code 1  -- both files exist but decode to different pixels, OR
//                 <old-path> does not exist (a brand-new image always
//                 counts as "changed" -- there is nothing to compare
//                 against). A one-line reason is printed to stderr.
// Exit code 2  -- usage error, or a file exists but fails to decode as a
//                 PNG at all (treated as a hard error, not "different",
//                 since that would hide a real problem with the file).
import fs from 'node:fs';
import { decodePng } from '../helpers/screenshot.ts';

function decodeOrExit(path: string): ReturnType<typeof decodePng> {
  try {
    return decodePng(fs.readFileSync(path));
  } catch (err) {
    console.error(`compare-images: failed to decode ${path} as PNG: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(2);
  }
}

function main(): void {
  const [oldPath, newPath] = process.argv.slice(2);
  if (!oldPath || !newPath) {
    console.error('usage: compare-images.ts <old-path> <new-path>');
    process.exit(2);
  }

  if (!fs.existsSync(oldPath)) {
    console.error(`compare-images: ${oldPath} does not exist -- treating as changed (new image)`);
    process.exit(1);
  }
  if (!fs.existsSync(newPath)) {
    // The caller always has a freshly generated image on disk before
    // calling this script -- a missing `newPath` is a caller bug, not a
    // "same"/"different" question.
    console.error(`compare-images: ${newPath} does not exist`);
    process.exit(2);
  }

  const oldDecoded = decodeOrExit(oldPath);
  const newDecoded = decodeOrExit(newPath);

  if (
    oldDecoded.width !== newDecoded.width ||
    oldDecoded.height !== newDecoded.height ||
    oldDecoded.colorType !== newDecoded.colorType
  ) {
    console.error(
      `compare-images: ${oldPath} (${oldDecoded.width}x${oldDecoded.height}, colorType ${oldDecoded.colorType}) ` +
      `differs in shape from ${newPath} (${newDecoded.width}x${newDecoded.height}, colorType ${newDecoded.colorType})`,
    );
    process.exit(1);
  }

  if (!oldDecoded.pixels.equals(newDecoded.pixels)) {
    console.error(`compare-images: ${oldPath} and ${newPath} decode to the same size but different pixels`);
    process.exit(1);
  }

  // Identical pixels -- same screen, new compression noise only.
  process.exit(0);
}

main();
