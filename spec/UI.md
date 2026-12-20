# UI specification
Original design, clean neutral slate with teal accent, readable Greek typography, high contrast, no imitation of competitors. Simple mode for residents/volunteer managers; professional workspace for firms. Navigation by role, optional features only when active.
| Screen | Job | Key interactions |
|---|---|---|
| Setup | Configure complex | hierarchy, custom facilities, occupancy, import, effective rules; validate before finish |
| Home | What needs action | balances (restricted vs operating), due payments, next manager, service deadlines; filter building |
| Services/rules | Define expenses | service editor, participation, calculation method, exemptions, snapshots, rule simulation and approval |
| Billing | Publish a correct period | draft, evidence, exact reconciliation, per-unit preview, authorization, publish, printable PDF |
| Resident | Understand own balance | line explanation, pay/record status, proof download, chat, request; no other residents' debts |
| Funds/projects | Fund future work | goal and collected amount, budget vs actual, debt and contribution simulation |
| Governance | Manage transitions | active term, timeline, exception request workflow, evidence, handover checklist |
| Messages/documents | Contact & evidence | scope selector, attachments, audit, announcement acknowledgement |
| Maintenance & procurement | Schedule jobs/compare quotes | QR assets, tasks due, compare comparable bids, approval and actual savings |
| Organization and settings | Secure administration | portfolio, staff permissions, audit/export, billing quota, locale and access |
Every screen: skeleton/loading, informative empty state with next action, recoverable validation errors, offline cue, permission denied, no fake data in production; visible dates and currency; confirmation for irreversible actions. Desktop left sidebar + table, tablet landscape master-detail, phone bottom nav (Home, Bills, Community, More), touch >=44px target and keyboard focus; responsive tables use line cards, no horizontal overflow for core actions. Accessibility target WCAG 2.2 AA, screen reader and 200% zoom checks. Confirm with actual users; design prototypes not implemented.
