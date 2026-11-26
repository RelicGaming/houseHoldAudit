# House Hold Audit

A self-hosted web app for a house owned by three people. It tracks bills and expenses, the mortgage and offset account, and household projects with proposals, votes and threaded notes. Every action is written to a **hash-chained, append-only audit log** that any member can download and check offline.

> **Status: Step 3 – skeleton.** The Docker stack, database, migrations, audit-chain foundation and an empty web shell work. Sign-in, money, projects and the audit screens arrive in the next slices (see [Roadmap](#roadmap)).

## What's in the box

| Part | What |
|---|---|
| `apps/server` | Node 24 + Fastify 5 API, Drizzle ORM, hand-written SQL migrations |
| `apps/web` | React 19 + Vite + Tailwind web app (phone and desktop) |
| `packages/shared` | Code used everywhere: money (integer cents, AUD), `DD/MM/YYYY` dates in Brisbane time, equal-thirds splits, and the audit log's canonical JSON + SHA-256 hashing |
| `docker-compose.yml` | `db` (PostgreSQL 18), one-shot `migrate`, `app`, optional nightly `backup` |

## Quick start (Docker)

You need Docker with Compose v2.

1. Get the code and make your settings file:
   ```bash
   git clone https://github.com/RelicGaming/houseHoldAudit.git
   ```
   ```bash
   cd houseHoldAudit && cp .env.example .env
   ```
2. Fill in every `change-me` in `.env`:
   - `POSTGRES_PASSWORD`, `DB_OWNER_PASSWORD`, `DB_APP_PASSWORD`: use `openssl rand -hex 24` for each.
   - `APP_ENCRYPTION_KEY`: use `openssl rand -base64 32`, and **keep a copy** somewhere safe.
3. Start it:
   ```bash
   docker compose up -d --build
   ```
4. Open `http://<your-server>:8080`. The home page shows whether the database is connected and where the audit chain's head is.

Check it from the command line:

```bash
curl -s http://localhost:8080/healthz
```

### Demo data (development only)

There's no sign-in yet, so to see the audit chain in action you can load a demo household with three members (`alex` is admin, `sam` and `jordan` are members). Their random passwords are printed once:

```bash
docker compose run --rm -e NODE_ENV=development app node dist/seed.js
```

Real households use the first-run setup instead: while there is no admin, the app prints a one-time link to its log at startup (`docker compose logs app`). The setup form that link opens is not built yet; until it is, send the token to `POST /api/v1/setup` with `token`, `householdName`, `username`, `displayName` and `password` (12 characters or more). Restarting the app replaces the link.

## How the pieces fit

- **Two database roles.** `hha_owner` owns the schema and is given only to the `migrate` and `backup` containers. `hha_app` is what the running app uses: it can read and add audit entries but **cannot** update, delete or truncate them, or change tables.
- **Append-only audit log.** Triggers reject `UPDATE`, `DELETE` and `TRUNCATE` on `audit_log` for every role, the superuser included. An insert trigger checks that each new entry follows the previous one (gapless `seq`, matching `prev_hash`), that `entry_hash = sha256(canonical)`, that the columns match the hashed JSON, and that the entry isn't backdated.
- **Migrations** live in `apps/server/migrations/NNNN_name.sql` and run in order, each in a transaction. Once a file has been applied it must never change (the migrator refuses to run if one has); add a new file instead.
- **Network.** The database is on an internal-only Docker network. Only the app's port is published.

## Backups

Start the nightly backup (default 03:00 Brisbane time, keeps 30 days):

```bash
docker compose --profile backup up -d
```

Take one right now:

```bash
docker compose --profile backup run --rm backup now
```

Dumps go to the `hha_backups` volume. Copy them, and the `hha_uploads` volume, off the machine regularly.

Restore (stop the app, restore, start it again):

```bash
docker compose stop app
```

```bash
docker compose exec -T db pg_restore --clean --if-exists --no-owner -U postgres -d household < household_YYYY-MM-DD_HHMM.dump
```

```bash
docker compose start app
```

After a restore, compare the chain head with the newest audit export anyone in the household holds (verification tools arrive in Slice 1). A restore that rolled history back shows up there.

## Upgrading

```bash
git pull && docker compose up -d --build
```

`migrate` runs first. If a migration fails, the app doesn't start, and `docker compose logs migrate` says why.

## Development

Needs Node 22.12+ (CI and the image use Node 24) and Docker for the database tests.

```bash
npm install
```

Run everything, including the database guardrail tests, against a throwaway PostgreSQL 18 container:

```bash
npm run test:db
```

Other checks:

```bash
npm run lint && npm run typecheck && npm run format:check
```

### Test-first

This project is built with **test-driven development**: write a failing test, make it pass with the least code, then refactor while everything stays green. Bug fixes start with a test that reproduces the bug. The full rules are in [CLAUDE.md](CLAUDE.md).

Keep the tests running while you work:

```bash
npm run test:watch
```

CI enforces coverage floors that only ever go up. Check them locally with:

```bash
npm run test:db -- --coverage
```

Run the app locally: start a database (for example `docker compose up -d db migrate`), put `DB_HOST=localhost`, `DB_USER` and `DB_PASSWORD` in `.env`, publish the db port, then run `npm run dev:server` and `npm run dev:web`. Vite serves on port 5173 and passes `/api` through to port 8080.

## Configuration

All settings are in [`.env.example`](.env.example), with comments. The defaults are AUD, `DD/MM/YYYY`, `en-AU` and `TZ=Australia/Brisbane`.

## Roadmap

1. ~~Architecture and data model~~
2. **Skeleton and Docker** ← you are here
3. Slice 1: sign-in, users, 2FA, audit log screens, JSON/CSV export and offline verification
4. Slice 2: bills, expenses, mortgage and offset ledgers, receipts, who-owes-whom
5. Slice 3: projects, voting rounds, threaded notes
6. Slice 4: dashboard, phone polish, notifications (in-app, ntfy, Home Assistant)
