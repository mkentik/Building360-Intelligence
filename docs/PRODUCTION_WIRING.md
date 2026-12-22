# Production wiring (order 3)

Status: evidence below is from this build. It is not a claim that all 432 features are production quality.

## What now runs on the real Supabase backend
* **Server-authoritative allocation (migration 7).** `b360.alloc_expense` and `b360.period_lines` recompute every charge: equal, weighted, mixed, fixed plus remainder, explicit, measured consumption (`measured:<name>`), exclusions, manager exemptions with `reject`, `periodStart` and `calendarDays` mid-period policies, remainder rotation, `fixedTotal` denominators. `check_financials` compares every unit amount. A different split fails with `FINANCE_MISMATCH`. The EUR 60 manager fee gives U2 8.58 and U3 to U8 8.57 in the reference case.
* **Platform operator (migration 8).** `platform_list_orgs` (counts only), `platform_create_org`, `platform_set_org_status` (reason of at least 5 characters, written to an append-only operator log and the server audit), `platform_log_list`. Operators have no access to ledgers, company lists, balances or residents.
* **Company admin.** `list_company`, `create_building` (address mandatory), `create_complex`, suspension blocks create building, create complex, record shared expense and commit.
* **Shared complex expenses.** `record_shared_expense` computes the shares on the server from the member weights, is idempotent by key and refuses a different amount for a known key. Each building posts only its own exact share into its own ledger (`commit_book` checks it and refuses a second post or a wrong amount). Buildings keep independent ledgers.
* **Web.** `ProdAdminScreen.tsx` (company, platform, admin-only shell for accounts with no building), `productionStore.adminApi()`.

## Evidence
| Area | Test |
| --- | --- |
| Allocation parity | `packages/domain/src/serverParity.test.ts` writes and checks `tests/golden/server-allocation.json` (393 ok cases and 7 refusals); `supabase/tests/60_allocation.sql` runs the same 400 cases in PostgreSQL |
| Admin RPCs | `supabase/tests/70_enterprise_admin.sql` |
| Web | `apps/web/src/prodAdmin.test.tsx` (8 tests, axe, Greek, keyboard) with a fake server that mirrors the SQL |
| Live | `apps/web/src/staging.live.test.ts`, 13 tests on the staging project (Free tier, cost 0), 8 synthetic users, one of them also a platform operator |

## Known limits
* A platform operator row must be inserted by the project owner with SQL. On staging the synthetic `contractor` account has one so the live test can run.
* `platform_create_org` needs an existing account. No invitation emails are sent.
* Shared expense shares use building weights set when the complex is created. Unit level weights across buildings are not used.
* The shared share is posted by a manager through the normal ledger screen path: the screen asks for a service id as text.
* The fake server in `prodAdmin.test.tsx` is a test double. The SQL tests and the live tests are the evidence for server rules.
* Mock payments, simulated AI and no email delivery remain as in earlier builds.
