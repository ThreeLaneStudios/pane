# Running the tester panel on GitHub

How to start a run of the [tester panel](README.md) against a debug build of Pane, and what
each size costs. This file is specific to the GitHub mechanism (#585); it does not edit, and
is not a substitute for, [`README.md`](README.md), [`coordinator.md`](coordinator.md),
[`shared-brief.md`](shared-brief.md), or [`product-profile.md`](product-profile.md) — read
those first for what the panel is and how a run is planned and reported.

## Where the panel runs

A private repository, `ThreeLaneStudios/pane-tester-panel`. Pane's own source stays public;
that repo's job is to keep run output (tester write-ups, screenshots, transcripts) private.
It checks out this repo (`ThreeLaneStudios/pane`) at a chosen ref, builds a debug copy once,
and runs each tester against its own freshly seeded instance of that build, driven through
[`pane-driver`](../../../e2e/pane-driver/README.md) — never a browser, never a shared
instance.

## Starting a run

1. Go to `ThreeLaneStudios/pane-tester-panel` → **Actions** → **Tester panel (#585 PR 3 of
   4)** → **Run workflow**.
2. Fill in the inputs:
   - **panel_size** — `quick`, `standard`, or `full` (see [Panel sizes](README.md#panel-sizes)
     in `README.md` for what each covers; the GitHub mechanism's own `full` is 11 testers, not
     README's "12 or more" — it does not yet drive the public bug hunter or either grader,
     which need a web surface this mechanism was not built to reach).
   - **pane_ref** — the branch, tag, or commit to build. Defaults to `main`.
   - **area** — which area the signed-in bug hunter covers. Only used by a `quick` run (a
     `standard`/`full` run already covers every area).
   - **persona** — Priya, Sam, or Lena. Used by `quick`/`standard` (one persona); `full` runs
     all three. **Marcus does not appear in any size** — a standing decision, not an
     oversight: he is deferred until a strong local model exists to run him against, because
     his whole question is whether a private, local setup works well.
   - **dry_run** — leave unchecked for a real run. Checked, the run builds, seeds, and scans
     for leaks exactly as a real run does, then skips every tester — useful for proving the
     pipeline itself without spending tokens.
3. You need `actions:write` on the private repo to press this button. If you only have
   `actions:read`, ask whoever holds write access to start the run; you can still read its
   results (next section) with read-only access.

Needing permission to trigger a run, separately from permission to read one, is deliberate —
see `product-profile.md`'s own secret-names note and this file's Costs section below for why
the two keys this workflow uses are kept on a repo most people can read but only some can
run.

## Reading the results

Each run's artifacts live on that run's own page in the private repo's **Actions** tab —
one artifact per tester (its write-up, any screenshots, its process log), plus the shared
build artifact and, for a dry run, the dry-run proof's own logs. As coordinator, fetch them
the same way you already fetch anything from `gh`:

```
gh run download <run-id> --repo ThreeLaneStudios/pane-tester-panel
```

Then follow [`coordinator.md`](coordinator.md#4-verify)'s own "Verify" and "Report" steps —
nothing about reading a GitHub-run tester's output differs from reading any other tester's.

## What each size costs

Figures below are Reed's estimates (#585 scope), not quotes — nothing here has been billed
yet; it is the GitHub Actions minute-rate and an LLM-token estimate, combined, and it moves
once a real run gives a measured number to replace either half with.

- **Actions minutes, a Standard run (~9 testers):** one shared build job (~15 minutes) plus
  9 parallel tester jobs (estimated ~20–60 minutes each, call it 30 minutes for this
  calculation) = 15 + 9 × 30 = 285 runner-minutes. At GitHub's published rate for a private
  repo's standard Linux runner (**$0.006/minute**), that is **roughly $1.71 per Standard
  run** — an estimate, not a bill.
- **Tokens, per tester:** roughly **$1–2 per tester**, dominated by how much context a
  tester's conversation accumulates over its turns, not by the number of actions alone. A
  Standard run's ~9 testers therefore add roughly **$9–18** in token cost on top of the
  Actions-minutes figure above — again, an estimate pending a real, measured run.
- **A Quick run (2 testers)** costs a small fraction of the above: one build (~15 minutes,
  the same shared cost regardless of panel size) plus 2 tester jobs instead of 9, and 2
  testers' worth of tokens instead of 9's.
- **A Full run (11 testers)** scales the same way Standard does, with 11 tester jobs instead
  of 9.

Neither figure above is a hard ceiling — the real spend guard is the Anthropic Console
workspace spend limit on the key behind `ANTHROPIC_API_KEY` (a monthly cap, not a per-run
one), plus this workflow's own per-tester limits: 45 minutes and 150 turns, enforced before
either cost figure above could run away inside a single tester job.

## Cadence

**Standard once per sprint, before a public release. Quick on demand — whenever a change
touches an area worth a closer look. Never on every build.** Journeys (§25.13) already gate
every build for free; the panel is for the judgment a scripted journey cannot make
(does this feel right, would a specific kind of person get stuck here), which is worth
paying for on a cadence, not on every commit.
