# P0 report: inspection, conflicts, assumptions, evidence

Status: **DEMO ONLY.** Synthetic data. No service provisioned, no migration run, no email sent, no supplier contacted, no paid API used, no plan upgraded.

**Updated for P1a.** Sections 1 to 7 are the P0 findings as written at P0. Section 8 records how each conflict and question was resolved after the owner's decisions. Current feature status: 432 rows kept, 38 `Implemented (P1a demo)`, 24 `Partial (P1a demo)`, 370 `Planned`, each with test evidence in the register's new `Evidence` column. P1a results: `docs/P1A_EVIDENCE.txt`.

Exact command output: `docs/P0_EVIDENCE.txt`. Plan: `docs/IMPLEMENTATION_PLAN.md`.

## 1. What was in the repository

Only `README.md` (one title line) and `Building360_Intelligence_Master_Development_Pack_V4.0.zip`. The pack README says to upload the folder contents, not the ZIP. P0 extracted the pack to the repository root. The ZIP is still in place and duplicates the extracted files. Removing it needs your decision (question 4).

## 2. Verified results

| Check | Result |
|---|---|
| Python reference tests, `python3 -m unittest discover -s tests -v` | 26 run, 26 OK, exit 0. Same 26 tests and result as `tests/REFERENCE_TEST_RESULTS.txt`. |
| Feature register | 432 rows, 432 unique IDs, 54 modules x 8. Phases: P1 208, P2 120, P3 56, P4 48. P1 = modules 01 to 25 and 53, which matches `PRODUCT.md`. |
| Pricing and unit economics | All 6 rows of `UNIT_ECONOMICS.csv` and the 9.99 example in `PRICING.md` recompute correctly (net = gross / 1.24, contribution as listed). |
| 8-house fee | Python reference: U1 0, U2 858, U3 to U8 857 each, total 6000. Matches `FINANCE.md`. |
| Web gates, Node 22.23.5 and 24.24.0 | `pnpm run check` exit 0 on both: env check OK, lint clean, typecheck clean, 7 + 18 tests pass, build OK, 7 files precached. |
| Dependency audit | `pnpm audit --audit-level=high` exit 0. 4 moderate advisories, all in build-time `workbox-build > glob / minimatch`. `pnpm audit --prod` exit 0. |
| Gates fail when they should | Float rounding in app code, an `<img>` without `alt`, a leaked secret or `VITE_` secret in an env file, and a type error each made the matching gate exit 1 (run manually, outputs not kept in the evidence file). |

## 3. Conflicts and gaps found in the pack

1. **P1 size.** `PRODUCT.md` says "not 400 features", the register lists 208 P1 entries. The plan treats P1 as slices (plan section 4), not as 208 deliverables.
2. **No per-feature acceptance criteria.** All 432 `Acceptance baseline` values are the same sentence. Each slice needs written criteria before work starts.
3. **Roles.** `PRODUCT.md` lists platform ops, org admin, manager, deputy, treasurer, approved auditor, owner, tenant, contractor, committee/voter. `SCHEMA_DRAFT.sql` `memberships.role` allows only manager, deputy, owner, tenant, auditor, contractor. Missing: org admin, treasurer, committee/voter, platform ops.
4. **Schema is a sketch.** Its own TODO lists release blockers (building-consistency FKs, non-overlapping date ranges, receipts, exceptions, handover, funds contributions, immutability guards, RLS policies). `manager_terms.status` has no constraint and `ends` is NOT NULL, which does not fit permanent tenure. The SQL was not run in P0.
5. **Zero-amount charges.** `FINANCE.md` says positive charges. The schema allows `amount_minor >= 0` and the exempt manager's share is 0. Decision needed: store a zero row or omit it (question 2).
6. **Reserve rounding.** `FINANCE.md` says "final true-up". `reference/engine.py` and its test give `funding_schedule(100, 0, 3) = [34, 33, 33]`, so the extra cent lands in the first month. Decision needed (question 1).
7. **Per-home average.** `FINANCE.md` shows 46.875 EUR per home. That is not a cent amount. Real allocation must be whole cents.
8. **Reference engine gaps.** No mid-month proration (spec says test separately), no reversal, idempotency, effective-dated rules, currency check or denominator policy. `journal_balanced` checks one journal's sums only. `next_candidate` returns `None` when the only unskipped candidate is the current manager.
9. **Integer type.** `AGENTS.md` and `FINANCE.md` allow BigInt or a validated safe integer. Python integers have no limit, so the reference cannot show that `cents * weight` can pass 2^53 in JavaScript. Plan: validated safe integers at boundaries, BigInt inside allocation.
10. **CSV encoding.** `FEATURE_REGISTER.csv` and `UNIT_ECONOMICS.csv` start with a UTF-8 byte order mark. Any importer must strip it.
11. **Test location.** The Python tests only work from the repository root. From `tests/` they fail (checked).
12. **Dependency conflicts.** Latest TypeScript 7.1.2 and ESLint 10.17.0 are not usable with typescript-eslint 8.76.0 and eslint-plugin-jsx-a11y 6.10.2. Pinned TypeScript 6.0.3 and ESLint 9.39.5. npm marks ESLint 9.39.5 deprecated.

## 4. Assumptions (change any of them by telling me)

- Greek is the default UI language, English is available, EUR, `Europe/Athens` (from `PRODUCT.md`).
- Architecture stays as in `ARCHITECTURE.md` (Cloudflare + Supabase). Nothing is provisioned.
- P1a persistence is local only until you authorize a private test project.
- Packages other than `web` and `mock-data` are created when first needed.
- Golden values in `packages/mock-data` come from running the Python reference. The web app displays them and labels them as reference values. The app calculates nothing yet.

## 5. Decisions I need from you (questions)

1. Reserve rounding: keep the reference behavior (extra cents in the first months) or follow the spec text (final true-up)?
2. Exempt manager: store a 0-cent charge row, or no row?
3. Add org admin, treasurer, committee/voter and platform ops to the role model in P1a?
4. Remove the ZIP from the repository?
5. Accept TypeScript 6.0.3 and ESLint 9.39.5 for now?
6. Keep P1a local-only (in-memory/IndexedDB) until you authorize a Supabase private test project?

## 6. Limits of verification (what P0 did not prove)

- **Versions** come from npm registry metadata and the nodejs.org release index. I did not read the vendors' documentation pages. The compatibility claims are confirmed only by the gates passing here.
- **GitHub Actions** (`actions/checkout@v4`, `actions/setup-node@v4`) are pinned by major tag, not by commit SHA. This session could not look up other repositories. Pin by SHA after approval. The workflow ran on GitHub for commit `bc8b64d` (pull request 1): Web gates on Node 22, Web gates on Node 24 and Python reference tests all concluded `success`.
- **Not tested in a real browser:** keyboard, touch target size (44 px is CSS only), 200% zoom, screen reader, WCAG 2.2 AA, the service worker, PWA installability (icon is SVG only), tablet master-detail layout. Only jsdom keyboard and role tests exist.
- **`main.tsx`** wiring of the fail-closed mode guard is not tested. The guard function is.
- **No external claim was verified:** competitor register, market summary, Greek law references, store fees, GDPR statements. Only internal consistency (counts, arithmetic) was checked.
- **Moderate advisories** in `workbox-build > glob / minimatch` remain (build-time only).
- No usability measurement. The 10 minute and 3 minute targets are untested.

## 7. Feature status

No feature moved from `Planned`. Partial groundwork exists for M24 (secret-safe `.env.example` check), M25 (responsive shell, Greek and English strings) and M01/M02 (8-house fixture data only). None meets its acceptance baseline, so none is marked done.

## 8. Resolution after owner decisions (P1a)

| Item | Resolution | Evidence |
|---|---|---|
| Question 1 / conflict 6, reserve rounding | Final-installment true-up. `funding_schedule(100,0,3) = [33,33,34]`. `FINANCE.md`, `reference/engine.py` and the Python tests updated. TypeScript matches the Python result in 600+ golden cases. | `tests/test_reference.py` (`test_rounding_fund`, `test_fund_true_up_is_last`), `packages/domain/src/allocation.test.ts` |
| Question 2 / conflict 5, zero charges | No zero-value charge and no zero journal line. Statements show EUR 0.00 and the reason. The audit log records each exemption. `FINANCE.md` states this. | `packages/domain/src/book.test.ts`, `apps/web/src/App.test.tsx` |
| Question 3 / conflict 3, roles | All 10 roles implemented with a deny-by-default action matrix, effective-dated memberships and tenant isolation in the domain. `SCHEMA_DRAFT.sql` role check lists all 10 (draft, not run). Limit: enforced in application code, not yet in database RLS. | `book.test.ts` role x action matrix, isolation tests |
| Question 4 / section 1, ZIP | Removed with `git rm` after comparing all 27 files: 24 byte-identical, 3 differ only by P0 edits (`.env.example`, `.gitignore`, README status block). The original stays in git history. | commit "P1a slice 1" |
| Question 5 / conflict 12, dependencies | TypeScript 6.0.3 and ESLint 9.39.5 accepted. Added only `axe-core` 4.14.1 (dev). `pnpm audit --audit-level=high` exit 0. 4 moderate build-time advisories remain. | `docs/P1A_EVIDENCE.txt` |
| Question 6, local only | P1a is local-only: browser localStorage, synthetic data, fixed demo clock, no network calls, no paid service. Data is not encrypted. | `apps/web/src/store.ts` |
| Conflict 1, P1 size | Handled as slices. P1a covers finance only. See the register Evidence column. | register |
| Conflict 2, acceptance criteria | Each marked feature now cites the test that proves it. Rows without a test stay `Planned`. The generic acceptance sentence is unchanged for unmarked rows. | register |
| Conflict 4, schema sketch | Still a sketch. Added the manager_terms and zero-charge notes. Release-blocking TODOs remain. | `architecture/SCHEMA_DRAFT.sql` |
| Conflict 7, 46.875 | `FINANCE.md` now says it is a display figure, never a charge. | `spec/FINANCE.md` |
| Conflict 8, reference gaps | TypeScript domain adds: dated rule versions, term segmentation, mid-period policies (`reject`, `periodStart`, `calendarDays`), reversals, idempotency, stale-preview detection, denominators. The Python reference is still the oracle for allocation, payment and funding only. | `allocation.test.ts`, `book.test.ts` |
| Conflict 9, integer type | Validated safe integers at boundaries, BigInt inside allocation. A test covers a product above 2^53. | `allocation.test.ts` |
| Conflicts 10, 11 | Unchanged. The register CSV keeps its byte order mark and is now rewritten with it. Python tests run from the repository root (CI does). | CI |
| P0 limit: real browser | Chromium checks done for keyboard, 44 px targets, overflow at 390, 820 and 1440 px, Greek rendering, console errors. Still not done: screen reader, 200% zoom, full WCAG audit, PWA install, tablet master-detail. | `docs/P1A_EVIDENCE.txt`, `scripts/browser-verify.cjs` |
| P0 limit: `main.tsx` guard | Unchanged and untested. | - |

### Known gaps after P1a

- No generated PDF. Print to PDF works in a browser. One sample is in `docs/screenshots/statement-u1-el-sample.pdf`. Greek receipts as server-generated PDF are not built (M11-04 is Partial).
- The persona switch is not authentication. Local storage is unencrypted and holds synthetic data only.
- No hash chain on the audit log and journals. Immutability is enforced in memory by frozen objects and verified on load (sequence, balance, duplicate keys). A tampered balanced entry would not be detected.
- No database, RLS, concurrency or migration tests. Concurrency is single-threaded.
- End-to-end browser checks are a manual script, not in CI.
- GitHub Actions are pinned by major tag, not by SHA.
- Domain errors show English messages with a code in both languages.
- Not measured: usability targets (10 and 3 minutes), screen reader, 200% zoom.
- Not built in P1a: community, voting, documents, work orders, owner/tenant charge routing, plan quotas, meter-based allocation UI.
