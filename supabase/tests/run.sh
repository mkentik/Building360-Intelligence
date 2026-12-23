#!/usr/bin/env bash
# Runs the SQL migrations and tests against a throw-away PostgreSQL cluster. No network, no Supabase account.
# Needs PostgreSQL 15+ binaries (initdb, pg_ctl, psql). If run as root, the cluster runs as the "postgres" OS user.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
MIG="$HERE/../migrations"
BIN="${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
[ -x "$BIN/initdb" ] || { echo "PostgreSQL binaries not found. Set PG_BIN."; exit 2; }
export B360_GOLDEN="$HERE/../../tests/golden"
DIR="$(mktemp -d)"; PORT="${PGTEST_PORT:-54329}"
RUN=""; if [ "$(id -u)" = 0 ]; then chown postgres "$DIR"; RUN="runuser -u postgres --"; fi
cleanup() { $RUN "$BIN/pg_ctl" -D "$DIR/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$DIR"; }
trap cleanup EXIT
$RUN "$BIN/initdb" -D "$DIR/data" -A trust -U postgres >/dev/null
$RUN "$BIN/pg_ctl" -D "$DIR/data" -o "-p $PORT -k $DIR -c listen_addresses=''" -l "$DIR/log" -w start >/dev/null
PSQL=("$BIN/psql" -h "$DIR" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q -X)
$RUN "${PSQL[@]}" -d postgres -c "create database b360test" >/dev/null
P=("${PSQL[@]}" -d b360test)
chmod -R a+rX "$HERE" "$MIG" 2>/dev/null || true
$RUN "${P[@]}" -f "$HERE/00_shim.sql"
for f in "$MIG"/*.sql; do echo "migration: $(basename "$f")"; $RUN "${P[@]}" -f "$f"; done
$RUN "${P[@]}" -f "$HERE/01_helpers.sql"
FAIL=0
for f in "$HERE"/[1-9][0-9]_*.sql; do
  case "$f" in */01_helpers.sql) continue;; esac
  echo "tests: $(basename "$f")"
  OUT="$($RUN "${P[@]}" -f "$f" 2>&1)" || { echo "$OUT"; FAIL=1; break; }
  echo "$OUT" | grep -E 'NOTICE:  ok' | sed 's/.*NOTICE:  //' | sed 's/^/  /' || true
  echo "$OUT" | grep -q 'FAIL' && FAIL=1
done
N_OK=$(echo "${OUT:-}" | grep -c 'ok - ' || true)
[ "$FAIL" = 0 ] && echo "ALL SQL TESTS PASSED" || { echo "SQL TESTS FAILED"; exit 1; }
