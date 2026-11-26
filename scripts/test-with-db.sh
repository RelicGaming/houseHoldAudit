#!/bin/sh
# Runs the whole test suite, including the database tests, against a throwaway
# PostgreSQL 18 container that is removed afterwards. Needs Docker.
set -eu

NAME="hha-test-pg-$$"
PORT="${TEST_PG_PORT:-55432}"
PASSWORD="$(od -An -N12 -tx1 /dev/urandom | tr -d ' \n')"

cleanup() { docker rm -f "$NAME" >/dev/null 2>&1 || true; }
trap cleanup EXIT INT TERM

docker run -d --rm --name "$NAME" -e POSTGRES_PASSWORD="$PASSWORD" -p "127.0.0.1:$PORT:5432" \
  postgres:18-alpine >/dev/null

printf 'waiting for postgres'
i=0
until docker exec "$NAME" pg_isready -U postgres >/dev/null 2>&1 && \
      docker exec "$NAME" psql -U postgres -c 'select 1' >/dev/null 2>&1; do
  i=$((i + 1))
  if [ "$i" -gt 60 ]; then echo ' timed out'; exit 1; fi
  printf '.'; sleep 1
done
echo ' ready'

TEST_PG_HOST=127.0.0.1 TEST_PG_PORT="$PORT" TEST_PG_USER=postgres TEST_PG_PASSWORD="$PASSWORD" \
  npx vitest run "$@"
