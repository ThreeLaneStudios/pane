# §43 Books

> **Status: DRAFT v1 (2026-12-27). Nothing in this section is built.** Written in the coordination session with Matt from his rulings of November 2026, December 27, 2026, and December 30, 2026 (how Books is paid for, §43.8). Tracking issue: #1134. Milestone: Quickbooks Killer. Decisions: ADR-0073.
>
> **Design:** `docs/design/books/books-design.html` (34 large-screen frames and the same 34 on a small Mac, numbered 1 to 36 with no frame 2 or 10). The in-repo file is the reference. A working copy that Matt can edit is at https://claude.ai/artifact/6eca85TCE13SocYyTRMr1V, a convenience that may not open for other readers. Every name and amount in the frames is made-up example data. Where a frame and this text disagree, this text wins.
>
> **Section ownership:** §43 lives in this file. It amends, by cross-reference only until each piece is built: `ui-layout.md` (the left menu rules under "App Shell Responsive Breakpoints": extension icons after All Projects), `home-views.md` §42.3 (a fifth Desk view), §42.8 (a third kind of place), and §42.9 (an exception to "any session can read anything"), `file-system.md` §2 and §2A.3a (the `Books` root and a watcher skip), `runtime.md` §36.3 (a job that belongs to a set of books), `ai-integration.md` §4 (tools offered by place), and `backup.md` (Books files are not backed up).
>
> **What was checked.** The code facts below were read from the source at `a835f0b` by the coordinator. The payroll figures in §43.16 and the trial balance in §43.23 were produced by running scripts, not by hand. Federal rules were read from the IRS publications named at the end. No test was run against Pane for this draft. Where this text says "not verified," the scope for that piece must check it before any code is written.

## 43.1 What Books is

Books is a paid extension for Pane. It keeps the books for a person or a small business inside their own Pane folder, so that at year end they can hand a clean package to their accountant.

A Books button sits in the left menu. Clicking it opens the ledger on the Desk, beside the chat. The user drops in bank and card statements, the agent turns them into entries, and the user accepts them. Books organizes the transactions, keeps the balances, sends invoices, runs payroll, shows what is coming due, and produces the reports.

An extension is a view chosen from the left menu plus capabilities for the agent. No extension framework exists in Pane today. Dev (§44) is built first (Matt, Dec 29, 2026), so the shared pieces are built for Dev and Books uses them later.

## 43.2 What Books does

**Books and accounts**
- Any number of sets of books: companies, and personal.
- Each set has its own accounts (bank, card, loan, and so on), its own categories and subcategories, and its own profile.
- Double-entry underneath, so the books always balance and an accountant can trust them. On top, it reads like a simple register. The user never has to think in debits and credits.
- A starter set of categories for each new set of books.

**Getting entries in**
- The user adds CSV or PDF statements. There is no bank connection.
- New rows appear in the ledger itself, in a review group at the top of that account. Each arrives with the agent's category filled in.
- The user accepts a row with one click, edits it in place, or uses "Accept all." Rows the agent is unsure about are questions and need their own answer.
- Rows not yet accepted do not count toward balances or reports.
- "Always accept" is a rule the user sets for a payee, for recurring charges.
- Entries can also be typed by hand, including adjusting entries.
- Receipts can be attached to entries.

**Invoices and bills**
- Create an invoice, produce a PDF, and send it through a mail service the user has connected, or download it.
- Track which invoices are unpaid, and match the deposit when it arrives.
- Track bills the user owes, and print checks for them.

**Payroll**
- Books holds each employee's pay and withholding details, works out each pay run, and shows what to send to the federal government, the state, and any local tax office.
- Books prepares the numbers for the quarterly and yearly payroll forms. The user files them.
- Books never moves money. The user writes the checks and sends the deposits.

**Due and year end**
- One Due list: bills, tax and payroll deposits, late invoices, year-end steps, and anything waiting for the user's OK.
- Each set of books has a kind (S corp, C corp, LLC, partnership, sole owner, or personal). Books builds a year-end checklist from it.
- For an S corp, the checklist includes owner health insurance and 401(k) tracking.
- A closed year can be locked against edits. The accountant's adjusting entries can be booked.

**Reports**
- Profit and loss, balance sheet, trial balance, general ledger, cash summary, unpaid invoices and unpaid bills by age, payroll summary, and contractor totals.
- Cash basis and accrual basis.
- A year-end pack for the accountant: the reports above, the month checks, and the statements, as files an accountant's tax software can take in.

**Moving in**
- Start from opening balances, or import the export files that QuickBooks Online produces.

## 43.3 Rulings

Every row is Matt's ruling. Rows dated Dec 27, 2026 changed or settled something that day.

| Topic | Ruling |
| --- | --- |
| Name | Books. |
| Order | Books is the first extension built, ahead of the Dev board, and carries the extension framework. |
| Purpose | Run bookkeeping in Pane and give the results to an accountant for the year-end work. |
| Accounting method | Double-entry, because the accountant handoff needs it. Register feel on top. |
| Scope of books | Multiple companies, and personal. Each with multiple accounts and its own categories and subcategories. |
| Documents | CSV and PDF uploads. No bank connection. Scanned PDFs are not read. |
| Adding a statement | Three ways, all the same result: the "Add statement" button on the ledger, dropping a file anywhere in Books, or dropping it into the chat. |
| Review | Inline in the ledger, in a review group. Accept each, accept all, and "always accept" as a rule for a payee. Nothing counts without the user. |
| Matching | Marking something paid makes the entry at once, flagged as waiting for the statement. When the statement arrives, its row is matched to that entry and no second entry is made. Clear matches need nothing from the user. Unclear ones ask on the row. A printed check's number is used to match. |
| Reconciling | No reconcile page or button. When a statement's ending balance agrees with the books, the month is marked as matching. A panel appears only when it is off, with the amount and the most likely cause. |
| Transfers | Money moved between the user's own accounts is paired as a transfer and never counted as spending or income. |
| Splits | One transaction can be split across categories, such as a loan payment into interest and principal. |
| Changing entries | "Accept all" can be undone. An accepted entry can be edited or removed until its year is locked. Every entry shows the file it came from and who last changed it. |
| Search | The ledger's search box searches every account and every date. |
| Invoicing | In the first version. |
| Also in | Bills owed, receipts on entries, and contractor totals. |
| Sending | An invoice or the year-end pack can always be downloaded. Send goes through the agent and the user's mail connection. The year-end pack asks for the accountant's email the first time and remembers it. |
| Payroll | Matt wants to stop running payroll through a service. Books holds employee details and withholding, works out each pay run, and shows what to send, split into income tax withheld, Social Security, Medicare, and unemployment tax. Books prepares the numbers for the payroll forms, and the user files them. |
| No moving money | "Anyone who chooses to use Pane for this has the option of keeping track of what money goes where. But the user strokes the checks." |
| Hourly pay | Employees can be salaried or hourly. For an hourly employee the user enters hours for each pay run. |
| Employee dependents | Books asks for the number of children under 17 and of other dependents, and works out the W-4 dollar amount from that year's form. Employees need a Form W-4 from 2020 or later. |
| Payroll deposits | A pay run shows what to set aside. The deposit itself is one line in Due, and that is the only place it is marked as sent. |
| Paying the IRS | Books shows how much is owed and links to the IRS's own payment page. No check is printed for a federal deposit. |
| Payroll forms | A screen under Payroll gives the numbers for the quarterly and yearly forms, in the order each form asks for them. |
| Yearly tables | The agent reads the official pages into data, shows a worked paycheck, and the user confirms before anything is used. Books checks every source again each December. |
| When the method changes | If a new year's official instructions do not match how Books calculates, the December check says so, the new table is not used, and the fix arrives as a Pane update. |
| State income tax | Every state must work (§43.16). |
| Local taxes | The user types the name and rate on the employee. Books withholds it, tracks it, and shows it in Due. Books does not work out which local tax applies. |
| ID numbers | Books stores no EIN, tax ID, or Social Security number: "Drop it if we don't need it." A W-4 or W-9 dropped into Books has its ID number blanked before the agent sees the text. |
| Printing checks | Books prints the payee, date, amount in numbers and words, and memo onto the user's own pre-printed bank checks, from a bill or a pay run, with a test page to line it up. Books never stores account or routing numbers and does not print onto blank check paper. |
| S corp year end | Owner health insurance totals, the insurance-only payroll run, and 401(k) contribution tracking. |
| Year end | A checklist opened from Due, built from the kind of books, and a year-end pack under Reports. |
| Payment processor payouts | In the first version. The user adds the processor's payout report, and Books splits each payout into sales, fees, refunds, and sales tax collected, matched to the bank deposit. Built and tested on Stripe first. |
| Contacts | Each set of books has customers, vendors, and contractors. A contractor is a vendor with a tick that feeds the contractor totals. |
| Profile | Each set of books saves its legal name, address, kind, state, and owners. |
| Screens | Five tabs (Ledger, Invoices, Payroll, Due, and Reports) and three band buttons (New Invoice, New Entry, and Books settings). |
| Tabs | All five tabs show for every set of books, company or personal. A tab with nothing in it yet shows how to start. |
| Due as the inbox | Anything that needs the user shows in Due. |
| Setting up books | One page with four steps: name and kind, accounts, where the books start, and statements. There is no separate "new set of books" window. |
| Before it is bought | The Books button is in every build. Until Books is unlocked, clicking it shows what Books does, a Subscribe button, a box to paste a code, and a "Manage subscription" link. |
| Files | A top-level Books folder beside Projects, with one folder for each set of books. Inside each: Statements, Receipts, Invoices, Payroll, and Year-end packs, each split by year. |
| File names | The app builds each name from a fixed pattern using what the agent read. A file the agent cannot place goes to Unsorted. The same file added twice is caught. |
| Files and backups | Statement and receipt files are not in Pane's backups, because the user can add them again. The ledger is in them. |
| One computer | Books do not sync between computers. Pane is a one-computer setup. |
| Privacy | Books are private to Books. Other sessions cannot read them, and only Books sessions can change them. The user can choose to share them with other sessions. |
| Sessions | Books has its own sessions. Each set of books behaves like a project, with its own sessions and its own memory. The agent is picked when a session starts. |
| Crew | Books sessions have no crew: one agent and one model see the books. The chat shows which model that is. |
| Ledger and Sheets | The ledger reuses the Sheets grid and its look, but is not a sheet. Any report can be sent to a real Sheet. |
| Export | The user can export everything in a set of books at any time. |
| Test | Matt's company is the live test. His real documents never go in the public repository. Automated tests use a made-up company. |
| Countries | The books work in any single currency for each set of books. Payroll and tax dates are United States only. |
| Code | Public and readable, under a license that says use requires a paid subscription. Chosen so users can check what Books does with their finances. No lawyer review. |
| Price | $10 a month, through Stripe. Books is its own subscription. Cancel any time; access lasts until the paid period ends. No refunds. |
| Buying | The Subscribe button opens Stripe's hosted payment page. The user pastes the subscription's code into Pane, Pane checks it over the internet, and Pane remembers the date the paid period ends. No account in Pane and no sign-in. |
| More than one computer | A subscription works on any number of computers. No limit, and nothing is stored to count them. |
| When a subscription ends | Books locks and shows the unlock page, as before it was bought. When this computer has books on it, the page also has an "Export my books" button. |
| Free trial | None. |
| Updates | Books ships inside Pane, so Pane's normal update carries every Books update. |
| Screen sizes | Designed for a large, wide screen and for a small Mac. Nothing scrolls sideways at the small size. |
| Design review | Matt reviewed the large-screen frames on Dec 27, 2026: "They look good." |

## 43.4 Not in the first version

A bank connection, paying employees or sending tax deposits from Pane, filing taxes or payroll forms, taking card payments on invoices, inventory, more than one currency in one set of books, payroll for other countries, reading scanned PDFs, working out which local tax applies, state disability insurance, and paid family leave.

## 43.5 Known limits to state plainly

- **Tax figures can be wrong.** A wrong figure is the largest liability in this product. Every yearly number is read from an official page, checked by app code, and confirmed by the user.
- **Payroll withholding is the highest-risk calculation.** It depends on each employee's W-4, on federal tables that change every year, and on state rules that differ by state. A wrong amount means a wrong deposit and possible penalties.
- **Statement reading is not perfect,** and PDF layouts vary by bank. The arithmetic check and the review step are the safeguards.
- **The Pane database is not encrypted on disk.** The books are protected the same way notes are, by the Mac's own disk encryption.
- **Statements go to whichever model provider the agent uses.** Private books means choosing a local or privacy-focused provider.
- **The check can be removed.** The code is public, so someone technical can build a copy without it. The license forbids it. Accepted.
- **A code can be shared.** It works on any number of computers. How sharing would be seen is not ruled.
- **The remembered date can be changed.** The date the paid period ends is kept on the computer, so someone who edits it, or sets the clock back, can stay unlocked longer.
- **Some accountants will still want QuickBooks access.** The year-end pack is built on what tax software imports.

## 43.6 Words

- **Set of books (a "book"):** one company's or one person's books.
- **Account:** anything that holds a balance. A bank account, a card, a loan, and also every category. "Software" and "Chase Checking" are both accounts underneath. The user sees "accounts" and "categories" as two lists.
- **Entry:** one event with a date. It has two or more **lines**, and its lines always add up to zero.
- **Proposed:** made by the agent and waiting for the user. A proposed entry never counts in a balance or a report.
- **Yearly numbers:** every figure that a government changes each year, kept as data and never written into code.

## 43.7 The extension framework

- **An extension is compiled into Pane.** It is a module with an id, a name, an icon for the left menu, one Desk view, a family of agent tools, and an unlock check. There is no loading of outside code and no marketplace (`future.md` §23.4 stays future).
- **One registry.** `src-tauri/src/extensions/mod.rs` lists the extensions. The frontend reads the list from one command. Books is the only row.
- **The left menu** shows one icon for each registered extension, under the page icons, in every build, locked or not.
- **The Desk** gains one view, `books`. `src/lib/stores/deskViews.json` is the one list of what can be on the Desk and has four views today, pinned by `canvas.deskViews.test.ts`. It becomes five, and that test changes in the same PR.
- **Locked:** the `books` view shows the unlock page (frame 21) and nothing else, apart from "Export my books" when this computer has books on it (§43.8). No Books tool is offered to any agent, and no Books command answers except the unlock ones and that export.
- **Code placement.** Rust in `src-tauri/src/books/`, frontend in `src/lib/books/`. Each folder carries its own `LICENSE` (§43.8).

## 43.8 License and unlock

> Changed by Matt on Dec 30, 2026. A monthly subscription with an online check replaces $99 one time, the signed key, the computer's code, the new-key page, and the key service. The rulings are recorded on #405.

- **The subscription.** $10 a month for each extension, paid through Stripe into Matt's own Stripe account, with no merchant of record in between. Books and Dev are separate subscriptions, and a Books subscription does not unlock Dev.
- **Three parts, and nothing else.** Stripe. The Pane API (`api.paneapp.ai`, the `pane-ecom-backend` repository), which holds the Stripe secret and answers one question, "is this subscription active?", with the date the paid period ends. And Pane, which has a box for the code. The check stores nothing and does not use Supabase.
- **Paying and cancelling.** Subscribe opens Stripe's hosted payment page. "Manage subscription" opens Stripe's hosted page for cancelling or changing a card. Nothing is built on paneapp.ai.
- **Cancel any time.** Access lasts until the paid period ends, and cancelling is set in Stripe to take effect then. No refunds. No free trial.
- **The code** is something Stripe already makes for the subscription. The proposal is the subscription's own id. **Not verified:** that the id is safe to use as a code, and how the buyer is shown it.
- **The check** goes over the internet, first when the user pastes the code. Pane remembers the date the paid period ends, from its last check, and does not need to ask before that date. After it, Pane checks when it opens. If the subscription was renewed, Books carries on. If Pane cannot reach the Pane API, Books stays locked until it can, and then unlocks by itself. There is no grace period. The answer also says which extension the subscription pays for, and Pane unlocks only that one.
- **What is sent.** The check sends only the code, and nothing from the books. The Pane API sees the code and the internet address it came from, and asks Stripe, so Stripe sees that the subscription was checked. The unlock page says that only the code is sent.
- **What is kept on the computer:** the code, and the date the paid period ends. Both are in the app's own support folder, not in the Pane folder, so a restored backup or a copied folder does not carry the unlock.
- **When a subscription ends,** Books locks and shows the unlock page, as before it was bought. When this computer has books on it, the page also has an "Export my books" button that runs the export Books already has. Someone who never subscribed sees no such button.
- **Computers.** A subscription works on any number of computers. No limit, and nothing is stored to count them. Matt wants a way to see when a code is being shared. How is not ruled (#1401), and until then the check sends only the code.
- **Development builds** unlock with a debug-only switch that is compiled out of release builds, the same pattern as `PANE_TEST_ROOT`.
- **Outside this repository:** in Stripe, a $10 a month product for each extension with its hosted payment page, and the hosted manage page (Matt, no code); and the check, added to the existing `pane-ecom-backend`, which needs its own issue in that repository.
- **License text.** The repository is Apache 2.0. The two Books folders carry a separate license: the code may be read, and running it needs a paid subscription. The root `LICENSE`, `NOTICE`, and `README` say so. The wording is written in the build session. Ruled by Matt, Dec 27, 2026: no lawyer review.
- **When this is built:** `README.md` says Pane has no server and never phones home, and lists what leaves the machine. The pull request that builds the check corrects those lines and adds the check to `docs/security/threat-model.md`.
- **Still open:**
  - Not verified: that the subscription's own id is safe to use as the code, and how the buyer is shown it.
  - Not ruled: how a shared code would be seen.
  - Not ruled: where the list of states that are not supported is shown (§43.16).

## 43.9 Places, sessions, and privacy

- **A session belongs to Home, one project, or one set of books.** `chat_sessions.project_id` is text and already holds one sentinel (`__workshop__`). A Books session stores `books:<book id>`. No new column.
- **The session list** in a Books session shows that set of books' sessions only. Books sessions are never listed on Home or in a project, and Home's and projects' sessions are not listed in Books.
- **New session window** in Books has no Project field and no Crew. It has a Name and the agent. The chat's band has no Crew button.
- **Tools are offered by place.** Today the tool list is filtered only by runtime. A second filter is added: Books tools are offered only when the session's place is a set of books and Books is unlocked, and they act only on that set of books. In a Books session the note, sheet, folder, project, and job tools are not offered. `web_search`, `web_fetch`, and the two connection tools are.
- **This is an exception to §42.9,** which says any session can read anything. Home and project sessions get no tool that reads a set of books, and the Books folder is not reachable by `read_attachment` from outside Books. With "Other agents can read these books" on (frame 11), Home and project sessions are offered the read-only Books tools for that set of books, and never a write tool.
- **Context.** A Books session gets that set of books' profile, its account and category lists, its rules, and its own memory. It gets no project brief.
- **Accepted residual:** an agent in a Books session can use `web_search` and `web_fetch`, so content it read could steer it to put book data into a search. Same class as the residual in §41.10. The chat names the model that sees the books (frame 1), so the user chooses who that is.

## 43.10 Files

- **A new root,** `PaneRoot::Books`, at `~/Pane/Books/`, beside `Projects` and `Home`. One folder for each set of books, and inside it `Statements`, `Receipts`, `Invoices`, `Payroll`, and `Year-end packs`, each split by year, plus `Unsorted`.
- **The file watcher skips `Books`** (added to the skip rules in `file-system.md` §2A.3a), so nothing in it becomes a note.
- **Names** are built by app code from what the agent read: `<period> <institution> <account>.<ext>` for a statement, `<date> <payee>.<ext>` for a receipt. A clash adds ` 2`, ` 3`.
- **Every file has a row** in `book_files` with its SHA-256. The same file added twice is refused with "You already added this on <date>."
- **Backups.** The ledger and everything else in the database are in Pane's backups. The files are not: since #1915 no backup includes attachment or asset files, and this section does not change that. "Export everything" (frame 16) writes one zip with the files, every report, and the ledger as spreadsheets.
- **ID numbers are hidden from the agent.** Books stores no tax ID or Social Security number (§43.20). A Form W-4 or W-9 still has one printed on it, so before any file's text goes to a model, app code blanks every string shaped like a Social Security number (`###-##-####`) or an EIN (`##-#######`).

## 43.11 Data

One migration. All tables are local: never synced, never in a changeset, the same stance as the §41 tables. IDs are made in Rust. Enum-like columns are checked in Rust, with no SQL `CHECK`, as §41.2 does. Money is whole cents in an integer. One currency for each set of books.

| Table | Holds |
| --- | --- |
| `books` | Name, kind, state, currency, start date, cash or accrual for reports, and whether other agents may read. |
| `book_accounts` | Every account and category: name, parent (for subcategories), type (asset, liability, equity, income, or expense), and for a bank, card, or loan the last four digits. |
| `book_entries` | Date, person, memo, state (`proposed`, `accepted`, or `removed`), `waiting_for_statement`, check number, and the file and row it came from. |
| `book_lines` | Entry, account, and amount in cents, signed. The lines of one entry sum to zero. |
| `book_people` | Customers, vendors, and contractors in one table, with flags, email, address, terms, and usual category. |
| `book_rules` | Payee pattern, category, and "always accept." |
| `book_files` | Path, kind, hash, period, and account. |
| `book_statements` | File, account, period, opening and closing balance, and the result of the month check. |
| `book_invoices`, `book_invoice_lines` | Number, customer, dates, lines, state, and the entry that recorded payment. |
| `book_bills` | Vendor, amount, due date, category, repeat rule, and the entry that paid it. |
| `book_employees` | Name, pay type and rate, schedule, Form W-4 fields, the state form's fields, local taxes, owner flag, and 401(k) settings. |
| `book_pay_runs`, `book_pay_lines` | One run and one line for each employee, with every amount worked out and the yearly numbers version used. |
| `book_yearly_numbers` | One row for each jurisdiction and year: the data (§43.17), its source address, state (`proposed`, `in_use`, or `rejected`), and who confirmed it and when. |
| `book_due_marks` | What the user marked paid, sent, filed, or done in Due. |
| `book_year_locks` | A locked year. |
| `book_changes` | One row for every change to an entry: who (user, agent, or app), when, and the lines before. This is what Undo and "Last changed" read. |

**Rules the database layer enforces, not the screen:**

1. An entry whose lines do not sum to zero is refused.
2. An accepted entry dated in a locked year cannot be changed or removed.
3. A removed entry is kept as `removed`, never deleted, so the history holds.
4. Only `accepted` entries are read by balances, reports, and the month check.

## 43.12 How entries are written

The user never sees debits and credits. App code turns each action into lines. Positive is a debit.

| Action | Lines |
| --- | --- |
| Money out of checking for software, $59.99 | Software +59.99, Checking -59.99 |
| Money in for consulting, $3,500.00 | Checking +3,500.00, Income: Consulting -3,500.00 |
| Card purchase, $200.00 | Software +200.00, Card -200.00 |
| Paying the card from checking | Card +200.00, Checking -200.00 (a transfer, no category) |
| Loan payment $612.40 split | Loan interest +148.20, Loan +464.20, Checking -612.40 |
| Invoice sent, $1,500.00 | Accounts receivable +1,500.00, Income -1,500.00 |
| Its deposit | Checking +1,500.00, Accounts receivable -1,500.00 |
| Payout: sales $5,250.00, tax $82.30, refunds $48.00, fees $159.30 | Checking +5,125.00, Fees +159.30, Income +48.00, Income -5,250.00, Sales tax payable -82.30 |
| Pay run, one employee, gross $3,240.00 | Wages +3,240.00, Company taxes +247.86, Checking -2,222.34, 401(k) payable -750.00, Payroll taxes payable -515.52 |

- **Cash and accrual** are two ways of reading the same entries. On the cash reading, an invoice counts as income on the day its deposit lands, and a bill counts on the day it is paid.
- **"Mark paid"** writes the entry at once with `waiting_for_statement` set. The statement later matches it (§43.13) and clears the mark. No second entry is made.
- **Opening balances** are one entry on the start date against "Opening balance," an equity account.

## 43.13 Getting statements in

1. **The file arrives** by the Add statement button, a drop anywhere in Books, or the chat. App code hashes it, refuses a duplicate, and extracts the text with the extractor Pane already has (`pdf-extract` for a PDF, plain read for a CSV). A PDF with no text layer is refused with "This PDF is a picture of a statement. Books cannot read those yet."
2. **The agent reads the text** and calls one tool, `books_propose_statement`, with the account, the period, the opening and closing balance, and every row (date, description, amount, and check number if shown).
3. **App code checks the arithmetic first.** Opening balance plus the rows must equal the closing balance. If it does not, nothing is shown as ready. The review group says "These rows do not add up to the statement's total, so some were probably misread," with the amount it is off by. This is the main guard against a misread PDF.
4. **App code matches each row,** in this order:
   - a row already brought in from an overlapping statement (same account, date, amount, and description): dropped;
   - an entry `waiting_for_statement` with the same amount, within ten days, and the same check number where both have one: matched;
   - the same amount to the same account from one of the user's other accounts within four days: paired as a transfer;
   - a rule for the payee: category filled, and accepted at once if the rule says always accept;
   - a payee seen before: the category accepted last time, proposed;
   - anything left: the agent's category, proposed.
5. **Two candidates for one row,** or a first payment to a new payee over the yearly 1099 threshold, becomes a question on the row (frame 1). The agent writes the question's words. App code decides that it is a question.
6. **For a CSV** the agent maps the columns once for each account (`books_set_csv_columns`), and app code reads every later file for that account itself.

**Accept and Undo.** Accept changes `proposed` to `accepted` in one write. "Accept all" skips questions. Undo is offered until the next accept or the next statement and restores from `book_changes`.

**Taint.** Statement text is untrusted content, so a turn that read one is tainted (§4.6.3). Proposing is a create and is allowed in a tainted turn. Editing or removing an accepted entry is a change to existing data and is refused in a tainted turn, as `edit_note` is. The agent then tells the user to do it on the row or to ask again in a new message.

## 43.14 The month check

Run by app code after every accept and every statement. No model is involved.

- **Agrees:** the accepted entries for the account through the statement's end date equal its closing balance. The statement is marked as matching and the footer line updates.
- **Off:** the panel (frame 20) shows the difference and the first cause found, in this order: a statement row with that exact amount that is not in the books; an accepted entry in the period that is not on the statement; two entries with the same date, amount, and payee; an amount entered with the wrong sign (the difference is twice an entry); two digits swapped (the difference divides by nine and an entry differs from a statement row by exactly it). If none fits, the panel shows the difference and "Show me the rows."
- **A CSV with no balances:** the agent asks the user for the ending balance in the chat.

## 43.15 Invoices, bills, checks, and documents

- **Invoice numbers** count up from the highest in use. Sending or downloading writes the entry in §43.12 and files the PDF.
- **Send goes through the agent.** Pressing Send posts a prepared message into the open Books session, and the agent sends it with a connection tool under the existing §41.7 gates. No new rule is added to §41. The button shows only when a connection with a tool labelled `acts` whose name or description says it sends mail is connected. **Not verified: whether Gmail's send tool takes an attachment. If it does not, Send is hidden and Download PDF is the path.**
- **Download PDF** is always there.
- **Bills** live in `book_bills`. A repeating bill makes its next one when the current one is paid.
- **Checks.** App code lays out the payee, date, amount in numbers and words, and memo at positions for one of three paper layouts (check on top, in the middle, or three to a page), each with a nudge in fractions of an inch saved for the printer. Nothing from the bank is stored or printed. Printing writes the check number onto the entry.
- **Documents** (invoice, pay stub, check, every report, and the pack) are PDFs made by app code. **New dependencies:** a PDF writer and a spreadsheet writer. Neither is in `Cargo.toml` today. The scope for the first document picks them.

## 43.16 Payroll: the calculation

All of it is app code. The agent never does this arithmetic. Every amount is rounded to the cent, half up, at the step shown.

**What counts as wages for each tax**

| | Income tax | Social Security and Medicare | Federal unemployment |
| --- | --- | --- | --- |
| Regular pay | Yes | Yes | Yes |
| Employee 401(k) deferral, traditional | No | Yes | Yes |
| Employee 401(k) deferral, Roth | Yes | Yes | Yes |
| Company 401(k) match | No | No | No |
| Health premiums for an S corp owner of more than 2% | Yes | No | No |

Sources: IRS Publication 15 (2027), section 15, and the IRS page "S Corporation Compensation and Medical Insurance Issues." Two limits on this table. The health premium row holds only when the premiums are paid under a plan that covers employees or a class of them, which is the IRS's condition; Books asks the owner once and, if the answer is no, counts the premiums for all three taxes. The Roth row is the general IRS rule and was not read in these sources.

**Federal income tax** follows Worksheet 1A of IRS Publication 15-T, for a Form W-4 from 2020 or later:

1. Wages for income tax this run, times the pay periods in a year (52, 26, 24, or 12).
2. Add the W-4's Step 4(a). Subtract Step 4(b). Subtract the yearly fixed amount, which is zero when the Step 2 box is ticked. Not below zero.
3. Find the row in that year's annual table for the filing status (the Step 2 table when the box is ticked). Tax is the row's base plus its rate times the amount over the row's floor.
4. Divide by the pay periods.
5. Subtract the W-4's Step 3 amount divided by the pay periods. Not below zero.
6. Add the W-4's Step 4(c). Round.

An employee with no W-4 is treated as single with nothing else entered, as Publication 15 section 9 says. An employee marked exempt has none withheld.

**Social Security:** 6.2% of wages for it, from the employee and again from the company, until the employee's wages for the year reach that year's limit. **Medicare:** 1.45% from each, with no limit. **Additional Medicare:** 0.9% from the employee only, on wages over $200,000 in the year. **Federal unemployment:** from the company only, on the first $7,000 for each employee, at 6.0% less the state credit (0.6% with the full credit). **State unemployment:** the user's own rate from their state's notice, on wages up to the state's limit.

**State income tax.** Ruled by Matt, Dec 27, 2026: every state must work. Nine states do not tax wages and need nothing. For the other 41 and D.C., a state's method is a **recipe**: an ordered list of steps, kept as data beside that state's yearly numbers, built only from the fifteen operations listed in `books-state-withholding-survey.md`. App code runs the recipe. The agent writes it from the state's official withholding guide and never does the arithmetic.

- **Checked Dec 27, 2026:** the federal payroll office's restatement of each state's formula was read at one-sentence detail. Every one read fits those operations. The survey lists each state, how it was read, and what was not checked.
- **Inputs a recipe may use:** the wages for the run, the pay periods, the fields of the state's own form (or of the federal W-4 where the state uses it), and the federal income tax worked out for the same run, which three states subtract.
- **The guard.** A recipe cannot be confirmed until app code has reproduced figures it did not come from. In order of preference: the worked examples in the state's guide; rows of the state's own wage bracket tables, within one dollar; or the same test wages run through a second recipe written from the federal payroll office's page for that state, to the cent. A state where none of these passes is refused with "Books cannot confirm <state>'s withholding yet," and payroll will not run for an employee there.
- **The test set** for the build is every one of the 42, each with at least one guard passing, before payroll is released. A state that cannot pass is listed as not supported before anyone pays. Where that list shows is not ruled.
- **Local taxes.** Ruled by Matt, Dec 27, 2026: the user types them. On an employee (frame 36), the user adds a local tax by name, rate, and who it is paid to. Books withholds it each run, tracks it, and shows it in Due as its own line. Books does not work out which local tax applies from an address, and says so beside the field. A county tax that is part of the state's own formula (Maryland) is in the state recipe instead.
- **Not in the first version:** state disability insurance and paid family leave. For an employee in a state that has one, the pay run names what Books is not working out. State unemployment tax is in, as a rate and a limit.
- **Not verified:** each state's own guide, and which guard each state can use. Florida has no state income tax, so Matt's live test does not exercise any recipe.

**The insurance-only run** adds each owner's premiums to wages for income tax only. Net pay is zero, and by default nothing is withheld on it. **Not verified with an accountant: whether extra income tax should be withheld for it from a regular run. The run says so on screen.**

**Worked examples** (2027 federal tables, twice-a-month pay; the tests must reproduce every figure):

| | A: salaried, married filing jointly | B: hourly, single |
| --- | --- | --- |
| Gross | $3,240.00 | 64 hours at $28.00 = $1,792.00 |
| 401(k), traditional | $750.00 | none |
| Wages for income tax | $2,490.00 | $1,792.00 |
| Times 24 | $59,760.00 | $43,008.00 |
| Less the fixed amount | $12,900 leaves $46,860.00 | $8,600 leaves $34,408.00 |
| Table row | $2,560.00 plus 12% over $45,900 | $1,280.00 plus 12% over $20,800 |
| Tax for the year | $2,675.20 | $2,912.96 |
| Divided by 24 | $111.4667 | $121.3733 |
| Less Step 3 ($2,200 for A) over 24 | $91.6667 | $0 |
| **Federal income tax withheld** | **$19.80** | **$121.37** |
| Social Security, each side | $200.88 | $111.10 |
| Medicare, each side | $46.98 | $25.98 |
| **Net pay** | **$2,222.34** | **$1,533.55** |

Edge cases with fixed answers: A with the Step 2 box ticked withholds $113.47. A with no Step 3 amount withholds $111.47. An employee at $190,000 for the year paid $5,000 has Social Security of $142.60 with a $192,300 limit. An employee at $198,000 paid $5,000 has Additional Medicare of $27.00. An employee at $6,500 paid $1,792.00 has federal unemployment of $3.00 at 0.6%.

The payroll frames show example A's figures. They are dated December 2026 but use the 2027 tables. Other amounts in the frames are example data (the ledger rows labelled "Payroll, net pay" show gross pay).

## 43.17 Yearly numbers and the December check

**What is kept as data, by year:** the six annual withholding tables; the fixed amounts in step 2; the Step 3 amount for a child and for another dependent; the Social Security rate and limit; the Medicare rates and the Additional Medicare threshold; the federal unemployment rate, limit, and each state's credit; the 401(k) limits; the 1099 threshold ($2,000 for 2026, and adjusted yearly after); the flat rate for bonuses; and the federal holidays. For a state: its unemployment limit, and its income tax recipe and tables (§43.16).

**How a year arrives**

1. The agent reads the official pages with `web_fetch` and calls `books_propose_yearly_numbers` with the data and each page's address. Federal data is accepted only from `irs.gov` and `ssa.gov`. A state page is whichever address the user gave or approved.
2. **App code checks it before the user sees it:** every table starts at zero, has no gaps, and each row's base equals the row before's base plus its rate times its width; rates rise; no figure moved by more than 25% from last year's without a note.
3. **The method guard.** The agent also reads ten rows from the IRS's own wage bracket tables in the same publication. App code works out withholding for each row's wage with Books' own steps. If any differs from the IRS's figure by more than one dollar, the proposal is marked "The IRS's instructions for <year> do not match how Books calculates. Books needs an update before it can use them," and it cannot be confirmed. **Not verified: that the wage bracket tables always sit within one dollar of the worksheet. The scope for this piece must test it on the 2026 and 2027 publications first, and choose another guard if it fails.**
4. The user sees a worked paycheck for one of their own employees and confirms (frame 14). Only then is the row `in_use`.

**The December check is a job.** When a set of books gets its first employee, Books creates one recurring job (§36.3), due December 1 each year, in that set of books. It runs with the agent of the most recent Books session there. Its brief tells it to read only the official pages and to call only the propose tool, and in that job no tool that reads the books is offered. A missed run is caught up once at the next launch by the existing rule (§36.3.5). "Check now" on the Tax rates page runs it early.

**A pay run dated in a year with no confirmed numbers is refused,** with a line that opens the Tax rates page.

## 43.18 Deposits, forms, and Due

- **Schedule.** Monthly when the four quarters of Form 941 tax in the lookback period (July 1 two years back to June 30 last year) total $50,000 or less, and always monthly in a first year. Otherwise semiweekly. Books works the lookback from its own pay runs and asks for the total when it does not have those quarters.
- **Monthly:** every payday in a month is deposited by the 15th of the next. **Semiweekly:** a Wednesday, Thursday, or Friday payday by the next Wednesday, and any other by the next Friday. A date on a weekend or a federal holiday moves to the next business day.
- **Under $2,500 for the quarter:** Due says it may be paid with the quarter's form instead.
- **$100,000 or more owed on one day:** Due shows a warning that it is due the next business day and that the schedule becomes semiweekly.
- **Federal unemployment:** carried quarter to quarter until it passes $500, then due by the last day of the next month.
- **How to send.** Federal deposits must be sent electronically (EFTPS, IRS Direct Pay, or the IRS business tax account), so no check is printed for one. Due shows the amount owed and a link that opens the IRS's own payment page in the browser, beside "Mark sent." The address is checked against irs.gov when this piece is built.
- **Forms.** Books lays out the numbers for Form 941 each quarter, Form 940 each year, a W-2 for each employee with the W-3 totals, the state's quarterly report, and a 1099-NEC for each contractor at or over the yearly threshold. Each is a worksheet with the form's own line numbers and no ID number. Books files nothing. Due dates use the business-day rule (the forms for 2026 are due February 1, 2027). **Not verified: the line numbers of the 2027 forms. The scope reads the current form instructions.**
- **Due is worked out when it is opened,** from bills, unpaid and late invoices, deposits, forms, year-end steps, yearly numbers waiting for an OK, and unsorted files. Only the user's marks are stored. Items due within seven days also raise a Pane notification once.
- **Estimated income tax** for owners is shown as dated reminders. An amount appears only if the user sets a share of profit to set aside, and it is labelled an estimate.

## 43.19 Year end

- **The checklist** (frame 18) is built from the kind of books. Every kind: match every account through December, review contractor totals, build the pack, book the accountant's adjusting entries, and lock the year. S corp adds: total owner health insurance, run the insurance-only payroll, and check 401(k) deferrals against the year's limit.
- **The pack** (frame 19): profit and loss, balance sheet, trial balance, and general ledger as PDF and spreadsheet; each account's month checks with its statements; unpaid invoices and bills by age; payroll summary and form worksheets; contractor totals; owner health and 401(k) totals; and loan payments split into interest and principal.
- **Locking** writes `book_year_locks`. Unlocking asks for a typed confirmation.

## 43.20 ID numbers

Books stores none. Books files nothing, so the user types the EIN and any Social Security number on the IRS and Social Security sites, where the real forms are. Form worksheets, pay stubs, invoices, and screens carry no ID number. The secrets store (§41) is not changed. The one rule left is the blanking in §43.10.

## 43.21 Agent tools

Offered only as §43.9 says. Read tools: `books_get_summary`, `books_list_entries`, `books_get_report`, `books_list_people`, `books_list_due`, and `books_read_file` (returns text with ID numbers blanked, §43.10). Tools that propose, allowed in a tainted turn: `books_propose_statement`, `books_propose_entry`, `books_propose_bill`, `books_propose_invoice`, `books_propose_person`, `books_propose_rule`, `books_propose_yearly_numbers`, `books_propose_import`, `books_propose_payout_split`, and `books_set_csv_columns`. Tools that change accepted data, refused in a tainted turn and in any job: `books_edit_entry` and `books_remove_entry`. Navigation: `books_show` (a tab, a month, an entry, or an invoice).

**What only the user can do, with no tool for it:** accept, mark paid or sent or filed, confirm yearly numbers, run a pay run, print a check, lock or unlock a year, and delete a set of books.

## 43.22 Payouts and moving in

- **Payouts.** The user adds the processor's payout report. The agent maps it once for each processor to: payout id, date, gross sales, refunds, fees, tax collected (if the report has it), and net. App code matches each payout to the bank deposit of the same net amount within five days and proposes the split in §43.12. A payout with no report stays one line of income. **Not verified: which Stripe report carries these columns, and whether tax collected is in it at all without Stripe Tax. The scope checks a real report first.**
- **Moving in from QuickBooks Online.** The user adds its spreadsheet exports: the list of accounts, the customer and vendor lists, and the journal. The agent maps them, app code builds the entries as proposed, and the review screen (frame 29) compares each account's balance with the QuickBooks trial balance before anything is accepted. The whole import can be undone until the next statement is added. **Not verified: the exact columns of each export. The scope needs one real set of exports from a made-up company.**

## 43.23 Screens and tests

**Screens.** The frames are the design. Rules for what is not drawn: the other reports use the profit and loss layout; a side list (Reports, Payroll forms, or Settings) becomes a dropdown when the Desk is narrower than 900 pixels (the last small frame); the band's buttons become icons only when the chat is open and the Desk is narrower than 760 pixels; long pages scroll inside the Desk.

**Tests the build must have**

- **The worked company.** One made-up company whose entries are every row of the table in §43.12, with $10,000.00 opening in checking, a $5,000.00 loan, and the pay run from example A. The trial balance must be exactly: Checking 17,030.27; Loan 4,535.80; Opening balance 5,000.00; Income 10,202.00; Sales tax payable 82.30; 401(k) payable 750.00; Payroll taxes payable 515.52; Software 259.99; Loan interest 148.20; Fees 159.30; Wages 3,240.00; Company taxes 247.86. The card and accounts receivable end at zero. Both sides total 21,085.62, and profit on the accrual reading is 6,146.65.
- **Payroll:** every figure in §43.16, and each row of the wages table.
- **State recipes:** each of the 42 with a guard passing; a recipe that uses an operation outside the list is refused; a recipe whose guard fails cannot be confirmed.
- **Statements:** rows that do not add up are caught; the same file twice is refused; overlapping statements make no double entries; each matching rule in §43.13, with a mutation that removes it.
- **Month check:** each cause in §43.14.
- **Privacy:** a Home session and a project session are offered no Books tool; a Books job that checks yearly numbers is offered no tool that reads the books; a W-4 and a W-9 holding made-up numbers reach the model with those numbers blanked, with a mutation that removes the blanking; no string shaped like an ID number appears in any tool result, log line, or chat row.
- **Locked year, zero-sum, and removed-not-deleted,** at the database layer.
- **Subscription:** against a fake Pane API, with no real network: an active Books subscription unlocks; an ended one, a Dev one, and an unknown code are all refused; the request carries the code and nothing else; before the paid-through date nothing needs to be asked; after it, an unreachable Pane API leaves Books locked, and Books unlocks once the API answers with a later date; and a locked Books offers the export only when the computer has books.
- **Matt's live test** uses his own company's statements on his own computer. None of it enters the repository.

## 43.24 Build order

One issue each. A piece marked sensitive touches a path in `scripts/ci-guards/core-paths.sh`. The pull request counts are a guide.

| # | Piece | Pull requests |
| --- | --- | --- |
| 1 | This spec, ADR-0073, and the frames, as a docs PR | 1 |
| 2 | Extension framework: registry, menu icon, the `books` Desk view, and the locked page's shell | 2 |
| 3 | Books as a place: sessions, the tool filter by place, the `Books` root, and the watcher skip (sensitive) | 2 |
| 4 | Tables and the rules in §43.11, with the worked company | 2 |
| 5 | Ledger: the grid, accounts and months, search, new entry, split, edit, remove, and the change history | 3 |
| 6 | Statements: files and names, the propose tool, the arithmetic check, matching, the review group, questions, rules, accept, and undo | 4 |
| 7 | The month check and its panel | 1 |
| 8 | Setup, first run, the switcher, and settings (profile, accounts, categories and rules, people, files, and export everything) | 3 |
| 9 | Blanking ID numbers out of file text before a model sees it | 1 |
| 10 | Documents: the PDF and spreadsheet writers, with the invoice as the first document | 1 |
| 11 | Invoices: the editor, the list, send and download, and deposit matching | 3 |
| 12 | Bills, Due, and notifications | 2 |
| 13 | Check printing | 1 |
| 14 | Reports, and "Send to a Sheet" | 3 |
| 15 | Yearly numbers: the data, propose and confirm, the two guards, the Tax rates page, and the December job | 3 |
| 16 | Payroll: employees and the W-4, the calculation, state recipes and their guard, local taxes the user types, pay runs and stubs, deposits, and form worksheets | 11 |
| 17 | Year end: the checklist, the S corp steps, locking, and the pack | 3 |
| 18 | Payout reports | 2 |
| 19 | Moving in from QuickBooks | 2 |
| 20 | The Books unlock page, with "Export my books", on the shared subscription check (§43.8, #1401) | 1 |
| 21 | Small-screen pass and the journeys | 2 |
| | **In this repository** | **21 issues, about 53 pull requests** |
| | Outside it: the check in `pane-ecom-backend`, and the Books product in Stripe (no code) | 1 issue, not sized |

Pieces 2 to 8 give a set of books Matt can run on his own statements. Payroll needs 15 before 16.

The shared parts of pieces 2, 3, and 20 (#1336, #1392, and #1401) are built for Dev first, and Books uses them later (Matt, Dec 29, 2026).

## 43.25 Not verified

Each is named where it applies: whether Gmail's send tool takes an attachment; each state's own guide and which guard it can use; the insurance-only run's withholding; the wage bracket guard; the 2027 form line numbers; the Stripe report's columns; and the QuickBooks export columns. Also not verified: the Step 3 amounts on the 2027 Form W-4; the Form W-2 due date, which this text takes from the general January 31 rule; the Roth 401(k) row in §43.16; and when a federal unemployment deposit is due, which this text gives as the last day of the month after the quarter. For the subscription (§43.8): that its id is safe to use as a code, how the buyer is shown it, and which Stripe date gives the end of the period that was paid for when a renewal charge fails.

**Sources read on 2026-12-27:** IRS Publication 15 (2027) sections 7, 9, 11, 12, 14, and 15; IRS Publication 15-T (2027) Worksheet 1A and the annual percentage method tables; IRS Topic 757; the IRS page on S corporation compensation and medical insurance; the Social Security Administration's 2027 wage base announcement as reported by The Tax Adviser; the Federal Register notice on the $2,000 reporting threshold; and the USDA National Finance Center's state tax formula pages.
