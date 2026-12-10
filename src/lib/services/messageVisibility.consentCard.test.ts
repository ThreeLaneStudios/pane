/**
 * messageVisibility.consentCard.test.ts (§41.9, build PR 4c-3, #553)
 *
 * Carried item (c) of Kitteh's audit of #784: a consent card row must
 * reach the chat. Both chat loaders (`navigateTo` in navigation.ts and
 * `ChatSidebar.loadMessages`) filter loaded rows with
 * `isVisibleLoadedMessage`, which hides a synthetic row with no `job_id`.
 *
 * The row below is the shared fixture `consentCardRow.fixture.json`. The
 * Rust test `consent_card_row_tests_553_4c3::
 * a_raised_card_row_reaches_the_chat_loader_in_the_fixture_shape`
 * (src-tauri/src/ai/chat.rs) writes a real card through
 * `write_consent_request_and_card`, reads it back through
 * `load_chat_messages`, and fails unless it matches this fixture. So this
 * test is about the real row, not a hand-made one.
 */
import { describe, it, expect } from 'vitest';
import { isVisibleLoadedMessage, isHiddenSyntheticRow, isSystemNoiseMessage } from '$lib/services/messageVisibility';
import cardRow from './consentCardRow.fixture.json';

describe('a consent card row reaches the chat', () => {
  it('the fixture is a card row: synthetic, with a job id and a request id', () => {
    expect(cardRow.synthetic).toBe(true);
    expect(typeof cardRow.job_id).toBe('string');
    expect(typeof cardRow.consent_request_id).toBe('string');
  });

  it('both chat loaders keep it', () => {
    expect(isHiddenSyntheticRow(cardRow)).toBe(false);
    expect(isSystemNoiseMessage(cardRow)).toBe(false);
    expect(isVisibleLoadedMessage(cardRow)).toBe(true);
    expect([cardRow].filter(isVisibleLoadedMessage)).toEqual([cardRow]);
  });

  it('the same row without its job id would be hidden, which is why the writer sets it', () => {
    expect(isVisibleLoadedMessage({ ...cardRow, job_id: null })).toBe(false);
  });
});
