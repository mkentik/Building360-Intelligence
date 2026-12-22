# Production backend: Supabase deployment guide (RC3)

Status: **not run against a real Supabase or GoTrue stack.** Docker was not available when RC3 was built. The SQL was run on a real PostgreSQL 16 with a small shim that stands in for the `auth` schema. The sections below are the steps for a person who has Docker or a Supabase project. No paid service was activated.

## 1. What the backend does
- Schema `b360`: `orgs`, `buildings`, `memberships`, `book_versions` (append-only), `server_audit` (append-only), `messages` (append-only), `statements` (append-only).
- Row level security is on and forced. Clients have no table grants. All access goes through `security definer` functions with `search_path=''`.
- Every function needs a signed-in user at assurance level aal2 (TOTP). Only `my_access` works at aal1, so a user can enrol TOTP.
- Server authority is coarse. The server decides who may read or write, keeps history append-only, checks that journals balance and that tenant ids match. Allocation and approval rules still run in the client core. A modified client with a valid management login could post wrong amounts. Risk level: medium. Mitigation planned, not built: server-side re-computation.

## 2. Local development (free)
1. Install Docker and the Supabase CLI.
2. `supabase start` in the repo root. It reads `supabase/config.toml` (TOTP on, signup off, password minimum 12, local mail catcher only).
3. `supabase db reset` applies the four migrations in `supabase/migrations/`.
4. Create a user in Studio (local). Enrol TOTP in the app.
5. Give the first organisation to that user. This step is for the operator only. In `psql` as the `postgres` role: `select b360.bootstrap_org('My org (synthetic)', '<user uuid>');`
6. Run the web app: `VITE_APP_MODE=production VITE_SUPABASE_URL=http://127.0.0.1:54321 VITE_SUPABASE_ANON_KEY=<local anon key> pnpm --filter @b360/web dev`.

## 3. Database tests without Docker
`bash supabase/tests/run.sh` builds a temporary PostgreSQL 16 cluster, applies the shim, the migrations and the tests, and prints `ALL SQL TESTS PASSED`. The same script runs in the `database` job of the CI workflow.

## 4. Hosted project (needs the owner)
This needs the owner. RC3 does not create a project. Steps:
1. Create a Supabase project on the free tier. Free tier limits (check the current Supabase pricing page before relying on them): small database, pauses after inactivity, no point-in-time recovery.
2. Link: `supabase link --project-ref <ref>`, then `supabase db push`.
3. In Auth settings: disable signups, enable TOTP, set the minimum password length to 12, set the site URL.
4. Call `bootstrap_org` once from the SQL editor.
5. Set GitHub repository **variables** (not secrets) `B360_SUPABASE_URL` and `B360_SUPABASE_ANON_KEY`. Without them the release workflow names the production files `-unconfigured`.
6. Never use the `service_role` key in any client build. The production build refuses it.

### Connect
Migration 10 needs the extension `pg_net`, a private Storage bucket (made by the migration) and Realtime with private channels. Deploy `supabase/functions/connect-push` without JWT check (it checks its own secret), then set `push_url` and `contact` in `b360.connect_config`. See `CONNECT.md`.

Migration 11 adds the file check and retention, migration 12 declarations and invitations. Deploy `supabase/functions/onboard` without JWT check too: it accepts only a valid invitation code. Public sign-up stays off.

## 5. Costs
RC3 assumes the free tier and no paid add-on. The production build sets the subscription tier to `enterprise` with billing off. This is an explicit assumption. Real plans and prices need an owner decision.

## 6. Known limits
- Residents, contractors and voters sign in to Connect (messages, notifications, own statements), not to the ledger screens. See `CONNECT.md`.
- The portfolio, plan and usage data are not stored on the server.
- Read-only roles do not leave a read audit entry on the server.
- Restoring an older backup is refused by the server because it would rewrite history.
