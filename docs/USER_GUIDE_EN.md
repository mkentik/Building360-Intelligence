# User guide (English): Building360 Intelligence V4.0 RC1 demo

This is a demo with invented data. Do not enter real names, phone numbers, bank details or debts.

## 1. First screen

At the top you see these controls:

- **Language**: Ελληνικά or English. On a Greek device the app opens in Greek.
- **Demo workspace**: 8-house complex, Apartment building, or Management company.
- **Building**: shown when a workspace has more than one building.
- **Demo persona (not a login)**: switch between roles to see what each role can see. This is not a sign-in.
- **Theme**: Light, Dark or System. **Mode**: Simple (fewer options) or Professional (all options).

Navigation: on a phone the tabs are at the bottom and scroll sideways. On a tablet or computer they are in a side bar. Tabs for modules that are off in a building are hidden. The Home screen lists them and says where to turn them on.

## 2. Roles

Manager, Deputy manager, Treasurer, Auditor, Owner, Tenant, Contractor, Committee voter, Organisation admin, Platform operator. Each role sees only what its permissions allow. An owner or tenant sees only their own unit. Nobody sees another resident's debt.

## 3. Everyday tasks

**See what I owe (owner or tenant).** Home shows your balance. Bills lists each monthly statement with the lines that make it up.

**Publish a month (manager).** Bills > preview the month > Publish month. A published month is locked. Corrections are reversals, never edits.

**Record a payment (manager or treasurer).** Bills > Record payment. Choose the unit and amount. Partial payments are allowed. The app issues a receipt. A receipt is a demo acknowledgment, not a legal fiscal document.

**Pay online (sandbox).** Reports > Create payment request. The app creates an RF reference and a sandbox payment. No money moves. Status changes come from a simulated provider and are marked as such.

**Reserves.** Reserves shows each fund, its target, a forecast and the cash position. Transfers between funds need a second person to approve.

**Assemblies and votes.** Assemblies: create a meeting, add agenda items, record votes, sign the minutes.

**Manager rotation.** Manager rotation shows who is next. A date alone never grants authority. The new manager needs an appointment and a completed handover checklist. "Complete transfer" refuses if a step is missing.

**Maintenance.** Create a work order. A contractor can mark it done only with evidence (for example a photo record). The manager then verifies it.

**Quotes.** Create a request for quotes, enter received quotes by hand, compare them. The person who prepares the comparison cannot approve the award alone. The app never contacts suppliers and never invents quotes or prices.

**Community.** Conversations and announcements. If you go offline, your draft stays on the device and sending is disabled until you are back online.

**Energy.** Meter readings and device data from simulated input. There is no real Home Assistant or MQTT connection.

**Insights.** Rule-based checks and suggestions. Anything marked "Simulated" is a mock and must not be used for decisions. The app never uses AI for amounts, payments or permissions.

**Documents.** Store and find building documents (demo records).

**Portfolio (management company).** All buildings with their key figures.

## 4. More

Building configuration (units, services, which modules are on), plan, "Security and data" (create and verify a signed backup, export my data as JSON, plan data erasure), ledger and audit history, status. Password hashing, two-step codes and sessions exist in the core and its tests, but RC1 has no sign-in screen. "Reset demo data" is under Status.

## 5. Keyboard

Tab and Shift+Tab move between controls. Enter or Space activate buttons. Focus is always visible. There is no "Skip to content" link yet (listed in known issues).

## 6. Limits of this demo

No real sign-in, no server, data only in this browser, no real payments, no AI service. See `docs/KNOWN_ISSUES_RC1.md`.
