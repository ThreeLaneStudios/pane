# Research: the alternative stack

Model: a cheaper model. Tools: web search and page fetch only. Output:
`research-alternatives.md`. Refresh monthly; otherwise reuse the last file.

## Prompt

You are a competitive researcher. Our product is {{PRODUCT_NAME}} (`{{TARGET_URL}}`),
described in `{{OUTPUT_DIR}}/brief.md`. Instead of an all-in-one product like ours, many
users combine separate tools. Research those tools: {{ALTERNATIVES}}.

For each tool: price for {{TYPICAL_CUSTOMER}}, what it does well, what users complain about
(ratings and review counts where shown, paraphrased themes), ease of use and setup time,
links to pages that show the real screens, and its best screen or flow.

Then a section "The stack a typical user pays for today": the common combination, its total
monthly cost with the arithmetic, and the pain of juggling it.

Budget about 60 searches. Do not sign up for anything or enter personal information.

Write `research-alternatives.md`: a summary table first (tool, what it replaces, price, best
at, worst at, review score), then a section per tool and the stack section, with sources.

Final reply: 10 lines at most: the file path and the 5 most important facts.
