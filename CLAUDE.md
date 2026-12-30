# Working on Pane with Claude

## Rules for every change

- **Tests are red first.** Commit the failing test before the fix. A check that cannot be shown to fail is not a check.
- **No journey workarounds for app bugs.** Fix the app. No added waits, sleeps, or retries in `e2e/journeys/`.
- **Never print or log a secret,** including masked forms.
- **CHANGELOG.** An entry under `[Unreleased]` is required only when `src/` or `src-tauri/src/` changed (`.github/workflows/spec-first.yml`). Write it for users. An entry with no user-visible effect starts with `internal:`. A new headline feature ends its entry with `<!-- highlight: Name -->`, and a fix for a way keys, private data, or permissions could be exposed or misused ends with `<!-- security -->`. Neither goes on an `internal:` entry. The rules are Kitteh's, in `.github/prompts/kitteh.md` in `pane-tester-panel`.
- **Spec.** Core behavioral files need a change under `docs/spec/`, or a `spec-covered-by: #N` line in the PR body that names a merged PR that touched `docs/spec/`. Other changes under `src/`, `src-tauri/src/`, or `src-gateway/src/` need any change under `docs/`, a `spec-skip:` line, or `spec-covered-by:`. The rule and the core file list live in `scripts/check-spec-first.sh`.
- **Run before pushing:**
  - `pnpm vitest run`
  - `pnpm run check`
  - `cargo test --manifest-path src-tauri/Cargo.toml` (the full suite; if it cannot pass on your machine, run the tests for the modules you changed by filter, and CI's `rust-tests` is the proof for the full suite)
  - `bash scripts/ci-guards/run-guards.sh all` (uses the same modes as CI: a violation in a fail-mode guard exits non-zero; G4 and G5 are report-only and print but do not fail)

  A run must exit 0, not only show passing tests.
  A test that scans source files for a pattern (a guard test) must be run by name whenever you touch a file it reads.
- **The PR body needs a literal issue reference** such as `Fixes #123` or `Part of #123`. A bare number or a URL does not count (`.github/workflows/issue-reference-check.yml`). Put `#NNN` in each commit message too: `.github/workflows/docs-issue-check.yml` flags commits that reach `main` without one when the push touches `docs/`.
- **Style.** No em dashes. Oxford commas. Branches are named `feat/<issue>-<slug>`, or `fix/`, `chore/`, or `docs/` in place of `feat/`. `auto/<date>` marks an auto pull request (see "Auto pull requests").
- A maintainer merges. Nothing merges itself.

## The audit gate

The required check is `kitteh-gate` (`.github/workflows/kitteh-gate.yml`, decision logic in `scripts/kitteh-gate/gate.py`).

- It applies to every pull request except bump-only pull requests (only the version files and `CHANGELOG.md`, listed in `scripts/ci-guards/bump-allowlist.sh`) and Dependabot pull requests, which keep their own audit (`.github/workflows/dependabot-audit.yml`).
- It goes green only when both hold: Kitteh, the audit agent, approved the latest commit (a `Kitteh` commit status of `success` from the Kitteh bot on the head SHA), and the maintainer added the `kitteh-reviewed` label after that approval. A label added earlier, or by anyone else, does not count, and a new push needs a new approval.
- Only the maintainer may apply `kitteh-reviewed`; `.github/workflows/label-gate.yml` removes it from anyone else.
- Kitteh starts automatically (`.github/workflows/kitteh-dispatch.yml`) for pull requests authored by the maintainer or the maintainer's agent account. The author is matched by numeric account id, so a fork pull request by one of them also starts it. Bump-only pull requests and pull requests by anyone else are a manual run, and so is a draft until it is marked ready.
- The gate and the dispatcher run on `pull_request_target`, from the copy on `main`, so a pull request cannot change the workflow that judges it. GitHub blocks that trigger in public repositories by default since December 2, 2026. Any new `pull_request_target` workflow must be added to the repository's Actions policy by the maintainer, or it fails at startup with no log.
- `scripts/ci-guards/core-paths.sh` is the only list of sensitive paths (it includes `CLAUDE.md` and `.claude/`). Kitteh reads it to pick a stricter audit for those changes. Changing it means changing the pinned list in `scripts/tests/kitteh-gate/run-tests.sh` in the same pull request.

### Auto pull requests

A pull request is auto when its branch name starts with `auto/`, or when its title, description, or a commit message references an issue that has the `auto-build` label. The maintainer taking the label off the issue ends this; anyone else taking it off does not.

`kitteh-gate` refuses an auto pull request that changes:

- any file outside `src/`, `src-tauri/src/`, and `CHANGELOG.md`,
- inside those folders, the core behavioral files, the sensitive paths, or files that handle keys, secrets, consent, sign-in, sync, backup, import, database migrations, or updates, or
- more than 15 non-test files, more than 750 changed non-test lines, or more than 2,000 changed lines in all (`CHANGELOG.md` is not counted).

The audit status and the `kitteh-reviewed` label are still needed. There is no override: a change that needs a refused file is made as an ordinary pull request.

## How a change gets made (maintainer sessions)

The chat session coordinates. It does no dev work itself.

1. **Kitteh** (auditor) scopes the work and posts the scope on the issue.
2. The maintainer says go.
3. **Len** (developer) builds exactly the scope, as one pull request.
4. **Kitteh** audits the pull request and posts the result as a comment. Fixes loop between Len and Kitteh until it passes.
5. The maintainer adds the `kitteh-reviewed` label after Kitteh approves, and merges.

Len and Kitteh run on Sonnet. Opus only when the scope marks the work big or sensitive.

The agents and the full rules live in the private `pane-tester-panel` repository. Load it in every maintainer session and follow its `CLAUDE.md`.

Where older docs say Reed, Brit, or Stia, read Kitteh or Len. CI is authoritative.
