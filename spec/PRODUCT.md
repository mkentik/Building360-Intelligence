# Product brief / Προδιαγραφή
Building360 is a configurable management OS for self-managed residential blocks, complexes of independent houses, mixed-use buildings and management firms. Greece first; EU second. Initial persona: volunteer manager of 8 houses, overseas access, may change annually; residents need a clear bill and payment record without complexity. Secondary persona: a firm managing many independent buildings. Role model: platform ops (no tenant finance access by default), org admin, manager, deputy, treasurer, approved auditor, owner, tenant, contractor, committee/voter. Users may hold different roles in different buildings; effective dates, scoped invitations, explicit delegation and revocation.

## P1 paid pilot (not 400 features)
Create building → choose facilities (none required) → add eight units+owners → register dated rules and explicit manager → import opening balances → enter costs/receipts → preview allocations → approve & issue PDF notices → book manual confirmed payments and issue receipt → track reserves and manager rotations → export and hand over.
P1 release subset: modules 01–25 and 53, prioritizing slices in prompts; no automatic bank integrations, third-party search, or IoT until their gates. Chat limited to in-app/text with quotas. Optional facilities hidden from navigation and charge pickers but historical data preserved. Show Greek and English, EUR and local timezone initially; other countries require localization gates.

## Scope and user journeys
- Manager chooses custom categories; category may have one or more services, boundaries, different payers, exclusions, owner-v-tenant policy, rate, recurrence and source decision. Never hard-code lift or central heating. Use dated rules, allow seasonal changes, preview upcoming periods only.
- Residents see own notices, payment receipts and approved shared documents, messages and issue reporting; invite by contact verified with authorization. Never expose named debt balances in general announcements.
- Company chooses portfolio with tenant isolation and separate bank/cash/fund records; staff scopes, independent budgets, bulk preview and explicit approval. Avoid pooled money.
- Contractor sees only assigned request, scope and evidence; no other units or resident details. Supplier outreach needs approval (no auto emails scraping personal contacts).
- Tenant vs owner liability is a user-confirmed policy based on documents, not inferred legal duty. Allow historic splits, joint ownership and changeover notes.
- Rule/automation editor uses allowlisted typed conditions/actions; preview affected units, future changes and conflicts; approvals precede financial changes; no arbitrary code, infinite loops or silent retroactive edits.
- Offline: read cached non-sensitive or explicitly approved encrypted local data; draft capture when disconnected, foreground sync with conflict resolution. No offline posting, payment confirmation, voting or authority change. Clear cache at logout/expiry.
- Every feature in CSV is planned. Definition of done: design, migration+RLS, endpoints, accessible screens with loading/error/empty states, unit/integration/e2e tests, audit and export, docs. Not all details in feature register are final.

## Non-goals
Not a bank, accounting firm, legal adviser, autonomous spending robot or emergency security controller. Do not claim tax-valid receipts, legally binding votes/signatures or prediction accuracy without local validation. Not full property rental management in MVP.
