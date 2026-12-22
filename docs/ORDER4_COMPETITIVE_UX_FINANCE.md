# Order 4: competitive UX and finance master prompt (status)

Only a bounded slice is done. The master prompt is larger than one pass. This file lists what exists, what has tests, and what is still open. Nothing here is a release-readiness claim.

## Done (domain code, unit and acceptance tests; no screens yet)
- Treasury: `paySupplier`, `reimburseManager`. Entering an invoice does not move cash. Cash cannot go below zero. A bank overdraft needs `confirmOverdraft`. A manager advance becomes `payable:manager-advance`. `Funds.position` now returns `managerOwedMinor`, `managerFeePayableMinor`, `projectedLiquidityMinor`. New action `supplier:pay` (manager, treasurer).
- Scenario 6 (EUR 450 unpaid): cash 0, supplier payable 450, resident receivables 450, projected liquidity -450 (shown as a projection, not as cash).
- Scenario 2: EUR 450 equal = 56.25 each; 125 per mille gives the same; EUR 60 fee with A1 exempt = 6 x 8.57 + 1 x 8.58; A1 total 56.25; partial 25.00 leaves 31.25; a repeated payment key creates no second receipt.
- Scenario 7: 100 cents over 3 = 33, 33, 34; EUR 4,800 over 12 months = EUR 400 a month.
- Scenario 8 (partly): recurring template applied twice gives one expense.
- M07-04 split invoice, M07-06 approval threshold with separation of duties, M34-05..08 contract escalator, scope, warranty, termination, M33-05/07/08 incident SLA, resident confirmation, recurrence link.
- Tests: `competitive.acceptance.test.ts` (11), `batch4.test.ts` (9). Domain suite 240 tests pass.

## Not done (open, honest)
- Adaptive setup wizard (Quick versus Company, draft and resume, bulk A1-A8 preview), new screens for all items above, mobile tab layout, split view.
- Payment evidence "reported, not confirmed" state, IBAN change approval, invitations, subscription sandbox, quotas.
- Server side: the new `disbursements` list and approvals travel in the book snapshot. There is no SQL check for them yet (migration 7 recomputes allocation only).
- Browser tests at 320/360/390 px, physical devices, EL and EN guides for the new items.
- Items that need vendors or hardware stay Blocked or Not implemented.
