#!/bin/sh
# Runs once, when the database volume is first created (Postgres image entrypoint).
#   hha_owner – owns the schema; used only by the one-shot migrate container and backups.
#   hha_app   – the running app; gets only the privileges each migration grants it.
# To change a password later: docker compose exec db psql -U postgres -c "ALTER ROLE hha_app PASSWORD '...'"
set -eu

: "${DB_OWNER_PASSWORD:?DB_OWNER_PASSWORD must be set}"
: "${DB_APP_PASSWORD:?DB_APP_PASSWORD must be set}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v owner_pw="$DB_OWNER_PASSWORD" -v app_pw="$DB_APP_PASSWORD" -v db="$POSTGRES_DB" <<'EOSQL'
CREATE ROLE hha_owner LOGIN PASSWORD :'owner_pw';
CREATE ROLE hha_app LOGIN PASSWORD :'app_pw';

ALTER DATABASE :"db" OWNER TO hha_owner;
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
GRANT CONNECT ON DATABASE :"db" TO hha_app;

ALTER SCHEMA public OWNER TO hha_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO hha_app;

-- citext needs a superuser on some setups, so create it here; migration 0001 then finds it.
CREATE EXTENSION IF NOT EXISTS citext;
EOSQL

echo "householdaudit: created roles hha_owner and hha_app"
