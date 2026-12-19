/**
 * deskMotion.test.ts: #925 Piece B (part of #799), spec `docs/spec/home-views.md` §42.3.
 *
 * The Desk's opening and closing is one phase machine. The page runs it; this is its whole table.
 */
import { describe, it, expect } from 'vitest';
import { nextDeskPhase, initialDeskPhase, type DeskPhase, type DeskEvent } from './deskMotion';

const PHASES: DeskPhase[] = ['closed', 'opening', 'open', 'leaving'];
const EVENTS: DeskEvent[] = ['show', 'home', 'settled'];

// Every pair that changes the phase. Every other pair returns the phase it was given.
const CHANGES: Array<[DeskPhase, DeskEvent, DeskPhase]> = [
  ['closed', 'show', 'opening'],
  ['opening', 'settled', 'open'],
  ['opening', 'home', 'leaving'],
  ['open', 'home', 'leaving'],
  ['leaving', 'show', 'opening'],
  ['leaving', 'settled', 'closed'],
];

describe('#925 B nextDeskPhase: the whole table', () => {
  for (const phase of PHASES) {
    for (const event of EVENTS) {
      const change = CHANGES.find(([p, e]) => p === phase && e === event);
      const want = change ? change[2] : phase;
      it(`${phase} + ${event} = ${want}`, () => {
        expect(nextDeskPhase(phase, event)).toBe(want);
      });
    }
  }

  it('lists twelve pairs and six changes: nothing is missing from the table above', () => {
    expect(PHASES.length * EVENTS.length).toBe(12);
    expect(CHANGES).toHaveLength(6);
  });

  it('a reversal in either direction restarts the motion and ends settled: project, Home, project', () => {
    let p: DeskPhase = 'open';
    p = nextDeskPhase(p, 'home');
    expect(p).toBe('leaving');
    p = nextDeskPhase(p, 'show');
    expect(p).toBe('opening');
    p = nextDeskPhase(p, 'settled');
    expect(p).toBe('open');
  });

  it('a reversal while opening: Home, then a project again before it settled', () => {
    let p: DeskPhase = 'closed';
    p = nextDeskPhase(p, 'show');
    p = nextDeskPhase(p, 'home');
    expect(p).toBe('leaving');
    p = nextDeskPhase(p, 'show');
    expect(p).toBe('opening');
    p = nextDeskPhase(p, 'home');
    p = nextDeskPhase(p, 'settled');
    expect(p).toBe('closed');
  });

  it('a long run of reversals ends in the phase of the last event, never stuck', () => {
    let p: DeskPhase = 'closed';
    for (let i = 0; i < 25; i++) p = nextDeskPhase(p, i % 2 === 0 ? 'show' : 'home');
    expect(p).toBe('opening');
    expect(nextDeskPhase(p, 'settled')).toBe('open');
    p = 'open';
    for (let i = 0; i < 25; i++) p = nextDeskPhase(p, i % 2 === 0 ? 'home' : 'show');
    expect(p).toBe('leaving');
    expect(nextDeskPhase(p, 'settled')).toBe('closed');
  });

  it('is pure: the same input gives the same output', () => {
    for (const phase of PHASES) for (const event of EVENTS) {
      expect(nextDeskPhase(phase, event)).toBe(nextDeskPhase(phase, event));
    }
  });
});

describe('#925 B initialDeskPhase: the first page never animates open', () => {
  it('starting on Home the Desk is closed', () => {
    expect(initialDeskPhase(true)).toBe('closed');
  });
  it('starting on a project the Desk is open (nothing opens)', () => {
    expect(initialDeskPhase(false)).toBe('open');
  });
});
