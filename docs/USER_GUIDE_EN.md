# User guide (English): Building360 Intelligence V4.0 RC2 demo

This is a demo with invented data. Do not enter real names, phone numbers, bank details or debts.

## 0. Sign in

The first screen is the sign-in screen. Enter the user name, the password and, for privileged roles, the six-digit code from an authenticator app. Five wrong attempts lock the account for 15 minutes. After 30 minutes without activity the app signs you out and shows a notice. A session lasts 12 hours at most.

For the demo, each role has an account. The password is `Demo-Passw0rd-2027`. The buttons under the form ("Use this account") fill the user name, the password and the current code for you. This shortcut exists only in the demo. Privileged roles (manager, deputy manager, treasurer, auditor, organisation admin, platform operator) need the code. You can set up your own authenticator code in the sign-in screen. Sign out with the button in the header. You can change your password in More > Security. A password change ends all sessions.

Each demo workspace keeps its own session. If you switch to a workspace where you are still signed in, you enter without signing in again.

## 1. First screen

After sign-in you see these controls:

- **Language**: Ελληνικά or English. On a Greek device the app opens in Greek.
- **Demo workspace**: 8-house complex, Apartment building, or Management company.
- **Building**: shown when a workspace has more than one building.
- **Signed in as**: shows your name and role. Use Sign out to change role, then sign in with another demo account.
- **Theme**: Light, Dark or System. **Mode**: Simple (fewer options) or Professional (all options).

Navigation: on a phone five groups are at the bottom (Home, Finances, Property, Tasks, More). The screens of the open group are at the top of the page. "Account and display" opens language, theme, mode and sign out. On a tablet or computer they are in a side bar. Tabs for modules that are off in a building are hidden. The Home screen lists them and says where to turn them on.

## 2. Roles

Manager, Deputy manager, Treasurer, Auditor, Owner, Tenant, Contractor, Committee voter, Organisation admin, Platform operator. Each role sees only what its permissions allow. An owner or tenant sees only their own unit. Nobody sees another resident's debt.

## 3. Everyday tasks

**See what I owe (owner or tenant).** Home shows your balance. Bills lists each monthly statement with the lines that make it up.

**Publish a month (manager).** Bills > preview the month > Publish month. A published month is locked. Corrections are reversals, never edits.

**Record a payment (manager or treasurer).** Bills > Record payment. Choose the unit and amount. Partial payments are allowed. The app issues a receipt. Each receipt says "Not a fiscal document". It is a demo acknowledgment, not a legal fiscal document.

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

**Set up a building (manager).** Property > Setup. Follow the seven steps. "Calculate" runs a trial month and saves nothing. A change of the bank account waits for a second person. A new building starts in More > Company admin.

**Pay a supplier (manager or treasurer).** Finances > Payments. Entering an invoice does not move cash. If the manager pays with own money, the building owes that amount to the manager until "Repay the manager".

**Approve an expense.** Finances > Payments > Expense approvals. Set a threshold with a decision reference. The person who entered the expense cannot approve it.

**Contracts and faults.** Property > Maintenance > Contracts and parts. Tasks > Community > Requests and faults. After "resolved", the person who reported the fault confirms or reopens it.

## 4. More

Building configuration (units, services, which modules are on), plan, ledger and audit history, status. "Reset demo data" is under Status and removes all demo accounts and data.

**Security and data (More > Security).**
- *Device storage*: shows that data on this device is encrypted. "Rotate key" re-encrypts everything with a new key. "Wipe" deletes all data on this device after you confirm.
- *Change password*: needs the current password. Ends all sessions.
- *Encrypted backup*: enter a passphrase (at least 12 characters) twice, then Create backup. The file `building360-<building>-<date>.b360bak` is encrypted. **Keep the passphrase safe. It cannot be recovered.** Store the file away from this device.
- *Restore*: choose the file, enter the passphrase, confirm. The app checks the file fully before it replaces any data. A wrong passphrase and a damaged file show the same error. After a restore all sessions end and you sign in again.
- *Disaster recovery*: if the device is lost, install the app on a new device, sign in, and restore the latest backup. Data created after that backup is lost.
- *Export my data* and *plan erasure*: as before.
- Owners and tenants see these controls as read only. Backup and restore are for management roles.

## 5. Keyboard

Tab and Shift+Tab move between controls. Enter or Space activate buttons. Focus is always visible. The first Tab stop is a "Skip to content" link. Press Enter to jump to the main area.

## 6. Limits of this demo

Sign-in runs on this device and is not a substitute for a server. Data lives only on this device (encrypted). No real payments, no AI service. See `docs/KNOWN_ISSUES_RC2.md`.

## Messages and notifications (Building360 Connect, not in the demo)

* Open **Messages**. **Conversations** has the building channel, private conversations and groups. **New conversation** shows the people you can write to. Other residents appear only if they allowed it.
* Under your message you see **Sent**, **Delivered** or **Read**. Without a connection you can still write. The message waits on the device and leaves when the connection is back and you are signed in.
* You can mute a conversation, block a person or report a message. A moderator sees only the message that you reported.
* **Notification settings**: choose the kinds, the quiet hours and whether the lock screen shows the text. It is off at first. Emergency notices always arrive.
* **Turn on** starts notifications on this device, also when the app is closed. On an iPhone, first add the app to the Home Screen (iOS 16.4 or later). Inside the Android APK notifications work only after the owner adds the Firebase settings; until then use the web app in Chrome.
* Signing out stops notifications on this device. If you want them after signing out too, tick **Keep them on after I sign out** in the notification settings.
* **Files**: photos lose the place and camera data before they leave your device. A file with scripts or with a wrong structure is refused.

## Payments you made and invitations

* Owner or tenant: open **Units**, then **Declare a payment**. The books change only after the management confirms. You see the answer in the same list.
* Management: open **Residents**. Confirm a declared payment or refuse it with a reason. If the payment is already in the books, choose it from the list, so it is not recorded twice.
* Management: **Invitations** makes a code for one email. The app sends no email. Give the code to the person yourself. The person opens the sign-in screen and chooses **I have an invitation code**.

## Property structure (managers and organisation administrators)

Open the **Structure** tab (Pro mode). Use **Setup wizard** to add complexes, buildings, entrances and floors, then units in bulk. Use **Unit changes** to archive, activate, move, merge or split units and to change weights. Use **Import from file** for CSV or Excel. Every change starts on the 1st of a month after the last published month. Earlier statements, receipts, balances and votes do not change. After the first published month, a second person must approve each financial change in **Approvals and history**.

## Company administration and platform (organisation administrators, managers, platform operators)

* **Company admin** tab: lists the buildings of your company with their identity (name and postal address). A building without a postal address is shown as a gap and cannot be active. Use **Create building** (address required), **Create complex**, **Define shared service** and **Record shared expense**. A shared expense is split once between the buildings of the complex and each building keeps its own ledger and reserve fund. Managers record expenses. Organisation administrators cannot.
* **Platform** tab (platform operators only): companies as counts, create a company, suspend or reactivate with a reason. You see no residents and no debts.
* When you add, merge or split units in **Structure**, enter the owners (`name:share`, for example `Maria:1/2`), the evidence and, if there is one, the tenant. Shares must add to 1. These screens work in the demo. The production store does not show them yet.
