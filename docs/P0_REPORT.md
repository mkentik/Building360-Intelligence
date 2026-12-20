# P0 report: inspection, conflicts, assumptions, evidence

Status: **DEMO ONLY.** Synthetic data. No service provisioned, no migration run, no email sent, no supplier contacted, no paid API used, no plan upgraded. 0 of 432 features are implemented. All 432 stay `Planned` in `spec/FEATURE_REGISTER.csv`.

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
