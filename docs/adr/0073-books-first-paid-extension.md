# ADR-0073: Books is the first paid extension: compiled in, readable code, one key for one computer, and no money moved

**Status:** Proposed (Matt, 2026-12-27)
**Date:** 2026-12-27
**Author:** Matt Carano (decisions)
**Supersedes:** None
**Related:** ADR-0064 (web tools, taint), ADR-0068 (Pane runtime), ADR-0071 (MCP client and secrets store), ADR-0072 (one chat, one Desk), §43 (`docs/spec/books.md`), §23.4 (`docs/spec/future.md`, extension marketplace)

## Context

Matt wants Pane to earn money from paid extensions: a view chosen from the left menu, plus capabilities for the agent. The first is bookkeeping, tracked in #1134 under the milestone "Quickbooks Killer." He runs an S corp with two owner employees and wants to stop paying a service for bookkeeping and payroll: "I want to stop running payroll through a service, that's the point."

No extension framework exists in Pane. ADR-0072 named the ledger as a future Desk view and left the mechanism open. The earlier paid tier needed accounts, sign-in, and an email check, and Matt found it slow to build and cumbersome to use.

Books handles money and tax. A wrong figure can cost the user a penalty, and the user's statements pass through whichever model the agent uses. So the decisions below lean toward code the user can read, arithmetic done by app code, and nothing that acts without the user.

If we did not decide: each extension would invent its own way to appear, get paid for, and reach an agent, and Books would be designed around whichever was built first.

## Decision

1. **Books is built first and carries the extension framework.** An extension is compiled into Pane: an id, a name, a left-menu icon, one Desk view, a family of agent tools, and an unlock check, listed in one registry. No outside code is loaded and there is no marketplace.
2. **The code is public and readable; using it needs a paid key.** The Books folders carry their own license inside the Apache 2.0 repository. Chosen so a user can check what Books does with their finances. Matt ruled there is no lawyer review of the wording.
3. **$99 once, updates included, 30-day refund.** Stripe checkout from paneapp.ai. No account, no sign-in, and no email check.
4. **One key for one computer, checked offline.** The buyer enters the computer's code at checkout, and the key is signed for it. Pane verifies the signature with a public key and never calls a server. A buyer who changes computers gets a new key from a page, with a yearly cap. The secrets store is not used for this.
5. **Double-entry underneath, a register on top.** The accountant handoff needs books that balance. The user never sees debits and credits.
6. **Statements arrive as CSV or PDF files. There is no bank connection.**
7. **Nothing counts until the user accepts it.** The agent proposes entries in the ledger itself. Only the user accepts, marks paid, runs a pay run, confirms yearly numbers, prints a check, or locks a year. No agent tool does any of these.
8. **App code does the arithmetic.** The agent reads documents and official pages into data. Balances, matching, the month check, withholding, and deposit dates are computed by app code, with a worked company and worked paychecks the tests must reproduce.
9. **Books never moves money and files nothing.** It works out amounts and tracks them. "The user strokes the checks." Books prints onto the user's own pre-printed checks and stores no account or routing number.
10. **Payroll is in the first version,** for salaried and hourly employees, with the numbers for the payroll forms. Every state's income tax must work, through a recipe that app code runs and must reproduce from a second source before the user can confirm it. Local taxes are typed by the user.
11. **Yearly numbers are data, read from official pages, confirmed by the user, and checked again every December by a Pane job.** If a new year's instructions do not match how Books calculates, the table is refused and the fix ships as a Pane update.
12. **Books stores no EIN, tax ID, or Social Security number.** Text from a dropped W-4 or W-9 has those blanked before any model sees it.
13. **Books are private to Books.** A session belongs to Home, one project, or one set of books. Books tools are offered only in a Books session, and other sessions cannot read the books unless the user turns sharing on. This is a named exception to ADR-0072's "any session reads anything."
14. **Books sessions have no crew.** One agent and one model see the books, and the chat names the model.
15. **Local only.** Books tables do not sync. Statement and receipt files are not in Pane's backups; the ledger is.
16. **No reconcile screen.** A month that agrees with its statement is marked as matching. A panel appears only when it is off.

## Consequences

### Positive
- One mechanism for every later extension: registry, menu icon, Desk view, tools by place, and unlock.
- Buying takes one checkout and one paste, with nothing to sign in to and nothing that phones home.
- A user can read the code that touches their money.
- The agent cannot post, pay, file, or change accepted books on its own, and a document it read cannot steer it into doing so.
- Tax arithmetic is testable to the cent, and a changed federal method is caught before it is used.

### Negative
- It is a large build: 21 issues and about 53 pull requests in this repository, plus the checkout page, the new-key page, and the key service outside it.
- No bank connection means the user adds a statement for every account every month.
- The user still files every form and sends every deposit by hand.
- A user with two computers buys twice or moves the key.
- Statement and receipt files are lost with the disk unless the user exports them.

### Risks
- **A wrong withholding figure.** Guards: tables checked for internal consistency, the IRS wage bracket cross-check, a worked paycheck the user confirms, and a refusal to run payroll for a year or state with no confirmed numbers. Whether the wage bracket cross-check always sits within one dollar is not verified.
- **A misread statement.** Guard: opening balance plus rows must equal the closing balance before anything is shown as ready.
- **The state recipes rest on a second-hand survey.** Each state's own guide has not been read, and a state whose guard cannot pass is not supported.
- **The key check can be removed** by anyone who builds from source. The license forbids it. A refunded key keeps working. Accepted.
- **The license wording has had no legal review.**
- **A Books agent can still search the web,** so content it read could steer it to put book data into a search. Same class as the residual in ADR-0071.

## Alternatives Considered

- **A closed-source extension.** Rejected: users would have to trust unseen code with their finances.
- **A subscription.** Matt considered recurring revenue and chose one payment, with no sales tax handling and no account system.
- **Online activation with a seat count.** Rejected: it needs a server the app must reach, and Matt wanted nothing that phones home.
- **Using the secrets store to hold or verify the license.** Rejected: that store hands a value only to the web address it is bound to, so it cannot verify anything offline.
- **A bank connection.** Deferred: it needs an aggregator contract and an online service.
- **Payroll as a report only, with a payroll service doing the work.** Rejected by Matt: replacing the service is the point.
- **Moving money (paying employees and sending deposits).** Rejected: Books tracks, and the user pays.
- **Storing the EIN and Social Security numbers** so forms come out complete. Rejected: Books files nothing, so the user types them where the real forms are.
- **Supporting only states with a federal-shaped method.** Rejected by Matt: every state must work.
- **Working out which local tax applies from an address.** Deferred: thousands of local jurisdictions with no single official list.
- **A reconcile page.** Rejected: the month check runs by itself and speaks only when something is off.
- **Do nothing.** Pane keeps no revenue line from extensions, and the ledger stays an idea in ADR-0072.

## References

- Related issues: #1134
- Spec section: §43 (`docs/spec/books.md`), with `docs/spec/books-state-withholding-survey.md`
- Design: `docs/design/books/books-design.html`
- Related ADRs: ADR-0064, ADR-0068, ADR-0071, ADR-0072
