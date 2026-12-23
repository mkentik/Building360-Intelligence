# Security audit: Building360 Intelligence V4.0 RC2

Date: 21 December 2026. Scope: `packages/domain`, `apps/web`, `packaging/desktop`, `packaging/mobile`. Method: code review by the implementer, automated tests, real-browser checks and a packaged-app smoke test. **This is a self-review, not an independent penetration test.** An external review is required before production use.

## 1. Summary

RC2 closes the RC1 findings that can be fixed without a server, external credentials or paid services. The largest remaining risk is structural: sign-in and authorization still run inside the same browser process as the app (N1). They stop mistakes, other residents and normal use. They do not stop a person who controls the device.

## 2. RC1 findings and their RC2 status

| RC1 | Finding | RC2 status | Evidence |
|---|---|---|---|
| R1 | No real authentication | **Fixed for the demo.** Sign-in screen. PBKDF2-SHA256 (600k iterations in production, 100k in the demo), random salt, constant-time compare. Lockout after 5 failures for 15 minutes. Two-step code (TOTP) required for privileged roles. Sessions stored hashed, idle timeout 30 minutes, maximum 12 hours. Password change revokes all sessions. Sign-out. | `security.test.ts`, `rc2.test.tsx`, browser checks `signin-*`, `wrong-password-message`, `manager-needs-second-step`, `idle-30-minutes-signs-out` |
| R2 | Authorization in the client only | **Partly fixed.** Every `Book.can()` now needs a live session. No session, no access. The guard is set once and cannot be removed. A real server is still required (N1). | `security.test.ts` "access guard" |
| R3 | `Book.asSystem()` public | **Fixed.** The system flag is an ES private field. The runner `runAsSystem` is module-private and not exported from the package. A browser check proves nothing named `asSystem` is reachable from `window`. | `security.test.ts`, browser check `no-system-access-from-page` |
| R4 | Unencrypted local storage | **Fixed.** AES-256-GCM with a non-extractable CryptoKey in IndexedDB. Values are stored as `b360enc1:` envelopes. Key rotation and wipe in More > Security. Memory-only mode if WebCrypto is missing. | `secureStorage.test.ts`, browser checks `storage-*`, `device-key-not-extractable` |
| R5 | Constant demo backup key | **Fixed.** Backups are encrypted with a key derived from a passphrase (12 characters minimum). AES-256-GCM, header bound as authenticated data, inner HMAC signature, checksum, tenant check and journal balance check on restore. A wrong passphrase and a damaged file give the same error. | `security.test.ts` "encrypted backup", browser checks `backup-*`, `restore-*` |
| R6 | Packages unsigned | **Open.** Needs certificates (owner decision). |
| R7 | Build-tool advisories | **Open, low.** Build time only. |
| R9 | No HTTP security headers | **Partly fixed.** `apps/web/public/_headers` carries CSP with `frame-ancestors`, `nosniff`, Referrer-Policy, Permissions-Policy, COOP, CORP, HSTS and cache rules. The desktop app sets the same through `onHeadersReceived`. No host exists to serve the web file. |
| R10 | No independent review | **Open.** |

## 3. Other RC2 controls

| Area | Control | Evidence |
|---|---|---|
| Plan entitlements | `Book.can()` refuses an action when its feature (procurement, reports, treasury, energy, AI, automation, portfolio, branding, bulk import, API) is not in the plan. Core bookkeeping is never gated. | `security.test.ts` "plan entitlements", `rc2.test.tsx` entitlement matrix |
| Fiscal wording | Each payment receipt says "Not a fiscal document" (Greek and English, also in print). | `rc2.test.tsx`, browser checks `receipt-*` |
| Accessibility | Skip link, `html lang` follows the language, axe checks in both languages, labelled sign-in fields, errors tied to inputs. | `rc2.test.tsx`, browser checks `skip-link-*`, `html-lang-follows-switch` |
| Session token | Kept in `sessionStorage` only, never in `localStorage`. One session per workspace. | browser check `session-token-in-sessionStorage-only` |
| Desktop | RC1 hardening kept. Added response headers (CSP, `frame-ancestors 'none'`, nosniff, no referrer, COOP). | `smoke-test.cjs` 13 checks |
| Android | `allowBackup="false"`, no INTERNET permission, no plugins beyond Capacitor core. | `aapt2` output in `docs/TEST_RESULTS_RC2.md` |
| iOS | Privacy manifest (`PrivacyInfo.xcprivacy`): no tracking, no collected data types, UserDefaults reason CA92.1. Not built. | project files |

## 4. Defects found and fixed during RC2

1. A script edit corrupted `App.tsx` once. It was restored from git and redone with assertions.
2. The demo code was empty on the first click because accounts were created lazily. The shortcut now waits for provisioning.
3. The idle notice was missed when no poll ran while signed in. The store now records the timeout itself.
4. `cap sync` skipped silently under the wrong Node version, so an early APK would have carried an old bundle. The APK was rebuilt after a sync under Node 24 and the bundle was checked for RC2 strings.

## 5. Open risks (must be closed before production)

| # | Risk | Severity for production |
|---|---|---|
| N1 | Authorization and sign-in run in the browser process. | Critical. Needs a server with row-level security. The draft SQL in `architecture/` is not deployed. |
| N2 | The demo shortcut fills the demo password and two-step code. | High if shipped. Remove for production. |
| N3 | A lost backup passphrase cannot be recovered. | Medium. Owner decision on key escrow. |
| N5 | No package is signed. | Medium. |
| N6 | iOS export-compliance answer not set. | Medium. Legal and owner decision. |
| N9 | No independent review, fuzzing or licence review. | Medium. |

## 6. Network behaviour

The web app and the desktop app make no external requests. The browser suite records zero console errors at three sizes and two themes. The Android and iOS shells were not run.
