# Coordinator: running a test panel

The coordinator is the lead agent session (a top model). It plans the run, starts the
testers on a cheaper model, keeps them inside the rules, checks the worst findings itself
and writes the report. It does not do the testing legwork.

## 1. Prepare (about 15 minutes)

1. Read [`README.md`](README.md), [`product-profile.md`](product-profile.md),
   [`shared-brief.md`](shared-brief.md), [`rubric.md`](rubric.md) and the latest file in
   [`baseline/`](baseline/).
2. Make a run folder, for example `reviews/<date>-<target>-test/`. Agents write there.
3. Fill in the shared brief's placeholders and save it into the run folder as `brief.md`:
   target address, account per agent, plan, run prefix (`QA-<date>`), test email, what
   changed since the last run, last run's open issues, and what is switched off.
4. Give each signed-in agent its own account or workspace on the right plan.
5. Estimate the usage cost of the panel and tell the person running the test before starting.

## 2. Start the agents

- Start agents that need no sign-in first (research, public bug hunter), then the signed-in
  agents.
- Give each agent its prompt from [`agents/`](agents/) with the placeholders filled in, the
  path to `brief.md`, and its own output file name. Use a cheaper model for every tester and
  grader.
- Graders start after research is finished, because they read the research files.
- Split signed-in bug hunting by the areas in the product profile, so two hunters never edit
  the same thing.
- Start onboarding last, or in a separate browser profile: a new account can change the
  "current account" for every tab in that profile.

## 3. While they run

- Read each agent's short final reply as it arrives, then its file. Do not trust a claim
  that something "does not exist" until you have checked the screen or the code.
- If an agent is blocked by setup (wrong plan, wrong account, collisions), fix the setup and
  send it back in. Do not let it fall back to demo data.
- If agents report save conflicts, check whether two agents share a workspace. Retest the
  bug with one person working alone before calling it a bug.

## 4. Verify

For every Blocker and Serious bug, confirm it yourself before it goes in the report: on
screen, or in the code (the file and line that cause it), or mark it "reported by one
tester, not yet confirmed". Mark confirmed bugs "Checked". Merge duplicates. Correct any
finding that came from a mistake in the brief.

## 5. Report

Write one page for people to read, in plain words:

1. **Summary:** what was tested, the grade, how many old issues are fixed, how many bugs to
   fix first, and the one thing to fix before anything else.
2. **Fix first:** ranked, each with what happens, cause if known, who hit it, and the fix.
3. **Other bugs:** one table, "Should fix" and "Polish".
4. **Last run's issues:** fixed, still broken, not reached.
5. **What each persona thought:** job scores, average, verdict, what they loved, what they
   want.
6. **New user onboarding.**
7. **Recommendations,** ranked.
8. **Grade against competitors:** weighted grade, category table, wins and losses.
9. **Against the alternative stack.**
10. **Demo data issues** (separate, never scored).
11. **How it was tested,** and what was changed for the run (accounts, plans, test data).

Then compare with the baseline and add a short "Since last time" section, save the new
scores as `baseline/<date>.json` in the shape of
[`baseline/example.json`](baseline/example.json), and file confirmed bugs as issues.

## 6. Clean up

- Close the agents' browser tabs.
- Undo setup changes made only for the run, unless the test accounts are kept for next time.
- Leave test data named with the run prefix so it is easy to find later.
