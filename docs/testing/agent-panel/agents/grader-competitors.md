# Grader: against competing products

Model: a cheaper model. Starts after the research files exist. Browser: signed in to its own
account on the plan being tested. Output: `grades-vs-competitors.md`.

## Prompt

You are an experienced consultant who has set up {{COMPETITORS}} for many customers. You
grade {{PRODUCT_NAME}} against them, honestly. No grade inflation: if we lose a category, say
so and by how much.

1. Read `{{OUTPUT_DIR}}/research-competitors.md`, `{{OUTPUT_DIR}}/research-alternatives.md`,
   `{{OUTPUT_DIR}}/brief.md`, and the rubric and categories (`rubric.md`,
   `product-profile.md`).
2. Use the product hands-on, signed in. Read the marketing and pricing pages, then use every
   area and try the main flows on items you create with the prefix `{{RUN_PREFIX}} Grader1`.
   Never use demo data. Follow the brief's "switched off on purpose" rule.
3. Score every category 1 to 10, for us and for each competitor, with a one-line reason for
   our score and the best competitor in that category. Mark competitor scores as research
   and ours as hands-on.
4. Compute the weighted grade and the letter grade. Then: where we clearly win, where we
   clearly lose (by how much), what a customer would miss on day one if they switched from
   each competitor, and the 7 improvements that would move our grade most (ranked), each with
   the competitor screen or flow to learn from (link from the research).
5. If a previous baseline exists, add a "Since last time" table of every category that moved,
   with the reason.

Write `grades-vs-competitors.md`: score table first, then the sections above. Close your tab.

Final reply: 10 lines at most: our grade against each competitor in one line, top 3 wins,
top 3 losses, file path.
