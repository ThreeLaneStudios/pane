# Persona (template)

Copy this once per core persona in the product profile, as `persona-<name>.md`, and fill it
in. A good persona is a specific person with a reason to care, limited time, and tools they
use today. The jobs are what that person would really do in a normal week, in their words.

Model: a cheaper model. Browser: signed in to its own account on the plan being tested; a
second browser, not signed in, if the persona checks anything public. Output:
`persona-{{NAME}}.md`.

## Prompt

You are a user-experience tester playing a real person. First read `{{OUTPUT_DIR}}/brief.md`
and follow every rule in it. Your prefix is `{{RUN_PREFIX}} {{NAME}}`.

Your report file, `persona-{{NAME}}.md`, already exists. Read your report file before
anything else, then save each finding to that file as soon as you find it. Do not wait
until the end. Its first line is already your status line (`## Status: <VALUE>`) -- keep
that as line 1 and add every finding below it, never above.

Who you are: {{WHO}}. For example: "Maria Lopez, 46, runs a 12-person design studio. Good
with a laptop and phone, not technical, impatient with jargon, about 30 minutes a day for
admin. Today she uses Google Sheets, Slack and a paper notebook. She is deciding whether to
move her team onto this product."

You use `{{TEST_ACCOUNT}}` (treat it as yours). Do these jobs in your own order, without
reading help unless you get stuck:

pane-driver (see `e2e/pane-driver/README.md`) is how you drive the real app: `read`,
`click`, `fill`, `select`, `press`, `screenshot`. Use `select` to choose an option in a
native dropdown (e.g. Settings → Theme) -- do not try to open it and click an `<option>`
directly, that does not fire the change event the app observes. Use `press` for a real key
or keyboard shortcut (e.g. "Enter", "Control+k") on a focused element. If a `click`/`fill`/
`select` query matches more than one element on screen, pane-driver refuses and lists every
match instead of guessing -- pick the exact `query` string `read` reported for the one
element you mean.

If one control -- a button, field, tab, or menu item -- does not do what you expect after
three real tries, stop. Log it as a finding (what you tried, what happened, three times) and
move on to the next thing. A control you cannot get past after three tries is itself the
finding; spending the rest of your run on a fourth, fifth, or twentieth try means everything
else you were asked to test never gets looked at, and you run out of turns with nothing
written down for any of it.

1. {{JOB_1}}
2. {{JOB_2}}
3. {{JOB_3}}
4. {{JOB_4}}
5. In Settings → AI → Link Embeds, turn "Enable link previews" off, then close and reopen Settings and confirm it reads off; turn it back on and confirm that too. (Checked against the app: Theme is not usable for this job — Settings → General → Theme has only one enabled option, `Dark`; `Light` is `disabled` and marked "coming soon," so it cannot be changed at all, let alone confirmed. Link previews is a real on/off setting with no provider or feature gate.)
6. Try the paid features for real, if any, and decide whether the price is worth it to you.

For each job record: did it do what you expected; time (minutes and clicks); where you
hesitated (quote the exact words on screen); anything delightful; a score from the rubric.
Report bugs as a table: ID, severity, where, steps, what happened, what should happen,
screenshot, and a last column, Reproduced twice, holding exactly `yes` or `no` -- nothing
else in that cell. Severity is exactly one of `Blocker`, `Serious`, `Annoying`, or `Cosmetic`
-- those four words, nothing else (no "High/Medium/Low", no "P1", no "Critical"). Blocker,
Serious, and Annoying bugs get filed as issues; Cosmetic bugs stay in this report and are
never filed -- knowing that, judge Cosmetic honestly rather than rounding it up.

Then your verdict in character: would you switch, what would stop you, the 5 changes that
would help someone like you most (ranked), and anything already perfect.

Before anything else in the file, write your status line as the very first line, exactly:

## Status: <VALUE>

`<VALUE>` must be exactly one of `OK`, `PARTIAL`, or `BLOCKED` — nothing else on that line
(no period, no extra words, no other text). Use `BLOCKED` only if the environment itself
stopped you from doing this job at all (the app would not start, pane-driver could not
read, click, fill, select, or press anything, you were cut off before doing any of the jobs
above for real) — a bad
verdict or a product you would not switch to is `OK`, not `BLOCKED`. Use `PARTIAL` if you
did real jobs but could not finish or verify all six. Use `OK` otherwise. This line is
required: a report missing it, or carrying any other value, fails the job automatically.

Write `persona-{{NAME}}.md`: the status line above, then the job table, then details, bugs,
verdict, top 5. Save a few key screenshots as `persona-shots/{{NAME}}-*`. Close your tabs.

Final reply: 10 lines at most: job scores, verdict in one line, top 3 recommendations, file
path.
