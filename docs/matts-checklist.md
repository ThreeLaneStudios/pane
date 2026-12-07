# Matt's Checklist

*Short reference for directing Pane development. The process itself is in [`CLAUDE.md`](../CLAUDE.md); this page does not restate it.*

---

## When you want something built

1. Describe it to the coordinator chat session. Kitteh scopes it and posts the scope on the issue.
2. Say "go". Nothing builds without it.
3. Len builds exactly the scope, as one pull request. Kitteh audits it.

## When reviewing a PR

1. CI must be green. `kitteh-gate` is the required check.
2. Read the PR description. Does it match what you asked for?
3. Read Kitteh's audit comment on the PR. If Kitteh has not approved the latest commit, do not label.
4. Add the `kitteh-reviewed` label yourself, after Kitteh's approval of the latest commit. Only you can; a label added earlier or by anyone else does not count, and a new push needs a new approval.
5. Merge when every check is green.

## When a build arrives

1. Install it and test the specific changes. Use a safe database or a backup if the schema changed.
2. Spot-check your own workflow.
3. Report "works" or "broken, and what is wrong". Nothing closes without your confirmation.

## When something breaks

Severity levels, so you can say which one:

1. **Cosmetic**: UI looks wrong but works. Normal bug report, next build.
2. **Functional**: a feature doesn't work. Normal bug report, next build. Don't ship new work before it is fixed.
3. **Blocking**: can't use the app at all. Stop other work, fix immediately.
4. **Data**: real data is at risk or corrupted. Roll back now, following [the rollback procedure](rollback-procedure.md), and investigate after.

## Weekly check-in

1. Review what shipped.
2. Run the spec audit and report drift.
3. Sweep for decisions worth an ADR.
4. Check that the [dev hygiene playbook](dev-hygiene-playbook.md) still matches reality.
5. Reprioritize and flag blockers.

## Quarterly security audit

1. **Token audit**: review all GitHub tokens, API keys, and service credentials. Revoke anything unused. Confirm each is scoped to the right account with minimum permissions.
2. **Identity audit**: confirm each agent authenticates only as its own account, and none as Matt.
3. **Gate audit**: try applying `kitteh-reviewed` from a non-maintainer account and confirm it is removed.
