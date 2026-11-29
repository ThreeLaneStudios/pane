import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { expect } from '@playwright/test';
import type { TauriPage } from '@srsholmes/tauri-playwright';

// Extracted from e2e/tests/smoke.spec.ts (#470 PR 3) per the convention
// posted on issue #470 (comment 7169240575): "every screenshot call passes
// an explicit path, and every assertion reads from the file on disk --
// never from the returned buffer. This belongs in one shared helper... so
// no journey author can reintroduce either mistake." Moved verbatim, not
// rewritten -- the decode/validate logic itself was already correct (PR
// #472's final audit, §5).
//
// Why disk-only: tauri-plugin-playwright 0.4.1's screenshot() returns a
// populated Buffer only when called with NO `path`; when a `path` IS
// passed, it writes the PNG to disk and returns an EMPTY buffer. PR #472
// hit both failure modes in sequence (no file ever written, then a correct
// capture read as a false "bytes: 0" failure) before landing on
// disk-only validation -- see that PR's own history for the full story.

/**
 * Minimal, dependency-free PNG decoder (8-bit depth, color types
 * 0/2/3/4/6) -- just enough to defilter scanlines back to raw pixel
 * bytes. No PNG-decoding package exists in this project's dependencies,
 * and this helper intentionally doesn't add one. Throws on anything it
 * doesn't understand (e.g. a 16-bit-depth or interlaced PNG) rather than
 * silently passing.
 *
 * #470 Coverage PR 1 (unchanged-detection, journeys.yml's "Stage the
 * takeover" step): exported so `e2e/docs-template/compare-images.ts` can
 * reuse this SAME decoder to compare two screenshots by decoded pixels
 * rather than bytes -- PNG encoding carries real run-to-run noise
 * (anti-aliasing/render-timing), confirmed by this file's own existing
 * determinism comments elsewhere ("only the PNGs' pixel bytes are
 * allowed to vary"). Reusing this decoder, not adding a PNG-diff
 * dependency, keeps that "no PNG-decoding package" rule intact.
 */
export function decodePng(buf: Buffer): { width: number; height: number; channels: number; colorType: number; pixels: Buffer } {
  let offset = 8; // skip the 8-byte PNG signature
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  const idatParts: Buffer[] = [];
  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.toString('ascii', offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
    } else if (type === 'IDAT') {
      idatParts.push(data);
    } else if (type === 'IEND') {
      break;
    }
    offset += 8 + len + 4;
  }
  if (bitDepth !== 8) {
    throw new Error(`screenshot PNG: unsupported bit depth ${bitDepth} (expected 8)`);
  }
  const channelsByColorType: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const channels = channelsByColorType[colorType];
  if (!channels) {
    throw new Error(`screenshot PNG: unsupported color type ${colorType}`);
  }
  const inflated = zlib.inflateSync(Buffer.concat(idatParts));
  const rowBytes = width * channels;
  const pixels = Buffer.alloc(rowBytes * height);
  let prevRowStart = -1;
  for (let y = 0; y < height; y++) {
    const inRowStart = y * (rowBytes + 1);
    const filterType = inflated[inRowStart];
    const outRowStart = y * rowBytes;
    for (let x = 0; x < rowBytes; x++) {
      const raw = inflated[inRowStart + 1 + x];
      const a = x >= channels ? pixels[outRowStart + x - channels] : 0;
      const b = prevRowStart >= 0 ? pixels[prevRowStart + x] : 0;
      const c = x >= channels && prevRowStart >= 0 ? pixels[prevRowStart + x - channels] : 0;
      let value: number;
      switch (filterType) {
        case 0:
          value = raw;
          break;
        case 1:
          value = (raw + a) & 0xff;
          break;
        case 2:
          value = (raw + b) & 0xff;
          break;
        case 3:
          value = (raw + ((a + b) >> 1)) & 0xff;
          break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          value = (raw + pred) & 0xff;
          break;
        }
        default:
          throw new Error(`screenshot PNG: unsupported filter type ${filterType} on row ${y}`);
      }
      pixels[outRowStart + x] = value;
    }
    prevRowStart = outRowStart;
  }
  return { width, height, channels, colorType, pixels };
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function pngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = zlib.crc32(Buffer.concat([typeBuf, data])) >>> 0;
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc, 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

/**
 * Minimal, dependency-free PNG encoder -- the write side `decodePng` above
 * never needed until this PR's crop option (§25.13 round 2, PR 483):
 * cropping means writing a SMALLER real PNG back to disk, not slicing
 * bytes out of the original file. Always emits filter type 0 (None) per
 * scanline -- correctness over compression ratio, same dependency-free
 * reasoning `decodePng`'s own header comment gives for not adding a
 * decoding package; these are small, already-lossless captures, not a
 * performance-sensitive path. `zlib.crc32` (Node 22.2+, available here --
 * this repo already requires Node 26, see e2e/docs-template/generate.ts's
 * header comment) avoids hand-rolling a CRC table for a one-off encoder.
 */
function encodePng({
  width,
  height,
  colorType,
  pixels,
}: {
  width: number;
  height: number;
  colorType: number;
  pixels: Buffer;
}): Buffer {
  const channelsByColorType: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
  const channels = channelsByColorType[colorType];
  if (!channels) {
    throw new Error(`screenshot PNG encode: unsupported color type ${colorType}`);
  }
  const rowBytes = width * channels;
  const filtered = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y++) {
    filtered[y * (rowBytes + 1)] = 0; // filter type 0 (None)
    pixels.copy(filtered, y * (rowBytes + 1) + 1, y * rowBytes, (y + 1) * rowBytes);
  }
  const idatData = zlib.deflateSync(filtered);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0; // compression method
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // interlace method

  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idatData),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Proves the frame isn't a blank/uniform capture -- the exact failure mode
 * a byte-size check alone misses, since a solid-color 1280x800 PNG still
 * compresses to several KB (verified locally: ~5.9KB), comfortably past
 * any "non-empty file" size threshold.
 */
function analyzeVariation({ width, height, channels, pixels }: { width: number; height: number; channels: number; pixels: Buffer }) {
  const totalPixels = width * height;
  const sampleStep = Math.max(1, Math.floor(totalPixels / 20000));
  const distinctColors = new Set<string>();
  let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0;
  for (let p = 0; p < totalPixels; p += sampleStep) {
    const i = p * channels;
    const r = pixels[i];
    const g = channels >= 2 ? pixels[i + 1] : r;
    const b = channels >= 3 ? pixels[i + 2] : r;
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    if (g < minG) minG = g;
    if (g > maxG) maxG = g;
    if (b < minB) minB = b;
    if (b > maxB) maxB = b;
    distinctColors.add(`${r},${g},${b}`);
  }
  return {
    distinctSampledColors: distinctColors.size,
    maxChannelRange: Math.max(maxR - minR, maxG - minG, maxB - minB),
  };
}

export type ScreenshotVariation = { distinctSampledColors: number; maxChannelRange: number };

/**
 * #470 Part 2 round 2 (§25.13 rule 11, rewritten): a journey step no
 * longer names either half of this -- the runner (`_runner.ts` +
 * `_frame.ts`) derives both the region AND the padding from the real
 * elements a step touched, and passes the result here as `rect`. The
 * `selector` branch is kept as the general-purpose crop primitive this
 * type has always been (still used by anything that wants to crop to
 * one known element's own bounding box directly, e.g. a future non-
 * journey caller) -- it's simply no longer how a journey step requests
 * a frame.
 */
export type ScreenshotCropOptions =
  | {
      /**
       * CSS selector for the element whose real bounding box becomes the
       * crop region -- a `getBoundingClientRect()` call (see the
       * plugin's own `Command::BoundingBox` handler), not a guessed or
       * hardcoded rectangle, so a layout change moves the crop with it
       * instead of silently cropping the wrong area.
       */
      selector: string;
      /** Padding added on every side, in CSS pixels. */
      paddingPx: number;
    }
  | {
      /**
       * A rect already computed in CSS px (viewport coordinates) --
       * `_frame.ts`'s derived frame, for instance. No selector lookup
       * happens for this branch; the rect is used exactly as given.
       */
      rect: { x: number; y: number; width: number; height: number };
      /** Padding added on every side, in CSS pixels. */
      paddingPx: number;
    };

/**
 * The legibility range, native px -- #470 Part 2 scope (comment
 * 7240629036), originally §25.13 rule 12. Derived, not guessed, against
 * `paneapp-ai`'s real docs column:
 *
 *   .d-art (paneapp-ai/src/lib/styles/docs.css:178-180):
 *     max-width: 960px; padding: ... clamp(32px, 5vw, 72px) ...;
 *   960 - 72*2 = 816px CSS content column (a hard ceiling: both the
 *   960px cap and the 72px padding clamp's own ceiling hold at any
 *   viewport >= 1440px wide, so this isn't a "typical case" number).
 *   Capture is at 2x device pixels (GDK_SCALE=2, e2e-linux.yml) -> an
 *   N-px-wide native PNG represents N/2 CSS px of real app content.
 *   Forced to `width: 100%` inside the 816px column (.d-shot has no
 *   max-width of its own), the display scale is 816 / (N/2) = 1632/N.
 *   N <= 1632 -> scale >= 1.0 -> never shown smaller than it appeared
 *   live. N = 1632 is therefore the exact boundary, zero margin.
 *
 * Matt's ruling, #470 Part 2 round 2: this range is now a LOGGED NOTE,
 * not a gate -- a derived frame (§25.13 rule 11) is sized by what the
 * step actually needs, never hand-picked, so the failure mode this
 * range originally guarded against (a human picking too-wide-or-narrow a
 * selector) no longer exists to guard against. `captureAndValidateScreenshot`
 * logs when a crop falls outside [`MIN_CROP_NATIVE_WIDTH_PX`,
 * `MAX_CROP_NATIVE_WIDTH_PX`] for visibility, but does not fail the run
 * on it -- §25.13 rule 12 is the containment hard-gate now (`_frame.ts`'s
 * `deriveStepFrame`). This constant and its derivation stay for the log
 * line's own context; adjust it if Matt wants a different number logged.
 */
export const MAX_CROP_NATIVE_WIDTH_PX = 1632;

/**
 * The mirror risk Part 2's own scope doc names (§B.5 / 2e) and leaves
 * unresolved: the ceiling above stops a crop from being shown SMALLER
 * than life (good), but says nothing about a crop so much NARROWER than
 * the 816px CSS column that `width: 100%` blows it up well past life
 * size, visibly softening/blurring it. Symmetric choice, same derivation
 * family as the ceiling: the ceiling is "never shown below 1.0x life
 * size" (scale = 1632/N >= 1 at N <= 1632); this floor is "never
 * enlarged past 2.0x life size" (scale = 1632/N <= 2 at N >= 816) --
 * half the ceiling, chosen so the one existing crop in the repo today
 * (`DIALOG_CROP`, ~1176px native) comfortably clears it with margin,
 * rather than picking a floor that would silently fail the already-
 * shipped, already-reviewed dialog crop. Same adjustability note as the
 * ceiling above: this is a derived starting point, not a number Matt has
 * ruled on -- flagged in the PR description, not just here.
 */
export const MIN_CROP_NATIVE_WIDTH_PX = 816;

export type ScreenshotThresholds = {
  /**
   * Minimum on-disk byte size. Default: scaled to the captured image's
   * own pixel count (see `defaultMinBytesForPixelCount` below), NOT a
   * fixed 1024 any more -- #470 Part 2 scope doc's own named risk: a
   * fixed floor sized for a 2400x1600 full frame will false-fail a
   * legitimate, correctly-captured small crop once `crop` is required on
   * every step (most crops are now much smaller than a full frame).
   * Pass this explicitly to opt back into a fixed floor.
   */
  minBytes?: number;
  /** Minimum distinct sampled colors (blank-frame rejection). Default 10. */
  minDistinctColors?: number;
  /** Minimum max-channel range (blank-frame rejection). Default 20. */
  minChannelRange?: number;
  /** Bounded deadline for the stability wait below. Default 10000ms. */
  stabilityTimeoutMs?: number;
};

/**
 * Scales the byte-size floor to the image's own pixel count, anchored to
 * the ORIGINAL fixed floor's implied density (1024 bytes / a 2400x1600
 * full frame) rather than a newly invented ratio -- so a full-window
 * capture still needs exactly the same 1024 bytes it always did, and a
 * crop a tenth that size only needs roughly a tenth as many bytes to
 * clear a real, non-truncated, non-blank capture. Floored at 128 bytes
 * so a pathologically tiny crop still can't pass as "basically empty."
 */
function defaultMinBytesForPixelCount(width: number, height: number): number {
  const BASELINE_PIXELS = 2400 * 1600; // the full-window frame the old fixed 1024-byte floor was originally sized against
  const BASELINE_MIN_BYTES = 1024;
  const scaled = Math.round((width * height / BASELINE_PIXELS) * BASELINE_MIN_BYTES);
  return Math.max(128, scaled);
}

// PR 480 round 2 — moved here from per-step polls in individual journeys
// (e.g. create-an-agent.journey.ts's deleted `dotPaintedActiveExpr`,
// `activeTabContrastExpr`, `ctaPaintedEnabledExpr`). Five separate
// bespoke paint checks across four journey steps still missed a real
// defect (screenshot 05 showed the wrong progress dot in CI run
// 46011622928) because each one only knew how to watch ONE specific CSS
// property on ONE specific element. This helper doesn't guess which
// property might still be animating -- it asks the browser what's
// actually still running, for the whole document, every time, so no
// journey author has to rediscover "the painted pixel lags the class/
// attribute" for each new element they add a screenshot of.
//
// Id used to find/remove the injected caret-hiding <style> tag so
// repeated calls across steps don't stack duplicate elements.
const CARET_HIDE_STYLE_ID = '__e2e-caret-hide__';

/**
 * #470 Coverage PR 2 fix 1/2 (diagnosis, replacing the stale comment this
 * block used to carry): a blinking text-input caret is real, continuous
 * repaint that `document.getAnimations()` cannot see (it's not a CSS
 * animation or transition -- most engines implement it as a timer-driven
 * native paint), so it's exactly the thing the byte-identical-consecutive-
 * capture check (condition (b) below) is supposed to be immune to only
 * because nothing is blinking. The caret-color rule below is kept, but it
 * is NOT what makes that true: pixel-sampling confirmed directly
 * (screenshot 04, `name-your-agent`, and both `connect-anthropic`'s/
 * `connect-venice`'s `enter-api-key` screenshots in coverage PR 1) that
 * WebKitGTK -- the engine `e2e-linux.yml` actually runs against -- does
 * not honor `caret-color` on a native `<input>`/`<textarea>` at all; the
 * property is set, the engine ignores it. Every prior passing run was
 * relying on luck: the byte-identical backstop happening to sample two
 * frames in the same blink phase. That luck held often enough for
 * `name-your-agent` not to visibly show a cursor most of the time, but
 * independently caused a real cross-run flake there (coverage PR 1's own
 * round 2 review, §7: the SAME commit's `04-name-your-agent.png`
 * decoded to different pixels across two CI runs ~45s apart -- "most
 * likely caret-blink... not a logic bug," correctly guessed, now
 * confirmed) -- and for the two provider journeys' API-key field, the
 * blink simply landed the other way: a caret visible in the committed
 * screenshot.
 *
 * The actual fix, general for every field kind (text input, textarea,
 * contenteditable) and every engine, not just WebKitGTK: a caret cannot
 * render on an element that is not focused, under any browser, regardless
 * of CSS support. So `hideCaret` now blurs whatever element currently
 * holds focus (if any) before the stability wait runs, and `restoreCaret`
 * refocuses that same element once the capture is done -- the step that
 * follows sees focus exactly as it left it. This is the fix for BOTH
 * coverage-PR-2 items: the two provider screenshots' visible cursor (fix
 * 1) and `name-your-agent`'s cross-run pixel flake (fix 2) are the same
 * root cause, closed by the same change, in the one helper every journey
 * screenshot already goes through unconditionally (§25.13 rule 8) -- no
 * per-step, per-journey, or per-field-kind handling anywhere.
 *
 * The `caret-color` style rule stays: harmless, works in at least some
 * engines/contexts, and removing it would be an unrelated behavior change
 * with no evidence it's safe. The blur is what actually does the work now.
 * `window.${CARET_HIDE_REFOCUS_FLAG}` carries the blurred element (a real
 * object reference, never serialized back to Node) from `hideCaret` to
 * the matching `restoreCaret` call -- both run inside the SAME page
 * context for the duration of one `waitForScreenStable` call, so a plain
 * global survives the round trip without needing the plugin's
 * request/response channel to carry a DOM handle.
 */
const CARET_HIDE_REFOCUS_FLAG = '__e2eCaretHideRefocusTarget__';

async function hideCaret(tauriPage: TauriPage): Promise<void> {
  await tauriPage.evaluate(`(() => {
    if (!document.getElementById('${CARET_HIDE_STYLE_ID}')) {
      const style = document.createElement('style');
      style.id = '${CARET_HIDE_STYLE_ID}';
      style.textContent = '*, *::before, *::after { caret-color: transparent !important; }';
      document.head.appendChild(style);
    }
    const active = document.activeElement;
    const canBlur = active && active !== document.body && typeof active.blur === 'function';
    window.${CARET_HIDE_REFOCUS_FLAG} = canBlur ? active : null;
    if (canBlur) active.blur();
  })()`);
}

async function restoreCaret(tauriPage: TauriPage): Promise<void> {
  await tauriPage.evaluate(`(() => {
    const style = document.getElementById('${CARET_HIDE_STYLE_ID}');
    if (style) style.remove();
    const target = window.${CARET_HIDE_REFOCUS_FLAG};
    if (target && typeof target.focus === 'function') target.focus();
    window.${CARET_HIDE_REFOCUS_FLAG} = null;
  })()`);
}

/**
 * Waits until the screen is visually stable, then captures it to
 * `screenshotPath` and returns the captured bytes. Two conditions, both
 * must hold:
 *
 * (a) `document.getAnimations()` -- every running CSS animation/
 *     transition on the whole document, not a hand-picked selector --
 *     reports nothing still running or pending.
 * (b) Two screenshots taken back to back are byte-identical. This is
 *     the backstop for anything (a) can't see: a late image decode, a
 *     JS-driven repaint with no Web Animations entry, etc.
 *
 * The caret is hidden for the duration (see `hideCaret` above) so a
 * blinking cursor can't make (b) loop forever.
 *
 * Bounded by `timeoutMs`; throws a specific error naming which
 * condition never settled rather than silently returning an unstable
 * frame. No sleeps -- (a) polls via the plugin's own `waitForFunction`,
 * and (b) is paced by the real round-trip latency of each native
 * screenshot call, not an added delay.
 */
async function waitForScreenStable(
  tauriPage: TauriPage,
  screenshotPath: string,
  timeoutMs: number,
): Promise<Buffer> {
  const deadline = Date.now() + timeoutMs;
  const tmpA = `${screenshotPath}.stability-a.png`;
  const tmpB = `${screenshotPath}.stability-b.png`;

  await hideCaret(tauriPage);
  try {
    // PR 483 round 2: close a real one-frame race that let screenshot 01
    // ("General" still highlighted while the Agents tab's content was
    // already on screen) through intermittently. A CSS transition
    // triggered by the DOM mutation this screenshot call follows (here,
    // Settings.svelte's `.seg-btn.active` toggle, `transition: all 0.2s`)
    // is not necessarily a `getAnimations()`-visible Animation on the SAME
    // tick as that mutation -- browsers defer creating the actual
    // CSSTransition object to the next style-recalc/paint pass, not the
    // microtask that changed the class. Calling (a) below before that
    // pass has happened sees an EMPTY `getAnimations()` list -- which (a)
    // reads as "nothing running", vacuously true -- even though a
    // transition is about to start, so (a) could return immediately and
    // (b)'s byte-identical backstop could then lock onto two frames both
    // taken before the transition had rendered a single visible step.
    // This is a real gap in THIS helper, not in the opening step's check
    // (which already asserts the correct app state, `activeTab ===
    // 'agents'`, before this function is ever called) -- PR 474 round 3's
    // deleted per-step poll on this same surface was reading the tab's
    // painted colour directly, which this double-`requestAnimationFrame`
    // replaces with an equivalent, helper-level guarantee: by the time it
    // resolves, the browser has committed at least one real style-recalc-
    // and-paint cycle since the action that preceded this screenshot, so
    // any transition that cycle creates is already a "running" Animation
    // (a) can actually see, instead of one (a) can race past. Not a sleep
    // -- bounded by two real frame callbacks, not a fixed-duration timer,
    // and it costs at most ~1-2 frames (well under 32ms) when nothing is
    // transitioning at all. The quadrupled pixel count (2x resolution,
    // this same PR's docs-template work) didn't create this race -- it's
    // a one-frame registration gap present at any resolution -- but it
    // plausibly shifted how often CI's actual polling cadence landed
    // inside the pre-existing window, which is why this surfaced as
    // "intermittent" rather than "always wrong".
    await tauriPage.evaluate(
      'new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    );

    // (a) All running animations/transitions finished.
    const animationsSettledExpr =
      `document.getAnimations().every((a) => a.playState !== 'running' && a.playState !== 'pending')`;
    try {
      await tauriPage.waitForFunction(animationsSettledExpr, Math.max(1, deadline - Date.now()));
    } catch {
      throw new Error(
        `screenshot stability wait for ${screenshotPath} timed out after ${timeoutMs}ms: ` +
        `document.getAnimations() still reports a running/pending CSS animation or ` +
        `transition on the page.`,
      );
    }

    // (b) Two consecutive captures byte-identical.
    let previous: Buffer | null = null;
    let previousPath = tmpB;
    for (;;) {
      const current = previousPath === tmpA ? tmpB : tmpA;
      await tauriPage.screenshot({ path: current });
      const bytes = fs.readFileSync(current);
      if (previous && bytes.equals(previous)) {
        fs.copyFileSync(current, screenshotPath);
        return bytes;
      }
      if (Date.now() > deadline) {
        throw new Error(
          `screenshot stability wait for ${screenshotPath} timed out after ${timeoutMs}ms: ` +
          `could not confirm two consecutive captures were byte-identical (something kept ` +
          `repainting that document.getAnimations() could not see).`,
        );
      }
      previous = bytes;
      previousPath = current;
    }
  } finally {
    fs.rmSync(tmpA, { force: true });
    fs.rmSync(tmpB, { force: true });
    await restoreCaret(tauriPage);
  }
}

/**
 * Crops the full-frame screenshot already written to `screenshotPath`
 * down to `crop`'s real region, padded by `crop.paddingPx` CSS pixels on
 * every side, and overwrites the file with the smaller PNG. An option
 * on `captureAndValidateScreenshot`, not a per-step hardcoded rectangle
 * (PR 483 round 2) -- a caller opts in by passing `crop`; a caller that
 * doesn't (e.g. `smoke.spec.ts`'s whole-window sanity screenshot) is
 * untouched.
 *
 * `crop` is either `{ selector, paddingPx }` (looks up the element's own
 * bounding box, e.g. a non-journey caller that wants exactly one
 * element) or `{ rect, paddingPx }` (a rect already computed in CSS px --
 * #470 Part 2 round 2, `_frame.ts`'s derived frame for every journey
 * step). Both branches end up with the same `box` shape; everything
 * downstream treats the two identically.
 *
 * `boundingBox()`/a derived rect both report CSS pixels
 * (`getBoundingClientRect()`'s native unit); the on-disk screenshot is
 * captured in device pixels (e.g. 2x under `e2e-linux.yml`'s
 * `GDK_SCALE=2`). Rather than trust `window.devicePixelRatio` as a
 * second, separately-sourced assumption that could drift from whatever
 * the native capture path actually used, the scale factor here is
 * derived from the two real signals that settle the question directly
 * for THIS capture: the screenshot's own decoded pixel width and the
 * page's own `window.innerWidth` at the moment of capture.
 * Self-consistent on any platform/scale by construction.
 */
async function cropScreenshotToElement(
  tauriPage: TauriPage,
  screenshotPath: string,
  crop: ScreenshotCropOptions,
): Promise<Buffer> {
  const fullBytes = fs.readFileSync(screenshotPath);
  const decoded = decodePng(fullBytes);

  const box = 'rect' in crop ? crop.rect : await tauriPage.boundingBox(crop.selector);
  if (!box) {
    throw new Error(`screenshot crop: no element matched selector ${JSON.stringify((crop as { selector: string }).selector)}`);
  }
  const innerWidthCss = Number(await tauriPage.evaluate('window.innerWidth'));
  const scale = decoded.width / innerWidthCss;

  const x0 = Math.max(0, Math.round((box.x - crop.paddingPx) * scale));
  const y0 = Math.max(0, Math.round((box.y - crop.paddingPx) * scale));
  const x1 = Math.min(decoded.width, Math.round((box.x + box.width + crop.paddingPx) * scale));
  const y1 = Math.min(decoded.height, Math.round((box.y + box.height + crop.paddingPx) * scale));
  const cropWidth = x1 - x0;
  const cropHeight = y1 - y0;
  if (cropWidth <= 0 || cropHeight <= 0) {
    throw new Error(
      `screenshot crop: computed an empty region for ${JSON.stringify(crop)} ` +
      `(box=${JSON.stringify(box)}, scale=${scale})`,
    );
  }

  const croppedPixels = Buffer.alloc(cropWidth * cropHeight * decoded.channels);
  for (let row = 0; row < cropHeight; row++) {
    const srcStart = ((y0 + row) * decoded.width + x0) * decoded.channels;
    const srcEnd = srcStart + cropWidth * decoded.channels;
    decoded.pixels.copy(croppedPixels, row * cropWidth * decoded.channels, srcStart, srcEnd);
  }

  const croppedPng = encodePng({
    width: cropWidth,
    height: cropHeight,
    colorType: decoded.colorType,
    pixels: croppedPixels,
  });
  fs.writeFileSync(screenshotPath, croppedPng);
  return croppedPng;
}

/**
 * Captures a screenshot to `screenshotPath` and validates it from disk --
 * never from `tauriPage.screenshot()`'s returned buffer, which
 * tauri-plugin-playwright 0.4.1 returns empty (`Buffer.alloc(0)`)
 * unconditionally whenever a `path` is passed.
 *
 * Validation carries four checks: file exists, on-disk size > threshold,
 * distinctSampledColors > threshold, maxChannelRange > threshold. The
 * native-pixel-width range (#470 Part 2, originally §25.13 rule 12) is
 * LOGGED, not enforced, as of Part 2 round 2 -- Matt's ruling: a derived
 * frame (rule 11) is sized by what the step actually needs, so a human-
 * judgment legibility gate no longer has a human judgment call to catch.
 * §25.13 rule 12 is now the containment hard-gate in `_frame.ts`'s
 * `deriveStepFrame`, which runs and can fail the step BEFORE this
 * function is ever called.
 *
 * PR 480 round 2: before any of that, waits for the screen to be
 * visually stable (see `waitForScreenStable` above) -- every journey
 * step's screenshot goes through this one function, so the stability
 * wait applies everywhere without any journey file asking for it.
 *
 * PR 483 round 2 / #470 Part 2: `crop`, when passed, crops the just-
 * captured full-frame PNG down to its region (see
 * `cropScreenshotToElement` above) before any of the validation below
 * runs -- so the size-floor and blank-frame colour heuristics are both
 * proven against the SAME bytes a step actually ships, not the full
 * frame it was cropped from. `crop` is optional: omitting it captures
 * the whole window untouched (`smoke.spec.ts`'s own sanity screenshot,
 * which genuinely wants the whole window, does this). Every journey
 * step always passes one -- `_runner.ts` derives it via `_frame.ts`
 * before calling this function -- but this primitive itself doesn't
 * require a journey to be the caller.
 */
export async function captureAndValidateScreenshot(
  tauriPage: TauriPage,
  screenshotPath: string,
  thresholds: ScreenshotThresholds = {},
  crop?: ScreenshotCropOptions,
): Promise<{ onDisk: Buffer; variation: ScreenshotVariation }> {
  const { minDistinctColors = 10, minChannelRange = 20, stabilityTimeoutMs = 10000 } = thresholds;

  fs.mkdirSync(path.dirname(screenshotPath), { recursive: true });
  let onDisk = await waitForScreenStable(tauriPage, screenshotPath, stabilityTimeoutMs);

  if (crop !== undefined) {
    onDisk = await cropScreenshotToElement(tauriPage, screenshotPath, crop);
  }

  // It must actually have landed on disk at the given path.
  expect(fs.existsSync(screenshotPath)).toBe(true);

  // Decode first (needed both for the pixel-count-scaled byte floor below
  // and for the blank-frame variation check) -- decoding before the size
  // check, not after, is the one ordering change Part 2 makes here.
  const decoded = decodePng(onDisk);

  // #470 Part 2 round 2: logged for visibility, never thrown -- see this
  // function's own doc comment above for why the gate moved to
  // `_frame.ts`'s containment check instead.
  if (crop !== undefined && (decoded.width > MAX_CROP_NATIVE_WIDTH_PX || decoded.width < MIN_CROP_NATIVE_WIDTH_PX)) {
    console.log(
      `[screenshot width note] ${screenshotPath} is ${decoded.width}px native wide, outside the ` +
      `[${MIN_CROP_NATIVE_WIDTH_PX}, ${MAX_CROP_NATIVE_WIDTH_PX}]px range the docs column shows at ` +
      `1x-2x life size (§25.13 rule 12's logged note, not a gate) -- the derived frame needed this ` +
      `width for the elements this step touches.`,
    );
  }

  // A sane byte size rules out an empty or truncated file. This alone does
  // NOT rule out a blank frame (see analyzeVariation below) -- a
  // solid-color screenshot this size still compresses well past this
  // floor -- so it's a minimum-sanity check, not the blank-frame proof.
  // #470 Part 2: scaled to THIS image's own pixel count by default
  // (`defaultMinBytesForPixelCount`) rather than a fixed 1024 -- seen
  // against the repo's own screenshots, a tight, legitimate crop (e.g.
  // the 1176-native-px-wide dialog crop) is a fraction of a 2400x1600
  // full frame's pixel count and was at real risk of false-failing a
  // fixed floor sized for the full frame.
  const minBytes = thresholds.minBytes ?? defaultMinBytesForPixelCount(decoded.width, decoded.height);
  expect(onDisk.length).toBeGreaterThan(minBytes);

  // Prove the capture isn't a uniform single-colour frame: a real capture
  // must show many distinct sampled colors and real spread in at least
  // one color channel. A blank/solid frame decodes to exactly one
  // distinct color and zero channel range, as verified locally against
  // synthetically generated solid-black and solid-white 1280x800 PNGs.
  // #470 Part 2 confirmed this heuristic still holds at smaller crop
  // sizes: `analyzeVariation`'s `sampleStep = max(1, floor(totalPixels /
  // 20000))` only gets DENSER (closer to exhaustive sampling) as
  // `totalPixels` shrinks, so a smaller crop is sampled more thoroughly,
  // not less -- no change needed here.
  const variation = analyzeVariation(decoded);
  expect(variation.distinctSampledColors).toBeGreaterThan(minDistinctColors);
  expect(variation.maxChannelRange).toBeGreaterThan(minChannelRange);

  return { onDisk, variation };
}
