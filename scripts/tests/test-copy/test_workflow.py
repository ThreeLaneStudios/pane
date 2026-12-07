#!/usr/bin/env python3
"""Static checks for .github/workflows/test-copy.yml (#690, PR 1).

Usage:
  test_workflow.py WORKFLOW            check the file; exit 1 listing every failure
  test_workflow.py --mutants WORKFLOW  break one rule at a time in a copy of the
                                       file and require the check to reject each

Parses the file with a YAML parser. Text matching is limited to single run
blocks, single values, and a few whole-file bans (secrets, self-hosted,
pull_request_target, PR-controlled fields, typed ids).
"""
import re
import sys

import yaml

FULL_SHA = re.compile(r"^[^@\s]+@[0-9a-f]{40}$")
TOP_PERMISSIONS = {"contents": "read", "issues": "read", "statuses": "write"}
# Each job holds only what it needs. The macOS job runs PR code, so it may only read.
JOB_PERMISSIONS = {
    "authorize": {"contents": "read", "issues": "read"},
    "pending": {"statuses": "write"},
    "build": {"contents": "read"},
    "report": {"statuses": "write"},
}
RUNS_ON = {"authorize": "ubuntu-latest", "pending": "ubuntu-latest",
           "build": "macos-latest", "report": "ubuntu-latest"}
BUILD_GATE = "needs.authorize.outputs.build == 'true'"
JOB_IF = {
    "authorize": "github.event.action == 'synchronize' || github.event.label.name == 'build-test-copy'",
    "pending": BUILD_GATE,
    "build": BUILD_GATE,
    "report": "always() && " + BUILD_GATE,
}
JOB_NEEDS = {"pending": ["authorize"], "build": ["authorize", "pending"],
             "report": ["authorize", "pending", "build"]}
# A push and the build label share one group per PR (a push cancels the old
# build). Anything else gets the run id, so it can never cancel a build.
CONCURRENCY_GROUP = (
    "test-copy-${{ github.event.pull_request.number }}-${{ (github.event.action == 'synchronize' "
    "|| github.event.label.name == 'build-test-copy') && 'build' || github.run_id }}"
)
EXPR = re.compile(r"\$\{\{(.*?)\}\}", re.S)
# Expressions an env: or with: value may use. No title, body, or branch name.
ALLOWED_EXPR = [re.compile(p) for p in (
    r"^github\.token$",
    r"^github\.repository$",
    r"^github\.server_url$",
    r"^github\.run_id$",
    r"^github\.event\.action$",
    r"^github\.event\.label\.name$",
    r"^github\.event\.sender\.id$",
    r"^github\.event\.pull_request\.number$",
    r"^github\.event\.pull_request\.head\.sha$",
    r"^github\.event\.pull_request\.base\.sha$",
    r"^github\.event\.pull_request\.(head|base)\.repo\.id$",
    r"^runner\.temp$",
    r"^needs\.authorize\.outputs\.(sha|artifact)$",
    r"^needs\.build\.result$",
    r"^steps\.[A-Za-z0-9_-]+\.outputs\.[A-Za-z0-9_-]+$",
)]
FORBIDDEN_ANYWHERE = (
    "github.event.pull_request.title",
    "github.event.pull_request.body",
    "github.event.pull_request.head.ref",
    "github.event.pull_request.head.label",
    "github.head_ref",
    "pull_request_target",
    "secrets.",
    "self-hosted",
)
STATUS_FN = re.compile(r"always\(\)|failure\(\)|cancelled\(\)|success\(\)")


def trigger_of(doc):
    # PyYAML reads the bare key `on` as the boolean True.
    return doc.get("on", doc.get(True))


def strip_expr(value):
    s = str(value).strip()
    if s.startswith("${{") and s.endswith("}}"):
        s = s[3:-2].strip()
    return s


def is_false(value):
    return value is False or str(value).lower() == "false"


def runs(job):
    return [str(s.get("run", "")) for s in job.get("steps") or [] if isinstance(s, dict)]


def find_step(steps, pred):
    for i, s in enumerate(steps):
        if pred(s):
            return i, s
    return None, None


def check(doc, text):
    errs = []
    err = errs.append

    for bad in FORBIDDEN_ANYWHERE:
        if bad in text:
            err(f"the file contains {bad}")
    # Ids live only in kitteh-gate-config.sh. Five or more digits outside a
    # `uses:` line is treated as a typed id.
    for line in text.splitlines():
        if "uses:" in line:
            continue
        if re.search(r"(?<![0-9a-f])[0-9]{5,}(?![0-9a-f])", line):
            err(f"a long number (an id?) is typed in the file: {line.strip()}")

    on = trigger_of(doc)
    if not isinstance(on, dict) or list(on.keys()) != ["pull_request"]:
        err("trigger must be exactly pull_request")
    elif (on["pull_request"] or {}).get("types") != ["labeled", "synchronize"]:
        err("trigger types must be exactly labeled, synchronize")

    if doc.get("permissions") != TOP_PERMISSIONS:
        err(f"top-level permissions must be exactly {TOP_PERMISSIONS}")

    conc = doc.get("concurrency") or {}
    if conc.get("group") != CONCURRENCY_GROUP:
        err("concurrency group must be the pinned per-PR build group with a run-id group for other events")
    if conc.get("cancel-in-progress") is not True:
        err("concurrency cancel-in-progress must be true")

    jobs = doc.get("jobs") or {}
    if sorted(jobs) != sorted(JOB_PERMISSIONS):
        err(f"jobs must be exactly {sorted(JOB_PERMISSIONS)}, got {sorted(jobs)}")
        return errs

    for name, job in jobs.items():
        if job.get("permissions") != JOB_PERMISSIONS[name]:
            err(f"job {name} permissions must be exactly {JOB_PERMISSIONS[name]}")
        if job.get("runs-on") != RUNS_ON[name]:
            err(f"job {name} must run on {RUNS_ON[name]} (hosted), got {job.get('runs-on')!r}")
        for key in ("environment", "container", "services", "env"):
            if key in job:
                err(f"job {name} must not set {key}")
        if strip_expr(job.get("if", "")) != JOB_IF[name]:
            err(f"job {name} 'if' must be exactly: {JOB_IF[name]}")
        if name in JOB_NEEDS and job.get("needs") != JOB_NEEDS[name]:
            err(f"job {name} needs must be {JOB_NEEDS[name]}")
        steps = job.get("steps") or []
        for s in steps:
            if "uses" in s and not FULL_SHA.match(str(s["uses"])):
                err(f"uses is not pinned to a 40 hex commit SHA: {s['uses']}")
            if STATUS_FN.search(str(s.get("if", ""))):
                err(f"a step in {name} uses a status function in its 'if'")
            if s.get("continue-on-error") not in (None, False):
                err(f"a step in {name} sets continue-on-error")
            r = str(s.get("run", ""))
            if "${{" in r:
                err(f"a run block in {name} holds an expression: {s.get('name')}")
            for section in ("env", "with"):
                for k, v in (s.get(section) or {}).items():
                    for expr in EXPR.findall(str(v)):
                        if not any(p.match(expr.strip()) for p in ALLOWED_EXPR):
                            err(f"{section} {k} in {name} uses a disallowed expression: {expr.strip()}")
            if str(s.get("uses", "")).startswith("actions/checkout@"):
                w = s.get("with") or {}
                if not is_false(w.get("persist-credentials")):
                    err(f"a checkout in {name} must set persist-credentials: false")
                for k in ("token", "ssh-key", "repository"):
                    if k in w:
                        err(f"a checkout in {name} must not set {k}")
                ref = strip_expr(w.get("ref", ""))
                path = w.get("path")
                if path == "trusted" and ref != "github.event.pull_request.base.sha":
                    err(f"the trusted checkout in {name} must be the base SHA")
                if path == "pr" and ref not in ("steps.ids.outputs.sha", "needs.authorize.outputs.sha"):
                    err(f"the PR checkout in {name} must use the checked head SHA")
                if path not in ("trusted", "pr"):
                    err(f"a checkout in {name} must use path trusted or pr")
        blob = "\n".join(runs(job)) + yaml.safe_dump(steps)
        posts_status = "/statuses/" in blob
        if name in ("pending", "report") and not posts_status:
            err(f"job {name} must post the Test copy status")
        if name in ("authorize", "build") and posts_status:
            err(f"job {name} must not post a status")
        if name == "build" and ("github.token" in blob or "GH_TOKEN" in blob):
            err("the build job (PR code) must not be given a token")

    # authorize: self-test, then decide with the maintainer id from the base copy
    a_steps = jobs["authorize"].get("steps") or []
    i_ids, ids = find_step(a_steps, lambda s: s.get("id") == "ids")
    i_test, _ = find_step(a_steps, lambda s: "pr/scripts/tests/test-copy/run-tests.sh" in str(s.get("run", "")))
    i_dec, dec = find_step(a_steps, lambda s: s.get("id") == "decide")
    if ids is None or dec is None or i_test is None:
        err("authorize needs steps ids, a self-test, and decide")
    else:
        if not (i_ids < i_test < i_dec):
            err("authorize order must be ids, self-test, decide")
        ir = str(ids.get("run", ""))
        if "^[0-9]+$" not in ir or "^[0-9a-f]{40}$" not in ir:
            err("the ids step must check the PR number is digits and the SHA is 40 hex")
        dr = str(dec.get("run", ""))
        if "source trusted/scripts/ci-guards/kitteh-gate-config.sh" not in dr:
            err("decide must source the maintainer id from the trusted (base) config")
        if "bash pr/scripts/ci/test-copy-authorize.sh" not in dr:
            err("decide must run scripts/ci/test-copy-authorize.sh")
        if "issues/$PR_NUMBER/events" not in dr or "issues/$PR_NUMBER/labels" not in dr:
            err("decide must read the label events and the labels now")
        if "grep -qx 'build=true'" not in dr:
            err("decide must build only on an exact build=true")
        if strip_expr((dec.get("env") or {}).get("GH_TOKEN", "")) != "github.token":
            err("decide must use github.token")

    # build: single arch, ad-hoc, no updater; scan, verify, pack, upload, in order
    b_steps = jobs["build"].get("steps") or []
    i_b, b = find_step(b_steps, lambda s: "pnpm exec tauri build" in str(s.get("run", "")))
    i_scan, _ = find_step(b_steps, lambda s: "./trusted/scripts/check-no-test-hooks-in-binary.sh" in str(s.get("run", "")))
    i_sig, _ = find_step(b_steps, lambda s: "codesign --verify" in str(s.get("run", "")))
    i_up, up = find_step(b_steps, lambda s: str(s.get("uses", "")).startswith("actions/upload-artifact@"))
    if b is None:
        err("build must run pnpm exec tauri build")
    else:
        br = str(b.get("run", ""))
        for needle in ("--target aarch64-apple-darwin", "--bundles app",
                       '"createUpdaterArtifacts":false', '"signingIdentity":"-"'):
            if needle not in br:
                err(f"the tauri build lacks {needle}")
    if i_scan is None:
        err("build must run the G9 scan from the trusted checkout")
    if i_sig is None:
        err("build must verify the ad-hoc signature")
    if up is None:
        err("build must upload the artifact")
    else:
        w = up.get("with") or {}
        if str(w.get("retention-days")) != "7":
            err("the artifact must be kept 7 days")
        if w.get("if-no-files-found") != "error":
            err("the upload must fail when no file is found")
        if strip_expr(w.get("name", "")) != "needs.authorize.outputs.artifact":
            err("the artifact name must come from the authorize job")
    if None not in (i_b, i_scan, i_sig, i_up) and not (i_b < i_scan < i_up and i_b < i_sig < i_up):
        err("order must be build, then scan and signature check, then upload")

    # status: pending at start, success or failure at the end, on the checked SHA
    p_run = "\n".join(runs(jobs["pending"]))
    r_run = "\n".join(runs(jobs["report"]))
    for label, run in (("pending", p_run), ("report", r_run)):
        if '-f context="Test copy"' not in run:
            err(f"the {label} job must post context \"Test copy\"")
        if 'repos/$REPO/statuses/$SHA' not in run:
            err(f"the {label} job must post on the checked head SHA")
    if "-f state=pending" not in p_run:
        err("the pending job must post state pending")
    if 'if [ "$BUILD_RESULT" = "success" ]' not in r_run or "state=failure" not in r_run:
        err("the report job must post success only when the build succeeded, else failure")
    return errs


def load(path):
    with open(path) as f:
        text = f.read()
    return yaml.safe_load(text), text


def mutate_text(text):
    """Yield (name, mutated text). Each breaks exactly one rule."""
    def sub(name, old, new, count=1):
        if old not in text:
            raise SystemExit(f"mutant '{name}' needs {old!r}, which is not in the file")
        yield name, text.replace(old, new, count)

    yield from sub("trigger becomes pull_request_target", "on:\n  pull_request:\n",
                   "on:\n  pull_request_target:\n")
    yield from sub("trigger gains opened", "types: [labeled, synchronize]", "types: [opened, labeled, synchronize]")
    yield from sub("build on the self-hosted Studio", "runs-on: macos-latest", "runs-on: [self-hosted, macOS, ARM64]")
    yield from sub("build on another runner", "runs-on: macos-latest", "runs-on: macos-13")
    yield from sub("a secret in the build", "          ARTIFACT: ${{ needs.authorize.outputs.artifact }}\n",
                   "          ARTIFACT: ${{ needs.authorize.outputs.artifact }}\n"
                   "          KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}\n")
    yield from sub("an Environment", "    runs-on: macos-latest\n",
                   "    runs-on: macos-latest\n    environment: release\n")
    yield from sub("action pinned to a tag", "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
                   "actions/setup-node@v4")
    yield from sub("title in a run block", 'echo "[TEST-COPY] Status: pending on $SHA"',
                   'echo "${{ github.event.pull_request.title }}"')
    yield from sub("label name in a run block", 'echo "[TEST-COPY] Status: pending on $SHA"',
                   'echo "${{ github.event.label.name }}"')
    yield from sub("branch name in an env value", "          REPO: ${{ github.repository }}\n          SHA:",
                   "          REPO: ${{ github.event.pull_request.head.ref }}\n          SHA:")
    yield from sub("body in an env value", "          TC_ACTION: ${{ github.event.action }}",
                   "          TC_ACTION: ${{ github.event.pull_request.body }}")
    yield from sub("top permission widened", "permissions:\n  contents: read\n",
                   "permissions:\n  contents: write\n")
    yield from sub("top permission gains pull-requests", "  statuses: write\n\nconcurrency",
                   "  statuses: write\n  pull-requests: write\n\nconcurrency")
    yield from sub("top permission drops issues: read", "  contents: read\n  issues: read\n  statuses: write\n\n",
                   "  contents: read\n  statuses: write\n\n")
    yield from sub("PR-code job can post statuses", "    timeout-minutes: 30\n    permissions:\n      contents: read\n",
                   "    timeout-minutes: 30\n    permissions:\n      contents: read\n      statuses: write\n")
    yield from sub("any event can cancel a build",
                   "group: test-copy-${{ github.event.pull_request.number }}-${{ (github.event.action == "
                   "'synchronize' || github.event.label.name == 'build-test-copy') && 'build' || github.run_id }}",
                   "group: test-copy-${{ github.event.pull_request.number }}")
    yield from sub("a push does not cancel the old build", "(github.event.action == 'synchronize' || ",
                   "(")
    yield from sub("no cancel-in-progress", "cancel-in-progress: true", "cancel-in-progress: false")
    yield from sub("authorize runs for any label",
                   "    if: github.event.action == 'synchronize' || github.event.label.name == 'build-test-copy'\n",
                   "    if: true\n")
    yield from sub("build not gated on the decision", "    needs: [authorize, pending]\n"
                   "    if: needs.authorize.outputs.build == 'true'\n", "    needs: [authorize, pending]\n")
    yield from sub("build gated on not-false", "    needs: [authorize, pending]\n"
                   "    if: needs.authorize.outputs.build == 'true'\n",
                   "    needs: [authorize, pending]\n    if: needs.authorize.outputs.build != 'false'\n")
    yield from sub("report skipped on failure", "if: always() && needs.authorize.outputs.build == 'true'",
                   "if: needs.authorize.outputs.build == 'true'")
    yield from sub("decision on anything but an exact build=true", "grep -qx 'build=true'", "grep -q 'build'")
    yield from sub("maintainer id typed in", "source trusted/scripts/ci-guards/kitteh-gate-config.sh",
                   "export KITTEH_MATT_ID=12345678")
    yield from sub("maintainer id read from the PR", "source trusted/scripts/ci-guards/kitteh-gate-config.sh",
                   "source pr/scripts/ci-guards/kitteh-gate-config.sh")
    yield from sub("self-test removed", "      - name: Self-test the authorizer before it decides\n"
                   "        run: bash pr/scripts/tests/test-copy/run-tests.sh\n", "")
    yield from sub("SHA check removed", 'if [[ ! "$HEAD_SHA" =~ ^[0-9a-f]{40}$ ]]; then',
                   'if false; then')
    yield from sub("PR checkout by branch name", "          ref: ${{ needs.authorize.outputs.sha }}\n          path: pr",
                   "          ref: ${{ github.event.pull_request.head.ref }}\n          path: pr")
    yield from sub("checkout keeps credentials", "persist-credentials: false", "persist-credentials: true")
    yield from sub("G9 scan removed", '          ./trusted/scripts/check-no-test-hooks-in-binary.sh "$APP"\n', "")
    yield from sub("G9 scan from the PR copy", "./trusted/scripts/check-no-test-hooks-in-binary.sh",
                   "./pr/scripts/check-no-test-hooks-in-binary.sh")
    yield from sub("updater artifacts on", '"createUpdaterArtifacts":false', '"createUpdaterArtifacts":true')
    yield from sub("universal build", "tauri build --target aarch64-apple-darwin",
                   "tauri build --target universal-apple-darwin")
    yield from sub("Developer ID signing identity", '"signingIdentity":"-"', '"signingIdentity":"Developer ID"')
    yield from sub("signature check removed", "codesign --verify --deep --strict --verbose=2", "true")
    yield from sub("kept 30 days", "retention-days: 7", "retention-days: 30")
    yield from sub("token given to the PR-code job", "          ARTIFACT: ${{ needs.authorize.outputs.artifact }}\n\n"
                   "      - name: Upload",
                   "          ARTIFACT: ${{ needs.authorize.outputs.artifact }}\n          GH_TOKEN: ${{ github.token }}\n\n"
                   "      - name: Upload")
    yield from sub("success posted whatever the build did", 'if [ "$BUILD_RESULT" = "success" ]; then',
                   'if true; then')
    yield from sub("no pending status", "-f state=pending", "-f state=success")
    yield from sub("wrong status context", '            -f context="Test copy" \\\n            -f description="Building',
                   '            -f context="Test-copy" \\\n            -f description="Building')


def main():
    args = sys.argv[1:]
    mutants = bool(args and args[0] == "--mutants")
    if mutants:
        args = args[1:]
    if len(args) != 1:
        sys.exit("usage: test_workflow.py [--mutants] WORKFLOW")
    try:
        doc, text = load(args[0])
    except OSError as e:
        print(f"FAIL: cannot read {args[0]}: {e.strerror}")
        return 1
    errs = check(doc, text)
    if not mutants:
        for e in errs:
            print(f"FAIL: {e}")
        if errs:
            return 1
        print("test-copy.yml: all static checks pass")
        return 0
    if errs:
        print("the unmutated file already fails:")
        for e in errs:
            print(f"  FAIL: {e}")
        return 1
    missed = 0
    n = 0
    for name, mtext in mutate_text(text):
        n += 1
        try:
            mdoc = yaml.safe_load(mtext)
            merrs = check(mdoc, mtext)
        except yaml.YAMLError:
            merrs = ["unparseable"]
        if merrs:
            print(f"mutant caught: {name} -> {merrs[0]}")
        else:
            print(f"MUTANT MISSED: {name}")
            missed += 1
    print(f"{n - missed}/{n} mutants caught")
    return 1 if missed else 0


if __name__ == "__main__":
    sys.exit(main())
