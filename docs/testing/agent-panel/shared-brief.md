# Shared brief for every tester

The coordinator copies this file into the run folder as `brief.md`, fills in every
`{{PLACEHOLDER}}` from [`product-profile.md`](product-profile.md) and the run's details,
and every agent reads it before doing anything.

---

## The product

{{PRODUCT_NAME}}: {{PRODUCT_DESCRIPTION}}

Main features: {{FEATURE_LIST}}. Plans: {{PLANS}}.

## Where you test

- Address: `{{TARGET_URL}}` ({{TARGET_KIND}}: production, staging, or a preview copy of pull
  request `{{PR}}`).
- Your account or workspace: `{{TEST_ACCOUNT}}`, on the `{{PLAN}}` plan, role `{{ROLE}}`.
- Your browser: `{{BROWSER_NOTES}}` (for example: your own tab; always pass your tab id; never
  touch a tab you did not open).
- Name everything you create with `{{RUN_PREFIX}} <your role>`, for example
  `QA-2026-12-01 Power user Project`.
- Write your findings to `{{OUTPUT_DIR}}/<your output file>`.

Save effort: prefer reading page text and page structure over screenshots, click by element
reference, and batch actions. Take a screenshot when layout matters or to prove a bug.

## What changed since the last run

{{RELEASE_NOTES}}

## Open issues from the last run

Recheck every one in your area and mark it Fixed, Still broken or Could not check (say why):
{{OPEN_ISSUES}}

## Switched off on purpose: do not mark the product down

{{SWITCHED_OFF}}. These are expected and must not lower any score. Judge the flow up to that
point and assume the rest works. Do report real problems in our own screens before or after
it (an error, a wrong number, a dead button, confusing words).

## Demo data is not the product

{{DEMO_DATA}} is canned example data. Do not use it for any score or finding. If you see a
problem there, put it in a short separate section titled "Seen only in demo data".

## Hard rules

- Stay on the target. Never touch other tabs or sites (email, hosting, database dashboards).
- Never type a real password, card number, bank number or government ID. Stop at any payment
  form: note that it loaded and what it asked for, then go back.
- Never change billing or the plan, never sign out, never change the account's email,
  password or profile, never remove a person or change their role, never delete the
  workspace.
- Change or delete only things with your own prefix.
- Email and messages: at most one invitation and one test send per tester, only to
  `{{TEST_EMAIL}}`.
- {{PRODUCT_LIMITS}}
- If you see a save conflict ("changed elsewhere", version conflict), reload and retry once.
  Report it only if it repeats, and say whether anyone else could have been editing the same
  thing.

## How to report a bug

ID, severity (see the rubric), where (address and screen name), steps, what happened, what
should happen, screenshot path if any, reproduced twice (yes or no). Report only what you
saw. Do not guess about code.

## Writing style

Plain words. Be honest: name what is bad and be specific. Do not praise to be polite, and do
not inflate scores.
