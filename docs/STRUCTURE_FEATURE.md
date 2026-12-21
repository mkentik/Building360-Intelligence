# Property structure management (Final Beta addition)

Status: implemented and tested in the domain, the web screen and the server guard. Not run on a real device and not used by any real building.
Everything here uses synthetic data. Payments stay sandbox only.

## What it does

* Hierarchy inside one managed property: complex > building > entrance or wing > floor > unit.
  Units are apartments, independent houses, shops, offices, parking spaces, storage units or other. EV charging is a unit feature plus a participation group.
* Nothing is hardcoded. A property can have any number of buildings and units. Each building can have its own mix.
* Every node has an immutable id, name, optional postal address, coordinates (integer micro-degrees), photograph references, equipment, document ids, fund ids, account keys and an optional list of assigned managers.
* Unit changes with an effective date: add (also in bulk), set weights, archive, activate, relocate, merge, split, change service participation, bind a service to a scope.
* A scope is the whole complex, one node (building, entrance, floor), a custom group or one unit. After each applied change the bound services get a new rule version, so future allocations follow the structure.
* Manager rotation (`reconcileSequence`), manager terms, fund contributions and the plan capacity check follow the active units of each month.
* Assemblies freeze their voting weights when they are convened.

## History is never rewritten

* A financial change starts on the 1st of a month, after the last published or closed month. Otherwise it fails (`EFFECTIVE_DATE`, `RETROACTIVE`).
* Unit codes are never reused or deleted. An archived unit keeps its balance and stays payable.
* Merge and split keep the weight totals exactly (`WEIGHT_NOT_CONSERVED`). A change of the total is a separate approved change.
* Published charges, journals, statements and receipts are not touched. The regression test compares January statements, balances and journals before and after split, merge, archive, activate and weight changes.

## Approval and audit

* Before the first period is published, or for a non-financial change (relocate), the change applies at once and is audited.
* After go-live a significant change is pending. A different person with `structure:approve` must approve it. Self approval is refused and audited.
* Server guard (migration `20261222000005_b360_structure.sql`, called from `check_snapshot`): only manager or org admin may change the structure; the unit register and the change list are append-only; significance is decided on the server; direct apply is refused after go-live; the approver must be the signed-in user and different from the proposer; dates must be the 1st of a month after the last published month; new units and weight versions need an applied change; started weight versions and active periods cannot be rewritten.

## Import

CSV (comma, semicolon or tab, with quotes and BOM) and Excel `.xlsx` (read in the browser with a small zip reader, no new dependency). Limits: 2 MB text, 5000 rows, 200 zip entries, 20 MB uncompressed. Cells that start with `=`, `@`, `+` or `-` are refused. The file is checked first and shown as a plan with row errors. A file with errors is not applied. A clean plan is applied as one `addUnits` change, so it needs one approval.

Columns: `building`, `code`, `type`, `w_<name>` (one or more), optional `complex`, `entrance`, `floor`, `owner`, `features`, `street`, `number`, `postal_code`, `city`, `country`, `lat`, `lon`.

## Tests

* `packages/domain/src/structure.test.ts` (19): hierarchy, approval flow, history regression, scopes, votes, rotation, capacity, permissions, manager scope, search.
* `packages/domain/src/structure.acceptance.test.ts` (11): A. multi-building residential complex with different mixes. B. mixed-use complex (shops, offices, parking, storage, EV). C. management company with three properties of different structure. Plus import to applied structure.
* `packages/domain/src/structureImport.test.ts` (3): xlsx reader (deflate and stored).
* `apps/web/src/structure.test.tsx` (5): screen, wizard, second-person approval, Greek labels, axe on every sub-view, keyboard.
* `supabase/tests/40_structure.sql` (21): server guard on real PostgreSQL 16 with the auth shim.
* `apps/web/src/staging.live.test.ts`: one more test against the real staging project (treasurer refused, self approval refused, direct change after go-live refused, unit removal refused, org admin approval accepted). Result: 12 of 12 passed.

## Limits (honest list)

* One managed property is one ledger. "Management company, portfolio, complex" above that level is the organisation plus the portfolio object. A Company admin screen and a Platform screen now exist (see "Enterprise completion" below), but they run in the demo store only. The production store has no portfolio object, so those screens are not shown there. The server has the RPCs `create_building` and `update_building_identity`. Platform operator actions (create company, suspend) are not server RPCs.
* The server recomputes charges only for `single` equal or weighted rules. For mixed, fixed plus remainder, explicit, measured and manager-exempt rules it checks conservation (the charges of each expense add up to the expense) and unit and period membership, but it does not recompute each share. A manager can still send a split that is conserved but not the one the rule gives for those rule types. The append-only checks and the audit limit the damage.
* Photographs are stored as references only. Image files are not stored.
* Manager exemption terms that mention an archived unit are flagged in the impact notes, not rewritten.
* A future-dated relocation is not copied into the older `BuildingConfig` unit profiles.
* Ownership and occupancy for new, merged or split units are entered in the same form (owners with shares, evidence, optional tenant). The domain refuses the change with ONBOARDING_REQUIRED if they are missing. Tenant onboarding is limited to one tenant per unit in the form.
* Equipment, meters and maintenance contracts exist per node as lists and in the existing modules. The wizard screen does not edit them yet.
* The wizard and import ran in jsdom and against the staging server through the domain. They were not run in a real browser in this change.

## Real-browser check
`scripts/structure-browser-e2e.cjs` (Chromium, 390 px phone and 1440 px desktop) signs in as the demo manager, opens the Structure tab, adds a building in the wizard, opens the import tab, and checks keyboard focus, horizontal overflow and console errors. Result: 12 of 12 checks passed (`docs/STRUCTURE_BROWSER_RESULTS.json`, screenshots in `docs/screenshots/structure/`). It covers one happy path only. It does not cover Greek labels, the approval flow or xlsx upload in a browser. Those are covered by the jsdom UI tests.

## Enterprise completion (order after Final Beta structure)

What was added, with its status:

* Mandatory identity. An active building needs a name and a postal address (street, number, postal code, city, country code). Coordinates are optional and must come as a pair. The domain (`cleanAddress`, `identityGaps`), the import, the wizard, the Company admin screen and the database (`buildings_guard` trigger, `create_building`, `update_building_identity`) all refuse a building without it. A building id and its organisation cannot change. Status: implemented and tested (domain, jsdom, PostgreSQL 16, staging).
* Independent accounting. Each building is its own Book: own ledger, own reserve fund, own access list and own audit trail. `fundsByBuilding` reads them side by side without merging them. A test creates a second building and checks that its ledger stays empty and unchanged when the first one posts.
* Complex shared expenses without double counting. A complex defines a shared service. One shared expense is split once across the member buildings by the complex rule (integer minor units, largest remainder, dated rule) and one posting goes to each building. A repeat with the same idempotency key is refused. `reconcileComplex` proves that the building parts add up to the total. Example in the tests: 130 001 cents split 52 000 / 26 000 / 52 001 over weights 600 / 300 / 600.
* Server-side validation. Migration 6 (`20261222000006_b360_enterprise.sql`) adds `check_identity`, `check_financials`, `allocate_minor`. The server refuses forged charges for `single` rules, broken conservation, non-integer cents, rewritten published expenses, edited periods, payments, receipts or reversals, and payments that do not balance. Limit: see the second bullet in the limits list.
* Platform and company administration. `PlatformAdmin` (domain) and the Platform screen show companies as counts only (no residents, no debts), create a company, and suspend or reactivate it with a required reason. A suspended company cannot create buildings. The Company admin screen shows identity gaps, creates buildings, creates complexes, defines shared services, records shared expenses and shows funds by building. Separation of duties stays: an organisation admin cannot record expenses, a manager can.
* Onboarding. Adding, merging or splitting units takes owners (name and share as a fraction, with evidence) and an optional tenant in one step. Ownership shares must add to 1. Closing a unit ends its occupancy records from the effective date. History before that date does not change.

Tests added: `enterprise.test.ts` (13), `onboarding.test.ts` (6), `enterprise.test.tsx` (12, includes axe in English and Greek and keyboard use), `supabase/tests/50_enterprise.sql`, and two live tests in `staging.live.test.ts` (a forged charge is refused with HISTORY_REWRITTEN on the real staging project).
