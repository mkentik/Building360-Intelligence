# Order 4: competitive UX and finance master prompt (status report)

This is a release candidate for review. It is not a production-readiness claim. All data is synthetic. No paid service, store release or live payment was used.

## Done and tested
| Area | What works | Evidence |
|---|---|---|
| Setup wizard | Quick and advanced mode, unit preview, encrypted draft on the device, one creation per press, look-alike Greek and Latin codes refused as duplicates | `wizard.test.ts`, `order5.test.tsx`, browser script (creates a building with 8 houses) |
| Setup guide | Owners, opening balances, services with a trial month, manager, bank account, reserve plan, finish check. The trial writes nothing | `onboarding.test.ts`, `order5.test.tsx`, browser script |
| Bank account on bills | IBAN checksum only (it does not prove ownership). A change needs a second person | `90_reconcile.sql`, `80_treasury.sql`, live staging test |
| Payments screen | Cash position, supplier payments, manager advances and repayment, approvals, history, server ledger check | `order5.test.tsx`, live staging test (book and RPC level) |
| Approvals | Threshold, second person, author cannot approve. The server refuses a typed colleague name (`ACTOR_MISMATCH`) | `80_treasury.sql`, live staging test |
| Split invoice | Parts must equal the total | `batch4.test.ts`, `order5.test.tsx` |
| Contracts | Price rise, scope checklist, warranty, termination with evidence | `batch4.test.ts`, `order5.test.tsx` |
| Incidents | Response state, repeats, reporter confirms or reopens | `batch4.test.ts`, `order5.test.tsx` |
| Server reconciliation | The server recomputes balances on every save and refuses `LEDGER_MISMATCH`. `reconcile_book` reports differences to management roles only | `90_reconcile.sql`, `serverReconcile.test.ts`, live staging test |
| Phone layout | Five groups at the bottom, screens of the group at the top, account controls in one panel | `order5.test.tsx`, `ORDER5_BROWSER_RESULTS.json` |

## Defects found and fixed in this pass
- Recurring drafts had no author, so separation of duties could not be checked.
- A reopened incident still showed its resolution target as met.
- The database check accepted an approval with a missing amount, and allowed removing the threshold in the same save as publishing. Both were closed before the migration reached staging.
- At 320 to 390 px: the payments summary and a long Greek status made the page scroll sideways. Thirteen or more tabs did not fit in the bottom bar. The header controls hid the page title.
- Three moderate advisories in a build-time package (`glob`, `minimatch` through `workbox-build`). An override in `pnpm-workspace.yaml` removes them. `pnpm audit` reports none.

## Decisions
- Phone navigation uses five groups. Reason: a manager has more than 13 screens, and no phone width shows them in one bar.
- The approval rule on the server uses the lower of the old and the new threshold in one save.
- Unit drafts stay on one device. Later setup stages read saved records and resume on any device.
- Pricing stays a proposal in `business/PRICING.md` and `business/UNIT_ECONOMICS.csv`. The owner has not approved it. Cost of this pass: EUR 0 (staging on the Supabase Free Tier, public repository Actions).

## Migration report
`20261222000009_b360_treasury.sql` adds functions only. It changes no table and no stored row. It is applied to the staging project. The function bodies on staging were compared with the file by hash and were equal. No production project exists.

## Open
- Invitations are not part of the setup guide. They stay on the administration screen.
- A resident cannot report "I paid" for confirmation. The bank account line is not on production resident statements.
- Recurring drafts created before this version have no author.
- Incident targets are fixed in the code. No timers or notifications run.
- The new screens ran in a real browser with the demo build only. The production build was tested on staging through its store and RPC layer.
- No physical phone, tablet, Mac or Windows computer was used. Browser sizes are emulated in Chromium. Safari and Firefox were not tested.
- Leaked-password protection is off on the staging project.
- Subscriptions and payments stay sandbox. AI stays simulated.
- Features that depend on vendors or hardware stay Blocked or Not implemented. See `FEATURE_COVERAGE_RC3.md`.
