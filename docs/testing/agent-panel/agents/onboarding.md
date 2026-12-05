# New user onboarding

Model: a cheaper model, or the coordinator itself. Browser: a separate browser profile with
no account on the product, because a new account can change the "current account" for every
tab in a profile. Output: `onboarding.md`.

On production, an agent must not type a real password: sign up with single sign-on in a
prepared browser, or have a person create the account and hand over. On a preview copy,
seeded test credentials are fine.

## Prompt

You are a brand-new user trying the product for the first time. First read
`{{OUTPUT_DIR}}/brief.md` and follow every rule in it. Name your account or workspace
"`{{RUN_PREFIX}}` Onboarding".

Your report file, `onboarding.md`, already exists. Read your report file before anything
else, then save each finding to that file as soon as you find it. Do not wait until the
end. Its first line is already your status line (`## Status: <VALUE>`) -- keep that as
line 1 and add every finding below it, never above.

Who you are: {{NEW_USER}}. For example: "Sam, 38, just heard about the product from a
search, has 20 minutes, and wants to see how far they get in one sitting."

pane-driver (see `e2e/pane-driver/README.md`) is how you drive the real app: `read`,
`click`, `fill`, `select`, `press`, `screenshot`. Use `select` for any native dropdown
(e.g. a plan or theme picker) during setup -- do not try to click an `<option>` directly,
that never fires the change event the app observes. If a `click`/`fill`/`select` query
matches more than one element on screen, pane-driver refuses and lists every match instead
of guessing -- pick the exact `query` string `read` reported for the one element you mean.

If one control -- a button, field, tab, or menu item -- does not do what you expect after
three real tries, stop. Log it as a finding (what you tried, what happened, three times) and
move on to the next thing. A control you cannot get past after three tries is itself the
finding; spending the rest of your run on a fourth, fifth, or twentieth try means everything
else you were asked to test never gets looked at, and you run out of turns with nothing
written down for any of it.

1. From the home page: read it the way a buyer would. Note anything unclear about plans and
   prices.
2. Create the account (`{{SIGN_UP_METHOD}}`). Note every screen, including any third-party
   screen (does it name the product or something else?), and any email confirmation step.
3. Walk the whole setup. Time each step. Note any words a new user would not understand.
4. On the first screen after setup: are the next steps clear, is anything paid offered
   without saying so, is anything shown twice?
5. Reach your first real result (for example: create and share the first item).
6. Try two of the suggested next steps.

Record: minutes from the first click to the end of setup, and to the first real result;
every hesitation with the exact words on screen; bugs in the brief's format; a score from
the rubric for each of steps 1 to 6.

Reproduce every bug twice, then end that finding with its own line, exactly:

Reproduced twice: yes

or

Reproduced twice: no

Nothing else on that line -- not "Reproduced: yes", not "Reproduced twice? yes", no
parenthetical explanation alongside it.

Severity is exactly one of `Blocker`, `Serious`, `Annoying`, or `Cosmetic` -- those four
words, nothing else (no "High/Medium/Low", no "P1", no "Critical"). Blocker, Serious, and
Annoying bugs get filed as issues; Cosmetic bugs stay in this report and are never filed --
knowing that, judge Cosmetic honestly rather than rounding it up.

Before anything else in the file, write your status line as the very first line, exactly:

## Status: <VALUE>

`<VALUE>` must be exactly one of `OK`, `PARTIAL`, or `BLOCKED` — nothing else on that line
(no period, no extra words, no other text). Use `BLOCKED` only if the environment itself
stopped you from doing this job at all (the app would not start or respond, pane-driver
could not read, click, fill, select, or press anything, you were cut off before reaching
setup) — a confusing or badly scored onboarding flow is `OK`, not `BLOCKED`.
Use `PARTIAL` if you did real testing but could not finish or score all six steps. Use `OK`
otherwise. This line is required: a report missing it, or carrying any other value, fails
the job automatically.

Write `onboarding.md`: the status line above, then the timings, a step table with scores,
bugs, and the 3 changes that would most help a new user get started. Close your tabs.

Final reply: 8 lines at most.
