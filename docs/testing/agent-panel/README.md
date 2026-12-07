# AI tester panel

A repeatable way to test a product with a team of AI agents. A **coordinator** agent sends
**testers** at the product, each with one job: hunting bugs, acting as a real user, or
grading the product against its competitors. The coordinator checks the worst findings
itself and writes one report. Run it the same way each time and the scores can be compared
with the last run.

This folder is generic. Fill in [`product-profile.md`](product-profile.md) once for your
product, and every prompt here picks up the details from it.

## What a run produces

- A ranked bug list: severity, steps, and whether it reproduced twice.
- A scorecard per persona: each job scored 1 to 10, with the person's verdict and wishes.
- A grade against competing products, and against the separate tools users would otherwise
  combine, on fixed categories and weights.
- A recheck of the open issues from the last run (fixed, still broken, could not check).
- One report for people to read, plus every agent's own file.

## The roles

| Role                                                                      | Prompt                                                               | Signed in?    | Output file                 |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------- | ------------- | --------------------------- |
| Coordinator (automated, see [the testing page](../README.md#coordinator)) | [`coordinator.md`](coordinator.md)                                   | Yes           | `report.md`                 |
| Public bug hunter                                                         | [`agents/bug-hunter-public.md`](agents/bug-hunter-public.md)         | No            | `bugs-public.md`            |
| Signed-in bug hunter, one per area                                        | [`agents/bug-hunter-signed-in.md`](agents/bug-hunter-signed-in.md)   | Yes           | `bugs-<area>.md`            |
| Persona, one per core user type                                           | [`agents/persona.md`](agents/persona.md)                             | Usually       | `persona-<name>.md`         |
| New user onboarding                                                       | [`agents/onboarding.md`](agents/onboarding.md)                       | New account   | `onboarding.md`             |
| Competitor research                                                       | [`agents/research-competitors.md`](agents/research-competitors.md)   | No (web only) | `research-competitors.md`   |
| Alternatives research                                                     | [`agents/research-alternatives.md`](agents/research-alternatives.md) | No (web only) | `research-alternatives.md`  |
| Grader against competitors                                                | [`agents/grader-competitors.md`](agents/grader-competitors.md)       | Yes           | `grades-vs-competitors.md`  |
| Grader against the alternatives                                           | [`agents/grader-alternatives.md`](agents/grader-alternatives.md)     | Yes           | `grades-vs-alternatives.md` |

Every tester reads [`shared-brief.md`](shared-brief.md) first. Every score uses
[`rubric.md`](rubric.md). More persona ideas are in [`agents/personas.md`](agents/personas.md).

## Panel sizes

| Panel    | When                                    | Agents                                                                              |
| -------- | --------------------------------------- | ----------------------------------------------------------------------------------- |
| Quick    | Every pull request, on its preview copy | 2: one signed-in bug hunter on the changed area, one persona whose jobs touch it    |
| Standard | Before a release, or nightly            | About 9: public hunter, 2 signed-in hunters, 4 personas, onboarding, 1 grader       |
| Full     | After a big release, or monthly         | 12 or more: standard, both researchers, both graders, extra hunters and personas    |

Competitor research changes slowly. Reuse the last research files and refresh them monthly,
unless a competitor ships something big.

## Before a run

1. **Pick the target:** a preview copy of a pull request, a staging copy, or production. On
   production, follow the brief's production rules: test accounts only, no real payments.
2. **Give each signed-in agent its own account or workspace.** Agents sharing one workspace
   collide on saves and hide real results. If you must share, run those agents one after
   another.
3. **Put each test account on the plan you are testing.** A tester on the wrong plan sees
   locked screens and reports them as bugs.
4. **Sign the agents in safely.** An agent must never type a real password into production.
   Use single sign-on in a browser that is already signed in, have a person sign in first, or
   use seeded test accounts on a preview copy.
5. **Collect the release notes** (what changed since the last run) and the last run's open
   issues. Both go into the brief.
6. **Note anything switched off on purpose** (for example live payments), so no agent marks
   the product down for it.

## After a run

- The coordinator confirms every Blocker and Serious bug itself (on screen or in the code)
  before it goes in the report, and marks it "Checked".
- Compare scores with the baseline ([`rubric.md`](rubric.md#comparing-with-the-baseline)),
  then save a new baseline file for standard and full runs.
- File each confirmed bug as an issue.
- Clean up: close test tabs, undo setup changes made only for the run, and leave test data
  named with the run's prefix so it can be found and removed.

## Lessons learned

- **One workspace per agent.** Shared workspaces cause save collisions and uncertain
  findings.
- **Never test the demo.** Canned demo or example data is not the product. Keep anything
  seen there in a separate section, never scored.
- **Do not grade what is off on purpose.** Judge the flow up to that point and assume the
  rest works.
- **Verify before reporting.** Agents sometimes claim a feature "does not exist" when it
  lives somewhere unexpected, or repeat a mistake from the brief. Check before trusting.
- **Use a cheaper model for testers.** A mid-tier model does the legwork well; the lead
  session coordinates and checks. Estimate the usage cost before starting.
- **Browser tabs can get stuck** on "Leave site?" after a failed save. A person may need to
  click through.
