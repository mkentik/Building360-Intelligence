# Source this: `. scripts/flavor-env.sh demo|staging|production`
# Exports the build variables and sets $suffix ("-unconfigured" when a production build has no backend settings).
# staging: the public URL and the public (anon, row-level-security protected) key of the free-tier STAGING project. Synthetic data only.
#          These two values are public by design. The service_role key is never used anywhere.
# production: your own project, from the repository variables B360_SUPABASE_URL and B360_SUPABASE_ANON_KEY.
f="${1:?flavor}"
suffix=""
case "$f" in
  demo) export VITE_APP_MODE=demo; unset B360_BACKEND_ORIGIN ;;
  staging)
    export VITE_APP_MODE=production
    export VITE_SUPABASE_URL="https://ncekzufwoplgoozqpfob.supabase.co"
    export VITE_SUPABASE_ANON_KEY="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5jZWt6dWZ3b3BsZ29venFwZm9iIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc4MzY1MDIsImV4cCI6MjExMzQxMjUwMn0.q_t55uIbRuiWVwYlxeRwvZ0-0RAbcSIMN6wpYttS8yc"
    export B360_BACKEND_ORIGIN="$VITE_SUPABASE_URL" ;;
  production)
    export VITE_APP_MODE=production
    if [ -z "${SUPABASE_URL:-}" ] || [ -z "${SUPABASE_ANON_KEY:-}" ]; then suffix="-unconfigured"; fi
    export VITE_SUPABASE_URL="${SUPABASE_URL:-}" VITE_SUPABASE_ANON_KEY="${SUPABASE_ANON_KEY:-}" B360_BACKEND_ORIGIN="${SUPABASE_URL:-}" ;;
  *) echo "unknown flavor $f"; exit 2 ;;
esac
