# Rubric

Use these scales on every run, unchanged, so runs can be compared. If a scale has to
change, write down why and start a new baseline.

## Bug severity

| Level    | Meaning                                                                                 | Report label |
| -------- | --------------------------------------------------------------------------------------- | ------------ |
| Blocker  | The user cannot do the job at all, or loses work, data or money.                        | Fix first    |
| Serious  | Wrong result, data at risk, a trust, privacy or consent problem, or a likely support call. | Fix first |
| Annoying | Works, but confusing, slow, or needs a workaround.                                      | Should fix   |
| Cosmetic | Looks or reads wrong, nothing breaks.                                                   | Polish       |
| Decision | Works as designed, but the design hurts users. Needs a product decision, not a fix.     | Decision     |

Rules:

- **Reproduce twice** before reporting. Say "reproduced twice: no" if it happened once.
- **Possible collision:** if another agent could have been editing the same thing, say so.
  The coordinator retests with one person working alone.
- **Checked:** the coordinator marks a bug "Checked" only after confirming it on screen or
  in the code.
- Things switched off on purpose are never bugs.

## Persona jobs: 1 to 10

| Score | Meaning                                                                                 |
| ----- | --------------------------------------------------------------------------------------- |
| 10    | Could not be better. Faster and clearer than the tool the person uses today.            |
| 8-9   | Did what they expected, quickly, with at most one small hesitation.                     |
| 6-7   | Got it done, but with confusion, a workaround or a missing piece they would notice often. |
| 4-5   | Got part of it done, or got it done only with real effort or help.                      |
| 1-3   | Could not do the job, or lost work.                                                     |

For each job the persona also records: did it do what they expected, time and clicks, where
they hesitated (exact words on screen), and what was better or worse than their current
tools. A persona average is the plain average of its job scores.

## Grade against competitors

Score each category in the product profile 1 to 10 for us (hands-on) and for each competitor
(from research; mark it as research). Competitor scores are plus or minus 1. Keep the same
competitor set between runs; add new ones only alongside it.

**Weighted grade** = sum of (score × weight) / 100, using the product profile's weights.

Choosing weights: give the most weight to the jobs your users do most and the reasons they
buy (often ease of setup, day-to-day ease, and the two or three core features), and a little
to everything else. Write the weights down once and keep them.

**Letter grade:** A 8.0 and up · A- 7.5 to 7.9 · B+ 7.0 to 7.4 · B 6.5 to 6.9 · B- 6.0 to
6.4 · C+ 5.5 to 5.9 · C 5.0 to 5.4 · D below 5.0.

## Grade against the alternative stack

The alternatives grader does each job in the product profile's "Alternative-stack jobs"
table end to end and scores each 1 to 10 against the tool it would replace (from research).
"Whole" is the plain average. The grader also states the stack's monthly cost (with the
arithmetic), time saved per week, switching pain, and a decision: buy today, in 6 months, or
not.

## Comparing with the baseline

- Compare like with like: the same persona jobs, the same categories and weights.
- A persona job that drops by 2 or more, or a category that drops by 1 or more, is a
  regression. Name it in the report with the reason.
- A score that rises because the setup changed (a different plan or account) is not
  progress. Say so.
- Bug counts compare by severity. A bug from the last run that is still open is "still
  broken", not new.
- Save each standard or full run as `baseline/<date>.json` in the shape of
  [`baseline/example.json`](baseline/example.json).
