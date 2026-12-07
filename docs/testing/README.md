# How Pane tests and documents itself

Pane checks and documents itself with two separate systems. This page says what each one is, when it runs, what comes out, and what still needs the maintainer.

## The picture

Each system has four steps.

Journeys:

1. Run a recipe for one real task in the app.
2. Take a screenshot at each step.
3. Report pass or fail.
4. Turn the screenshots into a docs page.

Testers:

1. Start from a fresh copy of the app.
2. Explore it freely.
3. Write one report each.
4. The coordinator files the real bugs.

- **Journeys** are fixed scripts. Each one clicks through a single flow in the real app, the same way every time. A journey is both a test (pass or fail) and the source of a docs page. There is no AI in it.
- **The tester panel** is a group of AI testers that explore the app freely, the way new users would, and write up what goes wrong. **The coordinator** then reads their reports and files the real bugs on GitHub.

The two do not depend on each other. Journeys catch a known flow breaking. Testers find problems nobody wrote a script for.

## Journeys

**What they are.** A journey is a recorded recipe for one real task in Pane. Take "Schedule a job": open Pane, click Jobs, click New job, fill in the form, click Create. A robot follows that recipe in the real app, the same way every time, and takes a screenshot at each step. There are ten journeys today.

**Why they run.** One run does two jobs.

1. **It checks the task still works.** If the robot cannot finish the recipe, the journey fails. That tells the maintainer a change broke the task before a user finds out.
2. **It makes the docs page.** The screenshots and captions from that same run become the task's page on paneapp.ai/docs, so the docs always show the app as it is today.

**When they run.**

- On every pull request except docs-only, bump-only, and Dependabot ones.
- At every version bump, before the maintainer's live test. The result arrives in Discord and on the bump PR, and is report only: a failed journey never blocks the bump.
- At a public release, and whenever the maintainer starts the publish workflow by hand.

**What comes out.**

- A pass or fail for each journey. A failing journey turns the PR's check red.
- A set of screenshots and captions, which the next section turns into a docs page.

**What a fail means.** The recipe no longer matches the app. There are two possible reasons, and both need a look before merging.

- **The app changed on purpose.** A button was renamed or moved, or a step was added. The recipe is out of date, so the journey gets updated, and the docs page updates with it.
- **The app broke by accident.** The recipe is right and the app is wrong, so the app gets fixed. A journey is never changed just to make it pass.

**On every pull request.** The journeys run on every pull request except docs-only, bump-only, and Dependabot ones, and report through one check, `journeys-result`. Those excepted pull requests skip them and the check passes in seconds. Each journey gets two tries, but a failed first try turns the check red, and its screenshot and log are kept. The retry only tells "broke" from "flaked". When a journey breaks or flakes, one plain-English comment on the pull request says which journey and which step. The check does not block a merge yet: it becomes required after 20 clean runs in a row (#637).

## Auto-docs

**What it is.** Each journey's screenshots and captions are turned into a page on paneapp.ai/docs. The page always matches the app, because it is made from a run of the app.

**When it happens.**

- Automatically at a public release (a `vX.Y.Z` tag).
- Whenever the maintainer starts the `Journeys — Docs Publish (pane → paneapp-ai)` workflow by hand.

**What comes out.** A pull request on the site repo (paneapp-ai) with the new or changed pages. Pages whose screenshots did not change are left alone.

**The maintainer's part.** Read the pull request and merge it. The site deploys from that merge. Nothing publishes without the maintainer's merge.

**Not covered.** Older docs pages are still written by hand. Each converts to a journey when its feature next changes.

## Tester panel

**What it is.** A set of AI testers, each given its own fresh copy of Pane on a throwaway machine. Each one uses the app through a small set of commands (read the screen, click, type, press a key, take a screenshot) and writes a report.

**The kinds of tester.**

- **Onboarding tester:** starts from a copy with nothing set up and goes through first-run setup.
- **Bug hunters:** one per area (home and chat, projects and notes, sheets, agents and providers, jobs and notifications, memory and settings, agent permissions). Each tries to break its area.
- **Personas:** each plays a specific kind of user doing real jobs, then grades how well Pane served them.

**The three sizes.**

| Size | Testers | Used for |
| --- | --- | --- |
| Quick | 2 (one bug hunter, one persona) | A fast check, or a short proof after changing the panel itself |
| Standard | 9 (onboarding, seven bug hunters, one persona) | The weekly run |
| Full | 11 (Standard plus two more personas) | The monthly run |

**What comes out.** One report per tester, shown on the run's Summary page. Each finding has steps, what happened, what should have happened, a severity (Blocker, Serious, Annoying, or Cosmetic), and a line saying whether the tester reproduced it twice.

**How a tester can end.**

- **Green with a report.** The normal case. The report is marked PARTIAL when the tester ran out of turns or could not cover everything, and it still counts.
- **Red.** The tester was blocked, left no usable report, barely used the app, or a key leak scan failed.

One tester failing does not affect the others.

## Coordinator

**What it is.** The last job of every tester run. It turns the testers' reports into GitHub issues, with no one copying anything by hand.

**What it does, in order.**

1. **Reads** every tester's report and lists each distinct bug. If two testers describe the same bug, it becomes one entry.
2. **Matches** each bug against the open issues on the pane repo.
3. **Re-checks** bugs that one tester saw once. It starts its own copy of Pane and tries each one again. Onboarding bugs get a second pass on a brand-new copy with nothing set up.
4. **Plans** what to file, by fixed rules (below).
5. **Scans** everything it is about to post for key leaks.
6. **Files** the issues and comments, and prints a report on the run's Summary page.

**The filing rules.** These are enforced by a plain script, not left to the AI.

- A bug counts as confirmed if two testers saw it, one tester reproduced it twice, or the coordinator reproduced it on re-check.
- A confirmed bug with no matching issue becomes a **new issue**, labelled `bug`, `P0` (Blocker) or `P1` (Serious or Annoying), and one `area:` label.
- A bug that matches an open issue becomes a **comment** on that issue.
- **Cosmetic** bugs stay in the report and are not filed.
- Bugs that could not be confirmed stay in the report, listed as "not reproduced" or "could not be re-checked".
- Problems with the test tooling itself are never filed as app bugs. They all go in one comment on the driver issue (#632).
- At most **10 new issues** per run, worst first, with the areas taking turns. The rest are listed as "over the cap".
- At most **12 re-checks** per run.

**When it files for real.** After a Standard or Full run. After a Quick run it only reports what it would have filed.

**What it can never do.** Close, edit, or relabel an issue, or create a label. It can only create issues and add comments.

## How a change gets built

The tester repo is private. Its `CLAUDE.md` is the source of truth, and pane's own `CLAUDE.md` has the public summary. This is the short version.

1. **Kitteh scopes.** Kitteh checks the cause and the plan against the code, and posts the scope on the issue.
2. **The maintainer says go.** The coordinator (the chat session) gives the maintainer a short summary and a recommendation first.
3. **Len builds** exactly the scope, as one pull request.
4. **Kitteh audits** the pull request and posts the result on it. If changes are needed, Len fixes and Kitteh re-checks, without going back to the maintainer. When a passing audit says a human test is needed, it also adds the advisory label `test-copy-suggested`. Otherwise it removes that label.
5. **The maintainer adds the `kitteh-reviewed` label and merges**, once Kitteh approves and every check is green.

The coordinator does no dev work. Len and Kitteh run on Sonnet 5.5, with Opus 5.5 only for big or sensitive work.

## What is automatic, and what is the maintainer's

| Step | Who |
| --- | --- |
| Journeys run on every pull request that changes the app, at each bump, and at release | Automatic |
| Docs pull request opened on the site repo | Automatic at release, or the maintainer starts the workflow |
| Merging the docs pull request | The maintainer |
| Weekly Standard run and monthly Full run | Automatic |
| A Quick run | The maintainer starts it |
| Reading reports, re-checking, matching, and filing issues | Automatic (the coordinator) |
| Closing duplicate issues | The maintainer |
| Deciding which filed bugs get fixed, and when | The maintainer |
| Fixing a bug | Len, after Kitteh scopes it and the maintainer says go. Nothing picks a bug up by itself yet |
| Auditing a fix | Kitteh, by itself on pull requests by the maintainer or the maintainer's agent account. Started by hand for anyone else's |
| Merging a fix | The maintainer |
| Testing on a Mac | The maintainer |
| Renewing the issues token when it expires | The maintainer |

## Schedule and cost

**Schedule.** Every Monday at 09:17 UTC (4:17 AM Eastern in winter, 5:17 AM in summer), on Pane's main branch.

- The first Monday of each month is a **Full** run.
- Every other Monday is a **Standard** run.
- Each one ends with the coordinator, which files for real.
- Quick runs happen only when the maintainer starts one.

**Cost so far.** These are measured from real runs, on Sonnet.

| Run | Measured cost |
| --- | --- |
| Quick, with a 40-turn limit | about $1.50 |
| Standard (nine testers) | about $24 to $25 |
| Coordinator, with re-checks | about $3.50 |
| Full (eleven testers) | Not run yet |

A month of three Standard runs and one Full run, each with the coordinator, comes to more than $100. The two test keys share one monthly spend cap, and it must stay above the month's total or runs fail mid-month. These totals are estimates, because a Full run has not happened yet.

**Two dials on the run forms.**

- **Turn limit** (tester panel): how long each tester may work. The default is 150. Lower it for a short proof run.
- **Re-check limit** (coordinator): how many once-seen bugs to try again, from 0 to 30. The default is 12. It changes how many are tried, never which.

## Safety rules

**Keys.**

- Testers use test-only keys with a monthly spend cap. The maintainer's real Pane data is never involved.
- Keys are entered only as GitHub secrets, by the maintainer. They are never pasted into chat, to an agent, or into a log.
- No tester or coordinator AI step is ever given a GitHub token.
- A tester never types, reads, or screenshots a real key.

**Leak scans.**

- Every file a run is about to save or post is scanned for the test key first, both a marker and the real value.
- Nothing is uploaded, shown on the Summary page, or posted to GitHub unless both scans pass.
- The masked form of a key that Pane shows on screen is removed from every report before the coordinator reads it, and again before anything is posted.

**What the AI steps are allowed to do.**

- A tester can read files, write its report, and run the one app-driving command. Nothing else.
- The coordinator's reading step can only read the reports and write one file. It has no shell.
- The re-check step can only drive Pane. The onboarding pass has one more command, which wipes and restarts its throwaway copy, and that command refuses to delete anything but one named test folder.

**Filing.**

- The only step that holds the issues token is a plain script with no AI in it. It can create an issue or add a comment, and refuses any other command.
- Issues on the pane repo are public, so every title and body goes through the leak scans and the masked-key removal first.

**Standing rules.**

- Every check must be shown able to fail. Each one runs a self-test on every run before it is trusted.
- A journey is never bent to hide an app bug.
- Nothing merges by itself. The maintainer merges every pull request.

## When something is red

| What is red | What it usually means | What to do |
| --- | --- | --- |
| A journey on a PR | The PR changed a documented flow, or broke it | Look at that journey's screenshots in the run. Fix the app, or update the journey if the change was intended |
| One tester | It was blocked, left no usable report, or barely used the app | Open that tester's job and read the red step. The other testers' reports are still good |
| A leak scan | Something that looks like the test key is in a file | Stop. Nothing was uploaded or posted. Read which file and line the scan names, and treat the key as exposed until checked |
| Coordinator, at "File" | A label is missing on the pane repo, or the issues token expired or lacks permission | Re-create the label, or renew the token and save it over the secret. Then start the coordinator again with the same run number |
| Coordinator, at "Re-check status" | The re-check did not finish. Confirmed bugs were still filed | Read the first red "Re-check" step. A build that has expired (they are kept one day) is the usual cause on a hand-started run |
| Coordinator, at "Plan" | The AI's list of findings broke a rule, so nothing was filed | Start the coordinator again. If it repeats, the reading step's instructions need a fix |
| The whole run will not start | A mistake in the workflow file | Revert the last change to that workflow |

**Running the coordinator by hand.** Start `Tester panel coordinator`, give it the tester run's number (the number in that run's web address), and leave "dry run" ticked to see what it would file without posting anything.

## Known limits

- **Linux debug build only.** The testers and journeys drive a debug build on Linux. The macOS release build that users install is never tested by a bot. Mac testing is a human test.
- **What the testers cannot do.** Hover, drag, use a file picker, or work in a second window. Bugs behind those are reported as "could not check".
- **Onboarding bugs that need a working provider key** cannot be re-checked, because no AI step is ever allowed to type a real key.
- **Duplicate issues happen.** The coordinator's matching against open issues is done by AI and varies a little from run to run, so the same bug is occasionally filed twice.
- **Nothing picks up a filed bug.** Issues are filed and labelled, and then wait for a person.
- **Nothing re-tests a bug after its fix.**
- **The journey check is not required yet** (#637).
- **A tester run's build is kept for one day.** After that, a hand-started coordinator can still file, and cannot re-check.
- **Changes to the tester repo are audited by hand.** Pull requests there run a `Script tests` check, but Kitteh's audit of them is still run in a session, and the result is posted on the pull request.

## Where everything lives

**Repos.**

| Repo | Holds |
| --- | --- |
| `ThreeLaneStudios/pane` (public) | The app, the journeys, the app-driving tool, the tester instructions, and the bug issues |
| `ThreeLaneStudios/pane-tester-panel` (private) | The tester panel and coordinator workflows, their scripts, the test keys, and pipeline issues |
| `ThreeLaneStudios/paneapp-ai` (private) | The website, including the docs pages the journeys produce |

**Workflows in the Actions tab.**

| Workflow | Repo | Does |
| --- | --- | --- |
| `E2E — Linux Smoke (plumbing proof)` | pane | Runs the smoke tests and every journey on a pull request |
| `Journeys — Docs Publish (pane → paneapp-ai)` | pane | Rebuilds the docs pages and opens the site pull request |
| `Tester panel` | pane-tester-panel | Runs the testers, then the coordinator |
| `Tester panel coordinator` | pane-tester-panel | The coordinator alone, started by hand with a run number |
| `Kitteh` | pane-tester-panel | Audits a pane pull request by number, and can post the result on it |
| `Kitteh canary` | pane-tester-panel | Weekly check, Mondays at 12:17 UTC, that the models Kitteh uses still work |
| `PR tests` | pane-tester-panel | Runs the `Script tests` check on pull requests to the tester repo |
| `CI - Kitteh Gate` | pane | The required audit gate. Green only when Kitteh approved the latest commit and the maintainer added the `kitteh-reviewed` label after that |
| `CI - Kitteh Dispatch` | pane | Starts Kitteh when a pull request by the maintainer or the maintainer's agent account opens or gets a new push |

**In the pane repo.**

- `e2e/journeys/`: the journey scripts.
- `e2e/pane-driver/`: the tool the testers use to drive the app.
- `docs/testing/agent-panel/`: the testers' shared brief, Pane's product profile, the grading rubric, each tester's role, and the run guide.
- `docs/spec/testing.md`, section 25.13: the journey rules.
- `CLAUDE.md`: the rules for any Claude session working on the repo, and how the audit gate works.
- `scripts/kitteh-gate/` and `scripts/kitteh-dispatch/`: the logic for the audit gate and for starting Kitteh, with their tests.

**In the tester repo.**

- `scripts/coordinator-plan.py`: the filing rules.
- `scripts/coordinator-file.py`: the only step that posts to GitHub.
- `coordinator/`: the instructions for the coordinator's AI steps.
- `CLAUDE.md`: how Pane work gets done. Every Claude session that loads the repo reads it.
- `.claude/agents/`: the Len and Kitteh agent files.
- `scripts/kitteh-plan.py` and `scripts/kitteh-post.py`: Kitteh's model choice, and the only step that posts the audit.

**Secrets, all on the tester repo.**

| Secret | Used for |
| --- | --- |
| `ANTHROPIC_API_KEY` | The AI testers and the coordinator's AI steps |
| `PANE_TEST_ANTHROPIC_KEY` | Pane's own AI inside each test copy |
| `PANE_ISSUES_PAT` | Filing issues and comments on the pane repo. Issues only, pane only |
| `KITTEH_APP_ID` and `KITTEH_APP_PRIVATE_KEY` | Kitteh posting the audit and status on a pane pull request, as the Kitteh app |

Two more secrets live on the pane repo, in an Environment named `kitteh-dispatch` that only `main` can read: `KITTEH_DISPATCH_APP_ID` and `KITTEH_DISPATCH_PRIVATE_KEY`. They let pane start Kitteh and nothing else.

**Actions policy on pane.** GitHub blocks workflows of the kind the gate uses in public repos unless a policy allows them. Pane's policy allows three files: `kitteh-gate.yml`, `label-gate.yml`, and `kitteh-dispatch.yml`. A new workflow of that kind fails at startup, with no log, until the maintainer adds it to the policy.

**Labels on the pane repo.** `bug`, `P0`, `P1`, `P2`, `test-copy-suggested`, and one `area:` label per area: `onboarding`, `home-chat`, `projects-notes`, `sheets`, `agents-providers`, `jobs-notifications`, `memory-settings`, `agent-permissions`, and `driver`. The coordinator needs `bug`, `P0`, `P1`, and the `area:` labels, and stops if one is missing, so these should not be renamed or deleted. `P2` exists but is not used. `test-copy-suggested` is an advisory label added by Kitteh's audit. It gates nothing.

This line is a throwaway proof for a Kitteh audit run and is never merged.
