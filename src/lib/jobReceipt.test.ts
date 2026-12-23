/** #810 PR 2: the receipt's one-line helper (spec 36.8.1). Pure, no DOM. */
import { describe, it, expect } from 'vitest';
import { receiptLine, receiptStatusWord, firstSentence, RECEIPT_FAILED_LINE, RECEIPT_COULD_NOT_START_LINE } from './jobReceipt';

const HEADER = '**Agent** (job 1234) reported:\n\n';

describe('receipt_line_is_first_sentence_cut_to_120_plain', () => {
  it('drops the header and markdown, keeps the first sentence', () => {
    const body = '## Result\n\n**Found** [three notes](pane://note/n1) and `two` links. More detail follows.';
    expect(receiptLine('finished', false, HEADER + body)).toBe('Result Found three notes and two links.');
  });

  it('cuts a 300 character sentence to about 120', () => {
    const line = receiptLine('finished', false, HEADER + 'a'.repeat(300))!;
    expect(line.length).toBeLessThanOrEqual(121);
    expect(line.startsWith('a'.repeat(100))).toBe(true);
  });

  it('leaves tags as plain text for the caller to show as text', () => {
    expect(firstSentence('<img src=x onerror=alert(1)> done.')).toBe('<img src=x onerror=alert(1)> done.');
  });

  it('shows no line for a stopped run or a run that needs an OK, and fixed lines for failures', () => {
    expect(receiptLine('stopped', false, HEADER + 'Partial text.')).toBeNull();
    expect(receiptLine('finished', true, HEADER + 'Found it.')).toBeNull();
    expect(receiptLine('failed', false, HEADER + 'provider error')).toBe(RECEIPT_FAILED_LINE);
    expect(receiptLine('could_not_start', false, 'whatever')).toBe(RECEIPT_COULD_NOT_START_LINE);
    expect(RECEIPT_FAILED_LINE).toBe('This run failed. Open the session to see why.');
    expect(RECEIPT_COULD_NOT_START_LINE).toBe('Pane could not start this job, so it did not run.');
  });

  it('shows no line for a failed run that needs an OK, and keeps the fixed lines when it does not', () => {
    expect(receiptLine('failed', true, HEADER + 'provider error')).toBeNull();
    expect(receiptLine('stopped', true, HEADER + 'Partial.')).toBeNull();
    expect(receiptLine('failed', false, HEADER + 'provider error')).toBe(RECEIPT_FAILED_LINE);
    expect(receiptLine('finished', false, HEADER + 'Found it.')).toBe('Found it.');
  });

  it('keeps the could-not-start line even with needs_ok, because that status word never says Needs your OK', () => {
    // A could_not_start run never ran, so no consent request can name it; the
    // line follows the word: where the word is "Needs your OK", no line.
    expect(receiptStatusWord('could_not_start', true)).toBe('Could not start');
    expect(receiptLine('could_not_start', true, 'x')).toBe(RECEIPT_COULD_NOT_START_LINE);
  });

  /// #1219. Mutation: ignore `blocked`, or let it win over needs_ok, and this reddens.
  it('says Blocked for a blocked run, after Needs your OK and before how it ended', () => {
    for (const outcome of ['finished', 'failed', 'stopped'] as const) {
      expect(receiptStatusWord(outcome, false, true), outcome).toBe('Blocked');
      expect(receiptStatusWord(outcome, true, true), outcome).toBe('Needs your OK');
    }
    expect(receiptStatusWord('could_not_start', false, true)).toBe('Could not start');
    expect(receiptStatusWord('finished', false, false)).toBe('Finished');
  });
});
