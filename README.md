# Rooftree

Formerly "House Hold Audit". The repository, Docker volumes and download format keep the old name.

A self-hosted web app for a house owned by three people. It tracks bills and expenses, the mortgage and offset account, and household projects with proposals, votes and threaded notes. Every action is written to a **hash-chained, append-only audit log** that any member can download and check offline.

> **Status: Slices 1–4 complete.** Sign-in, money, mortgage, bills, projects and voting, the home dashboard, notifications and the audit log with its verifiers work. See [Roadmap](#roadmap) for what is left.

## What's in the box

| Part | What |
|---|---|
| `apps/server` | Node 24 + Fastify 5 API, Drizzle ORM, hand-written SQL migrations |
| `apps/web` | React 19 + Vite + Tailwind web app (phone and desktop) |
| `packages/shared` | Code used everywhere: money (integer cents, AUD), `DD/MM/YYYY` dates in Brisbane time, equal-thirds splits, and the audit log's canonical JSON + SHA-256 hashing |
| `docker-compose.yml` | `db` (PostgreSQL 18), one-shot `migrate`, `app`, nightly `backup` |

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

### On your phone

The app can be added to a phone's home screen, where it opens in its own window. Phones only offer this over **HTTPS**, so put it behind your reverse proxy first (and set `APP_BASE_URL` to the `https://` address, `COOKIE_SECURE=true` and `TRUST_PROXY=1`).

- Android (Chrome): menu → **Add to Home screen** → **Install**.
- iPhone (Safari): **Share** → **Add to Home Screen**.

Nothing is kept on the phone for offline use: every change goes straight to the server, so the audit log stays in the order things happened.

### Demo data (development only)

To try it with made-up data instead, load a demo household with three members (`alex` is admin, `sam` and `jordan` are members) before running first-run setup. Their random passwords are printed once:

```bash
docker compose run --rm -e NODE_ENV=development app node dist/seed.js
```

Real households use the first-run setup instead: while there is no admin, the app prints a one-time link to its log at startup (`docker compose logs app`). Open it to name the household and create the admin account. Restarting the app replaces the link.

## How the pieces fit

- **Two database roles.** `hha_owner` owns the schema and is given only to the `migrate` and `backup` containers. `hha_app` is what the running app uses: it can read and add audit entries but **cannot** update, delete or truncate them, or change tables.
- **Append-only audit log.** Triggers reject `UPDATE`, `DELETE` and `TRUNCATE` on `audit_log` for every role, the superuser included. An insert trigger checks that each new entry follows the previous one (gapless `seq`, matching `prev_hash`), that `entry_hash = sha256(canonical)`, that the columns match the hashed JSON, and that the entry isn't backdated.
- **Migrations** live in `apps/server/migrations/NNNN_name.sql` and run in order, each in a transaction. Once a file has been applied it must never change (the migrator refuses to run if one has); add a new file instead.
- **Network.** The database is on an internal-only Docker network. Only the app's port is published.

## Backups

The `backup` service runs with everything else. Every night (`BACKUP_TIME`, default 03:00 Brisbane time) it dumps the database into the `hha_backups` volume, keeping `BACKUP_KEEP_DAYS` (30) days, and copies new receipt files to `uploads/` in the same volume.

Take one right now:

```bash
docker compose run --rm backup now
```

#### Back up into a folder instead

Set `BACKUP_PATH` to a folder on the host, as an absolute path, and run `docker compose up -d`. Dumps and receipt copies then go there, not into the volume:

```
BACKUP_PATH=/mnt/user/backups/rooftree
```

Do this on **Unraid**: Docker volumes live in Docker's own storage there, which appdata backups miss and a Docker rebuild deletes. The files are readable by anyone who can read the folder and hold the household's data, so don't share it on the network. Earlier backups stay in the old volume. On an SELinux host the folder must be labelled for containers (`chcon -t container_file_t`).

Wherever the commands below say `householdaudit_hha_backups`, use your folder's path.

**A backup on the same disk does not survive the disk.** Copy the volume to another machine regularly, for example into a folder that you then sync or copy off:

```bash
docker run --rm -v householdaudit_hha_backups:/backups:ro -v "$PWD/hha-backups:/out:Z" postgres:18-alpine sh -c 'cp -a /backups/. /out/'
```

Keep your `.env` file safe too, separately: without its `APP_ENCRYPTION_KEY`, everyone's two-factor sign-in and the notification channels have to be set up again.

### Restore

Restoring **replaces everything** in the database with the backup. It happens in one go: if it fails, nothing changes.

Stop the app and the nightly backup:

```bash
docker compose stop app backup
```

Restore the database (list the backups with `docker compose run --rm --no-deps --entrypoint ls backup /backups`):

```bash
docker compose run --rm --no-deps backup restore /backups/household_YYYY-MM-DD_HHMM.dump
```

Put the receipts back:

```bash
docker run --rm -v householdaudit_hha_backups:/backups:ro -v householdaudit_hha_uploads:/uploads postgres:18-alpine sh -c 'cp -a /backups/uploads/. /uploads/ && chown -R 1000:1000 /uploads'
```

Start everything again:

```bash
docker compose up -d
```

### Restore onto a new machine

With the code, your `.env` and your copied `hha-backups` folder in place, start only the database and create (not start) the app, so that Compose makes its volumes:

```bash
docker compose up -d --wait db
```

```bash
docker compose create app
```

```bash
docker compose run --rm --no-deps -v "$PWD/hha-backups:/offsite:ro,Z" backup restore /offsite/household_YYYY-MM-DD_HHMM.dump
```

```bash
docker run --rm -v "$PWD/hha-backups:/offsite:ro,Z" -v householdaudit_hha_uploads:/uploads postgres:18-alpine sh -c 'cp -a /offsite/uploads/. /uploads/ && chown -R 1000:1000 /uploads'
```

```bash
docker compose up -d
```

### After any restore

Download the audit log and check it against the newest download anyone in the household holds (`--previous`, or drop both on the offline verifier). A restore that rolled history back shows up there.

`tools/restore-drill.sh` does all of this on a throwaway stack and checks the result; CI runs it on every change.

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

The two files in `tools/` are built from the shared verification code. After changing it, run `npm run build:verifiers` and commit the result; a test fails if they are stale.

Run the app locally: start a database (for example `docker compose up -d db migrate`), put `DB_HOST=localhost`, `DB_USER` and `DB_PASSWORD` in `.env`, publish the db port, then run `npm run dev:server` and `npm run dev:web`. Vite serves on port 5173 and passes `/api` through to port 8080.

### Accessibility check

`tools/a11y-check.mjs` runs [axe-core](https://github.com/dequelabs/axe-core) on every screen of a running **demo** copy, in light and dark, at phone and desktop width. It needs Google Chrome.

```bash
A11Y_URL=http://localhost:8080 A11Y_USER=alex A11Y_PASSWORD=demo-password node tools/a11y-check.mjs
```

## Configuration

All settings are in [`.env.example`](.env.example), with comments. The defaults are AUD, `DD/MM/YYYY`, `en-AU` and `TZ=Australia/Brisbane`.

The app verifies the audit chain at `CHAIN_CHECK_TIME` (03:30) and adds bill dates and settles closed votes at `DAILY_JOBS_TIME` (00:10), as well as at every start. `docker compose logs app` shows `audit chain checked` and `daily jobs ran` each time.

`TZ` is the one timezone setting. Today's date, bill due dates, voting closing dates, audit date filters and the nightly job times all follow it. It is not editable in the app; the Admin page shows what is in force. Change it in `.env` and run `docker compose up -d`.

## Signing in

- Sessions live in the database; the cookie is `HttpOnly` and `SameSite=Lax`, and `Secure` when you use the app over https (`COOKIE_SECURE`). They end after `SESSION_IDLE_DAYS` unused or `SESSION_MAX_DAYS` in total.
- Settings → *Two-factor sign-in* asks for a code from an authenticator app as well; scan the QR code or type the key. You get ten one-time recovery codes; keep them somewhere safe. Secrets are encrypted with `APP_ENCRYPTION_KEY`, so back that key up: without it nobody with two-factor on can sign in.
- Settings → *My devices* signs out a lost phone or all other devices.
- Five wrong passwords in a row pause that account for a minute, doubling up to 15. One address may try 10 times a minute. Behind a reverse proxy, set `TRUST_PROXY` so each person counts as their own address.
- Scripts that change anything must send an `Origin` header matching the app's address.
- Admins add people under *Admin*. The app makes a one-time password to pass on; people are disabled, never deleted. The household always keeps at least one active admin.
- If someone loses both their phone and their recovery codes, another admin can use *Reset two-factor*. It signs them out and is recorded. Nobody can reset their own there.
- If the only admin is the one locked out, whoever runs the server can turn that person's two-factor off. It signs them out and is recorded in the audit log as `system`:

  ```bash
  docker compose exec app reset-two-factor <username>
  ```

  They then sign in with their password and set two-factor up again. A forgotten *password* still needs another admin, so giving two people the admin role is worth doing.

### Sign in with Authentik (or any OpenID Connect provider)

Works with any provider that supports OpenID Connect: Authentik, Authelia, Keycloak, Pocket ID, Google and others. Nobody is created by it: admins still add people, and each person **links** their provider login once, in **Settings → Sign in with …**. A login that is not linked cannot get in, and nothing is matched on email.

1. At the provider, make an OAuth2/OpenID provider and application with the **confidential** client type and this redirect address, exactly: `APP_BASE_URL/api/v1/auth/sso/callback` (for example `https://rooftree.example.com/api/v1/auth/sso/callback`). Scopes `openid`, `email` and `profile`.
2. In `.env` (or your Dockhand stack variables), set the issuer, client id and secret, and a name for the button, then restart:

   ```
   OIDC_ISSUER_URL=https://auth.example.com/application/o/rooftree/
   OIDC_CLIENT_ID=...
   OIDC_CLIENT_SECRET=...
   OIDC_NAME=Authentik
   ```

   For Authentik the issuer is the **OpenID Configuration Issuer** shown on the provider's page, including the trailing slash. For other providers it is the address that has `/.well-known/openid-configuration` under it.
3. Sign in with your password, open **Settings**, and press **Link Authentik**. Next time, use **Sign in with Authentik**.

Your password keeps working, so a provider that is down does not lock anyone out. A sign-in through the provider counts as two-factor: the provider asks for whatever checks it is set to, and Rooftree does not ask for its own code on top (or insist on one when the household requires two-factor). Linking, signing in, unlinking and refused attempts are in the audit log. The provider is contacted by the app, so it must be reachable from the app's container; a plain `http://` provider on your own network works, but `https://` is better.

## House hunt

Keep the houses you are thinking of buying: address, price, rooms, land, description, features, agent, inspection times and photo links. Mark each as considering, shortlisted, ruled out or bought. Every change goes in the audit log.

Each listing shows estimated repayments, weekly, fortnightly, monthly, quarterly or yearly. They start from a 20 % deposit over 30 years at your own loan's current rate (6 % until you have one); change any figure on the listing's page. Stamp duty, fees and mortgage insurance are not included.

**Saving from a listing site.** Open **House hunt → Save listings straight from your browser** and drag the **Save to Rooftree** button to your bookmarks bar (on a phone, copy its address into a bookmark). Then press it on any listing page: Rooftree opens with what it found for you to check and save, along with all the page's words. The app never fetches listing sites itself; several forbid or block that. Sites differ, so some details may need filling in, and their terms about copying still apply to you. If the app's address changes, add the button again.

Photos are shown straight from the listing's site, not copied, so they can disappear when the listing is taken down.

**Body corporate fees.** A listing can hold a fee, how often it is charged, and what the page said about it. The button fills these in when the page mentions one; an amount is only taken when the page also says how often. The repayment estimate then shows the total with the fee. Check the figure with the agent.

## Notifications

Everyone has a bell in the app. To push to phones as well, an admin adds a channel under **Admin → Notification channels**, for the whole household or for one person, and presses **Send test**.

- **ntfy:** the server address (for example `https://ntfy.sh` or your own) and a topic, plus an access token if the server asks for one. On a public server anyone who knows the topic can read it, so make it long and random.
- **Home Assistant:** in Home Assistant, create an automation with a **Webhook** trigger, then give the app your Home Assistant address and that webhook ID. The message arrives as `trigger.json` with `title`, `message`, `url` and `event`, for example:

  ```yaml
  triggers:
    - trigger: webhook
      webhook_id: house-hold-audit-CHANGE-ME
      allowed_methods: [POST]
      local_only: true
  actions:
    - action: notify.notify
      data:
        title: '{{ trigger.json.title }}'
        message: '{{ trigger.json.message }}'
        data:
          url: '{{ trigger.json.url }}'
  ```

Each person chooses what reaches them, and where, under **Settings → Notifications**. A push that fails is retried for about two and a half hours. Links in a push use `APP_BASE_URL`. Channels need `APP_ENCRYPTION_KEY`, which encrypts their settings.

## Money

**Accounts** (everyday, offset, home loan, savings, credit card, or someone's own outside account) and **categories** are managed by admins on the Admin page. They are archived, never deleted, and an account's type cannot be changed. The usual household categories come with the app; because they arrive with the database schema, they have no audit entry of their own.

The **Money** page is the ledger of expenses, refunds and income. Each cost is split between the household (equal thirds, or the shares set on the Admin page, or your own for one entry). The amount, date, account and payer of an entry can never be changed or deleted: **Reverse** adds the opposite entry, and **Correct** reverses it and adds the right one (shared the way the old one was, unless you choose otherwise). Only the payee, description and category can be edited. The database enforces this, not just the app.

**Mortgage & offset** records what happens on the loan and offset accounts: repayments (out of the offset they are two linked rows, one on each account), interest, fees, redraws and deposits, with the same Reverse and Correct. An expense paid from the offset also writes the matching withdrawal there, and reversing or correcting the expense does the same to the withdrawal, so the offset balance comes from one place.

**Receipts** (PDF, JPEG, PNG, WebP or HEIC, up to `UPLOAD_MAX_MB`) can be attached to an entry. The type is read from the file itself. Files are stored once under their SHA-256 in the `hha_uploads` volume, never changed, and the hash goes into the audit log, so the log shows exactly which file was attached. Removing a receipt unlinks it; the file stays. The database backup does not include them: copy `hha_uploads` as well.

**Bills** are recurring (weekly to yearly) or one-off. Their due dates are added as they come into view, 60 days ahead and always at least the next one, at startup and just after midnight. **Pay** adds the payment to the ledger (for a project, if you choose one) and marks the date paid or part paid; reversing the payment reopens it. A date can be skipped with a reason or given a different amount. To change *when* a bill falls due, switch it off and add a new one.

Admins set up the **home loan** (and every rate it has had) on the Admin page. The mortgage tab shows the loan, the offset and the **net** balance interest is charged on, with an *estimate* of this month's interest and what the offset saves. Type in balances from real **statements** to see how far the ledger is from the bank, and close a gap with an adjustment that stays visible in the ledger. A balance is the account's opening balance plus everything dated from the opening date on.

**Contributions** shows, for any period, what each member paid for the household from their own money, what they put in (offset deposits, repayments from their own pocket, and income recorded as theirs), and their share of costs. What the joint money has over or under is shared the way the household splits things, and the payments that would settle the difference are suggested. It is a suggestion only: nothing is recorded by looking.

**Notes** (comments and questions, with replies) can be left on an entry or a bill; on a project or one of its tasks they can also be conditions or change requests. Anything but a comment stays open until someone resolves it, and what is open on a project is pinned at the top of its page. Notes are never deleted: taking one back hides it, and every wording it had stays in the audit log. Notes on an entry stay visible after it is corrected, and the Notes button on a row says how many there are and how many are open.

## Projects

**Projects** are household jobs and purchases, with a scope, an estimate, dates, a priority and someone driving them. Each has a **checklist** of tasks with an assignee, due date and cost that can be reordered. The owner or an admin **opens the vote**, optionally with a closing date. Voting members choose Approve, Approve with conditions, Hold or Abstain, with a reason for the middle two, and can change their vote while it is open. Under the unanimous rule it passes once everyone has voted and nobody holds; a Hold keeps it open to be talked through, and the owner can withdraw it. Past the closing date non-voters count as abstaining and an unpassed vote is not approved (settled just after midnight). If the estimate of an open or approved project moves past the household's re-vote threshold from the figure voted on, a new round starts and old votes show as stale. Projects move from draft through voting to under way, completed and archived; they are never deleted, and an archived one cannot be changed.

Each project has a **History** tab: the project, its tasks, votes and notes, straight from the audit log.

An expense can be marked **for a project**, when it is added or afterwards. The project shows what has actually been spent, less refunds and reversals, against its estimate.

## The audit log

- *Audit* lists every change, newest first, with filters and each record's history.
- *Verify now* re-hashes the whole chain on the server.
- *Download JSON* or *CSV*. Each download is itself recorded and is part of the file. Keep one now and then: a copy you hold is what shows if history is later rewritten.
- The whole chain is also checked when the app starts and every night at 03:30. A failure shows a red banner to everyone, turns the health check to `degraded` and is written to the log.

### Checking a download without trusting the server

- **In a browser, offline:** download *Offline verifier* from the Audit page (or take `tools/audit-verifier.html` from this repository), open the file and drop a download on it. Drop an older and a newer one together to confirm nothing before the older one changed. The page cannot send anything anywhere.
- **On the command line,** with only Node:

  ```bash
  node tools/verify-audit.mjs audit.json --previous older-audit.json
  ```

- **The database itself,** inside the container:

  ```bash
  docker compose exec app verify-audit --db
  ```

Exit codes: 0 passed, 1 failed, 2 could not check. A filtered download checks each entry but cannot show that none are missing.

## Roadmap

1. ~~Architecture and data model~~
2. ~~Skeleton and Docker~~
3. ~~Slice 1: sign-in, users, 2FA, audit log screens, JSON/CSV export and offline verification~~
4. ~~Slice 2: bills, expenses, mortgage and offset ledgers, receipts, who-owes-whom~~
5. ~~Slice 3: projects, voting rounds, threaded notes~~
6. ~~Slice 4: dashboard, phone layout, installable app, notifications (in-app, ntfy, Home Assistant), accessibility, backups~~
7. Later: signed checkpoints, bank CSV import, single sign-on, an Unraid template, budget and tax reports
