# Product profile

Fill this in once per product. The coordinator copies the relevant parts into every run's
brief, and the prompts in `agents/` refer to it.

## The product

- **Name:** {{PRODUCT_NAME}}
- **What it is, in two or three sentences:** {{PRODUCT_DESCRIPTION}}
- **Main features:** {{FEATURE_LIST}}
- **Plans and prices:** {{PLANS}}
- **Who it is for:** {{TARGET_USERS}}

## Where to test

- **Production address:** {{PROD_URL}}
- **Preview or staging address:** {{PREVIEW_URL}}
- **How agents sign in:** {{SIGN_IN_METHOD}} (single sign-on in a signed-in browser, a person
  signs in first, or seeded test accounts on preview only)
- **Test accounts or workspaces, one per signed-in agent:** {{TEST_ACCOUNTS}}
- **Test email address for invitations and test sends:** {{TEST_EMAIL}}
- **Demo or example data to ignore:** {{DEMO_DATA}}
- **Things switched off on purpose:** {{SWITCHED_OFF}}

## Areas for signed-in bug hunters

Split the product so two hunters never edit the same thing.

| Area     | Covers                       |
| -------- | ---------------------------- |
| {{AREA}} | {{SCREENS_AND_FEATURES}}     |
| {{AREA}} | {{SCREENS_AND_FEATURES}}     |
| roles    | One account per role: check each sees and can do exactly what it should |

## Core personas

Three to five real kinds of user who run every time. See [`agents/persona.md`](agents/persona.md)
for the shape and [`agents/personas.md`](agents/personas.md) for ideas.

| Persona    | Who (age, role, skill, time available, tools used today) | Jobs (5 to 8, in their words) |
| ---------- | -------------------------------------------------------- | ----------------------------- |
| {{NAME}}   | {{WHO}}                                                  | {{JOBS}}                      |

## Competitors

- **All-in-one competitors:** {{COMPETITORS}}
- **The alternative stack** (the separate tools a user combines instead): {{ALTERNATIVES}}
- **Typical customer for price comparisons:** {{TYPICAL_CUSTOMER}} (for example "a team of 10"
  or "a household of 4")

## Grading categories

Set these once and keep them, so runs compare. Weights add up to 100 and favor what your
users care about most. See [`rubric.md`](rubric.md#grade-against-competitors).

| Category     | Weight |
| ------------ | -----: |
| {{CATEGORY}} |   {{W}} |

## Alternative-stack jobs

| Job      | Compared with          |
| -------- | ---------------------- |
| {{JOB}}  | {{TOOLS_IT_REPLACES}}  |

## Hard limits for every agent

Add product-specific limits here (for example: never delete the workspace, never change
billing, at most one test email per tester, never use the AI features more than twice).
- {{LIMIT}}
