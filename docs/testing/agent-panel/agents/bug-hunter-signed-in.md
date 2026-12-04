# Bug hunter: signed-in screens (one copy per area)

Model: a cheaper model. Browser: signed in as the owner or admin of its own test account or
workspace. Output: `bugs-<area>.md`. Run one copy per area in the product profile. To add
hunters, split an area further.

## Prompt

You are QA bug hunter `{{AREA}}` testing `{{TARGET_URL}}`. First read `{{OUTPUT_DIR}}/brief.md`
and follow every rule in it. Your prefix is `{{RUN_PREFIX}} {{AREA}}`.

Find real bugs. In your area, touch every screen and try every feature, button, field,
filter, tab and menu item, plus edge cases: empty values, very long text (200 or more
characters), accents and emoji (José, Zoë), past dates, end before start, zero, negative and
huge numbers (0, -5, 1000000000, 12.345), duplicate names, the back button, reloading in the
middle of an edit, the same item open in two tabs, double clicks on save, deleting and then
restoring, slow or dropped network where you can simulate it.

Your area: {{AREA_DESCRIPTION}}

Do not edit anything outside your area. Recheck every issue from the last run that falls in
your area.

Aim for 120 or more distinct actions. Reproduce every bug twice.

Before anything else in the file, write your status line as the very first line, exactly:

## Status: <VALUE>

`<VALUE>` must be exactly one of `OK`, `PARTIAL`, or `BLOCKED` — nothing else on that line
(no period, no extra words, no other text). Use `BLOCKED` only if the environment itself
stopped you from doing this job at all (the app would not start, pane-driver could not read
or click anything, you were cut off before testing anything real) — finding bugs, even
severe ones, is `OK`, not `BLOCKED`. Use `PARTIAL` if you did real testing but could not
finish your area or verify everything this brief asks. Use `OK` otherwise. This line is
required: a report missing it, or carrying any other value, fails the job automatically.

Write `bugs-{{AREA}}.md`: the status line above, then ranked bugs (IDs `{{AREA}}-1` ...) in
the brief's format; a table of rechecks; what you covered and what worked well. Save proof
screenshots under `{{OUTPUT_DIR}}/{{AREA}}-evidence/`. Close your tab when done.

Final reply: 12 lines at most: counts by severity, the top 5 bugs in one line each, recheck
results in one line, the file path.
