# Mobility operations runbook

## Artwork QR scans and delayed campaign dots (REQ-223/225)

Artwork website destinations are validated public https URLs. An advertiser's
saved link keeps its random `/q/<code>` when the destination changes; the QR
download encodes `PUBLIC_ORIGIN` plus that path, never a request Host. Set the
existing app origin correctly before downloading printable codes. Encoding runs
locally. Redirect GETs commit a Nigeria-date aggregate count before responding;
HEAD never counts. These are scans, not distinct people or website conversions.
No scan event, IP or user-agent column exists. Redis link/global counters contain
only the artwork code/count, expire after one minute and fail closed on outage
(120 redirects per link and 5,000 globally per minute). Do not add visitor keys.

The new public scan handler suppresses Uvicorn scan access records and scan error
telemetry; the frontend suppresses `/q/` error telemetry and relays no visitor
headers or cookies. **External release gate:** verify the actual trusted edge,
any hosting access logs and monitoring keep no QR-scan IP/user agent, and preserve
no-referrer/no-store on redirects. Repository Caddy excludes access logs for
`/q/*` only, under the orchestrator's narrow ownership exception. A QR-specific
named logger discards its proxy-error records; other paths retain their normal
access logs and error diagnostics. Scoped immediate/deferred headers preserve
no-referrer/no-store. A frontend outage keeps Caddy's plain 502 with an empty
body, an orchestrator-approved trade-off to preserve other paths' logging. The internal
`/api/v1/qr/*` route is not forwarded by the public edge. Local application and
Caddy validation checks do not prove a deployed edge. No provider call or real
scan-data collection is authorized by this feature.

Live campaign maps read a fresh snapshot of active work only. Each dot uses the
latest delay-eligible point (recorded and received at least 15 minutes ago), is
no more than 30 minutes old, from an active trip (stopped or moving), in a target
area and outside exclusions.
Responses contain no driver/car identity or stable dot identifier and are not
cached. Refresh replaces the dots; there is no historical query, trail or per-car
filter. Disclosure history keeps only policy/window and salted result hashes,
not coordinates. This reduces disclosure; legal real-use approval remains open.
An empty snapshot says No cars on the road right now; a failed read stays unavailable.
The basemap is schematic unless the frontend is built with the self-hosted
map style URL (D180); never add invented streets or landmarks to a campaign map.

This runbook covers the Docker Compose pilot stack. Run commands from the repository root. Production-like environments must use externally supplied credentials and explicit hostnames, require TLS and authentication for both PostgreSQL and Redis, keep both private, and put the frontend behind a trusted TLS edge. Bundled and managed data services are both permitted; do not infer provider values from this repository.

## Stack overview

| Component | Compose service | Internal address | Purpose |
|---|---|---|---|
| Next.js BFF | `frontend` (`full` profile) | `frontend:3000` | Browser entry point and httpOnly session-cookie owner |
| FastAPI | `api` | `api:8000` | API, auth, analytics, fraud, and payouts |
| arq worker | `worker` | none (no port) | Automated post-trip processing pipeline and sweep |
| PostGIS | `db` | `db:5432` | System of record |
| Redis | `redis` | `redis:6379` | Login-rate-limit counters and the arq job queue |

Local port mappings are development conveniences. Do not expose API `8000`, frontend `3100`, Postgres, or Redis on a public host. Staging should expose only ports 80/443 on the reverse proxy.

Basic checks:

```bash
docker compose ps
docker compose logs --tail=100 api frontend db redis
docker compose exec -T api python -c 'from urllib.request import urlopen; print(urlopen("http://127.0.0.1:8000/api/v1/health", timeout=3).read().decode())'
```

Never stop or kill a process on host port 3000 while operating this repository; it may belong to another project.

## Provider-neutral pre-production topology

The current provider-neutral production contract, exact release/recovery
commands, encrypted database-plus-object backup, isolated restore, incident
playbooks and the future external run sheet are maintained in
`docs/w4-03a-release-operations.md`. `docker-compose.production.yml` is now a
standalone, image-only release model; it must **not** be merged with the local
development Compose file. The database-only sections below remain local
development recovery tools; they are not the W4-03A production backup or
release path.

### Production data-service TLS and edge preflight

`production.env.example` names six external file authorities for the bundled
adapter: a CA, server certificate and private key for each of PostgreSQL and
Redis. Keep all six outside the repository. Private keys must be readable only
by their owner (mode 0600 or stricter). Before Compose starts, run the same
preflight used by the release script:

```bash
python3 scripts/release_contract.py preflight \
  --env-file /absolute/path/to/approved-production.env \
  --expected-checkout-revision "$(git rev-parse HEAD)"
```

Preflight fails without printing certificate contents when a file is missing,
inside the repository, too permissive, signed by the wrong CA, missing the
`db` or `redis` SAN, or paired with the wrong private key. The bundled services
copy this material into service-owned tmpfs; PostgreSQL rejects `hostnossl` and
requires SCRAM over verified TLS, while Redis disables its plaintext port and
requires password authentication over verified TLS. Healthchecks and
`scripts/release_smoke.sh` use those same CAs and service names.

The staging and production examples carry the same complete key set. Preflight
derives the application portion from the current `Settings` class and the
deployment portion from production Compose, so a newly added setting cannot be
silently omitted from a release environment. Every copied environment file must
name the complete contract even when an external gate remains deliberately
blank or false. Placeholder values are always rejected.

Before staging or production can start, the live path additionally requires a
configured scanner, retained trip-evidence signing keyring, approved privacy
collection reference, authenticated STARTTLS SMTP adapter, an approved HTTPS basemap build input, and complete evidence and
activity-policy inputs. D117 fixes numeric security/worker/scanner limits in code; retired email receipt
keys and phone operator approval/name/reference are not deployment prerequisites.
Phone support defaults to +2347074200080. The checked-in examples intentionally contain blanks,
false gates, and `EXAMPLE-ONLY` markers, so neither file is deployable. Replace
them only with externally approved values in the mode-0600 copy outside the
repository; never weaken preflight to make an example pass.

The basemap build URL must be exactly `PUBLIC_ORIGIN` plus `/map/style.json` (D180).
It is included in the release configuration digest, and the post-pull
`--check-images` preflight confirms that the immutable frontend artifact contains
the exact approved build input. A runtime environment value cannot replace a
different value compiled into the image.

Managed PostgreSQL and Redis are valid production configuration when their URLs
contain explicit authenticated host authorities and peer-verified TLS. The
current release, backup, restore and recovery commands are nevertheless the
bundled adapter and stop managed URLs with
`MANAGED_DATA_RELEASE_ADAPTER_REQUIRED`. Do not point those commands at managed
services or weaken verification; the later managed adapter must supply its own
backup/restore and platform evidence. No provider, hostname, certificate or
credential is supplied by this repository.

The public edge must use the repository Caddy policy unchanged unless a
security review approves a replacement. It overwrites inbound client identity
with the accepted socket peer and a generated request ID, rejects framing, and
keeps only the PWA-required geolocation, wake-lock and clipboard capabilities.

Public payment webhooks have a 1 MiB (1,048,576 bytes) body limit at Caddy and
in the application's streaming reader. Both payment callback routes reject
oversize bodies before signature verification or event persistence; chunked
requests receive the same limit. The signed original bytes are unchanged.
This is ample room for charge/transfer JSON and metadata while bounding public
unauthenticated buffering. A 413 is not a provider/payment confirmation. Public
provider delivery and deployment remain separate launch gates.

### Self-hosted Nigeria map (D180 / REQ-349)

The edge serves the street map from `MAP_DATA_DIR` (`/opt/cardvert/map`),
mounted read-only at `/srv/map`. `deploy/hetzner/build-nigeria-map.sh` fills it.

**Build by hand** (as root on the host, from a checkout of the deployed commit):

```bash
deploy/hetzner/build-nigeria-map.sh https://terraxmedia.com
```

It takes the lock in `/opt/cardvert/map-work`, fetches fonts and sprites from
OpenFreeMap only if they are missing, refreshes the Geofabrik Nigeria extract
when a newer one exists, and runs Planetiler in Docker (3 GB memory, 2 CPUs).
It then checks the archive (PMTiles v3, at least 100 MB), the fonts, the sprites
and that `style.json` fetches only from `<SITE>/map/`, moves the new
`nigeria-<UTC time>.pmtiles` into place and swaps `style.json` in one rename.
It keeps the current and previous archives and deletes older ones. Any failure
removes its temporary files and leaves the live map unchanged.

**Monthly rebuild:** install the script, template and cron file as
`deploy/hetzner/cardvert-map.cron` describes. The cron runs at 02:30 (host time) on the
3rd of each month and appends to `/opt/cardvert/map-build.log`. A failed run is
only logged; the map keeps serving the last good build, so check the log after
the run. Reinstall the script and template when a release changes them.

**Deploy order:** build the map before deploying a release that first serves
`/map/` (the style URL is compiled into the frontend image), then deploy with
`MAP_DATA_DIR` set and the new `NEXT_PUBLIC_MAP_STYLE_URL`. On the Hetzner
preview, re-check that `caddy-host.patch` still applies to the new Caddyfile.
The edge container must be recreated to pick up the new mount.

## Database backups

Create a custom-format `pg_dump`:

```bash
scripts/db_backup.sh
```

The script writes `backups/mobility_<UTC timestamp>.dump` with mode `0600` and retains the newest 14 dumps. `backups/` is gitignored. This is local pilot retention, not disaster recovery: copy selected dumps to encrypted off-host storage and test those copies regularly.

Check that a dump is readable without restoring it:

```bash
docker compose exec -T db pg_restore --list < backups/mobility_YYYYMMDDTHHMMSSZ.dump >/dev/null
```

## Restore

The restore script validates the dump before stopping writers. It restores into `mobility_restore_tmp`, validates the dump's Alembic revision, then renames databases. It never streams a restore into the live database.

```bash
scripts/db_restore.sh backups/mobility_YYYYMMDDTHHMMSSZ.dump
```

Type `RESTORE` when prompted. If the dump is at a known revision older than the checked-out head, review the intervening migrations and opt in:

```bash
scripts/db_restore.sh --upgrade backups/mobility_YYYYMMDDTHHMMSSZ.dump
```

The sequence is:

1. `pg_restore --list` pre-validates the file while the application remains up.
2. The script captures the checked-out Alembic head and previous frontend/worker state, then stops API/frontend/worker writers.
3. It restores and validates `mobility_restore_tmp`.
4. It renames live `mobility` to `mobility_pre_restore_<UTC timestamp>` and the temporary database to `mobility`.
5. With `--upgrade`, it migrates the restored database to the checked-out head.
6. It starts the API, restores the frontend and worker only when each was
   previously running, and polls the API health endpoint for up to 40 seconds.

On a failure before the first rename, the script removes the temporary database and restarts the application; the live database is untouched. If only the first rename completed, it renames the safety database back automatically. If a post-swap migration, restart, or health check fails, it retains the failed restored database as `mobility_failed_restore_<timestamp>` and swaps the original back. The error output names the stage and prints exact recovery or pruning commands. If automatic recovery itself fails, keep application writers stopped and follow the SQL printed by the script from a `psql` session connected to `postgres`.

After application and data verification, prune the retained safety database using the exact command printed by the script, for example:

```bash
docker compose exec -T db dropdb -U mobility mobility_pre_restore_yyyymmddthhmmssz
```

Restore rehearsal before release (copy the whole block from the repository
root). It uses its own Compose project and named volume, creates a deterministic
marker, proves a valid restore returns the original value, proves the retained
safety database contains the intentional mutation, compares the database
revision exactly with the single checked-out Alembic head, and proves a
truncated dump cannot change the live database. The trap removes the disposable
stack, volume, dump, and temporary files on success or failure:

```bash
(
set -Eeuo pipefail
export COMPOSE_PROJECT_NAME=mobility-restore-drill
export COMPOSE_FILE="$PWD/docker-compose.yml:$PWD/docker-compose.production.yml"
export COMPOSE_ENV_FILES="$PWD/staging.env.example"
BACKUP_PATH=""
BACKUP_DIR="$(mktemp -d /tmp/mobility-restore-drill-backups.XXXXXX)"
export BACKUP_DIR
INVALID_DUMP="$(mktemp /tmp/mobility-invalid-dump.XXXXXX)"
cleanup_restore_drill() {
  docker compose --profile full --profile worker --profile release down -v --remove-orphans || true
  rm -rf -- "$BACKUP_DIR"
  rm -f -- "$INVALID_DUMP"
}
trap cleanup_restore_drill EXIT

# Remove a volume left by an interrupted earlier rehearsal before creating data.
docker compose --profile full --profile worker --profile release down -v --remove-orphans
docker compose build api
docker compose up -d db redis
docker compose run --rm api alembic upgrade head
docker compose exec -T db psql -U mobility -d mobility -v ON_ERROR_STOP=1 \
  -c "CREATE TABLE restore_drill_marker (id integer PRIMARY KEY, marker text NOT NULL); INSERT INTO restore_drill_marker VALUES (1, 'known-before-backup');"

BACKUP_OUTPUT="$(scripts/db_backup.sh)"
printf '%s\n' "$BACKUP_OUTPUT"
BACKUP_PATH="$(printf '%s\n' "$BACKUP_OUTPUT" | sed -n 's/^Backup complete: //p')"
test -n "$BACKUP_PATH"
docker compose exec -T db psql -U mobility -d mobility -v ON_ERROR_STOP=1 \
  -c "UPDATE restore_drill_marker SET marker = 'known-after-backup-mutation' WHERE id = 1;"
printf 'RESTORE\n' | scripts/db_restore.sh "$BACKUP_PATH"

RESTORED_VALUE="$(docker compose exec -T db psql -U mobility -d mobility -At \
  -c 'SELECT marker FROM restore_drill_marker WHERE id = 1;')"
test "$RESTORED_VALUE" = "known-before-backup"
SAFETY_DB="$(docker compose exec -T db psql -U mobility -d postgres -At \
  -c "SELECT datname FROM pg_database WHERE datname LIKE 'mobility_pre_restore_%' ORDER BY datname DESC LIMIT 1;")"
test -n "$SAFETY_DB"
SAFETY_VALUE="$(docker compose exec -T db psql -U mobility -d "$SAFETY_DB" -At \
  -c 'SELECT marker FROM restore_drill_marker WHERE id = 1;')"
test "$SAFETY_VALUE" = "known-after-backup-mutation"

CODE_HEADS="$(docker compose run --rm -T --no-deps api alembic heads | awk 'NF {print $1}')"
DB_CURRENTS="$(docker compose exec -T db psql -U mobility -d mobility -At \
  -c 'SELECT version_num FROM alembic_version;')"
test "$(printf '%s\n' "$CODE_HEADS" | awk 'NF {count++} END {print count+0}')" -eq 1
test "$(printf '%s\n' "$DB_CURRENTS" | awk 'NF {count++} END {print count+0}')" -eq 1
CODE_HEAD="$(printf '%s\n' "$CODE_HEADS" | awk 'NF {print; exit}')"
DB_CURRENT="$(printf '%s\n' "$DB_CURRENTS" | awk 'NF {print; exit}')"
test "$DB_CURRENT" = "$CODE_HEAD"

docker compose exec -T db psql -U mobility -d mobility -v ON_ERROR_STOP=1 \
  -c "UPDATE restore_drill_marker SET marker = 'unchanged-after-invalid-restore' WHERE id = 1;"
head -c 64 "$BACKUP_PATH" > "$INVALID_DUMP"
if printf 'RESTORE\n' | scripts/db_restore.sh "$INVALID_DUMP"; then
  echo 'ERROR: truncated dump unexpectedly restored' >&2
  exit 1
fi
docker compose ps --status running --services | grep -qx api
AFTER_INVALID="$(docker compose exec -T db psql -U mobility -d mobility -At \
  -c 'SELECT marker FROM restore_drill_marker WHERE id = 1;')"
test "$AFTER_INVALID" = "unchanged-after-invalid-restore"

cleanup_restore_drill
trap - EXIT
)
```

## Migrations

D83 replaces the disposable development chain with root
`0106_development_baseline`. The current Lane A head is
`0113_remove_pilot_audiences`, following the driver and money simplifications.
It removes the pilot audience tables and ROI columns without changing issued
report JSON or stored artifact bytes.
Initialize a fresh PostgreSQL database with:

```bash
docker compose exec -T api alembic upgrade head
docker compose exec -T api alembic current
```

A database stamped with a removed pre-baseline revision is not an upgrade target.
Recreate only the explicitly selected disposable development/test database, then
apply the baseline and rerun the existing seed path. There is no baseline
downgrade or production-data migration: Cardvert has no live data. Do not stamp
an old schema as the baseline. Future revisions must document their own upgrade
and recovery procedure before deployment.

### Before releasing migration 0139 (D239)

The migration stops, changing nothing, when any record is still on company
credit. The release has stopped the web server by then, so the site would stay
down. Count first, while the old version still runs:

```bash
docker compose exec -T db psql -U mobility -d mobility -At <<'SQL'
SELECT 'quotations', count(*) FROM commercial_quotation_revisions
  WHERE payment_class <> 'standard_prepaid'
UNION ALL SELECT 'terms', count(*) FROM commercial_terms
  WHERE payment_class <> 'standard_prepaid'
UNION ALL SELECT 'approvals', count(*) FROM campaign_financial_authorizations
  WHERE authority_type <> 'prepaid_cash'
UNION ALL SELECT 'starts', count(*) FROM production_starts
  WHERE authority_basis = 'approved_credit'
UNION ALL SELECT 'cancellations', count(*) FROM campaign_cancellations
  WHERE disposition = 'credit_settlement_due'
UNION ALL SELECT 'settlements', count(*) FROM refund_settlements
  WHERE disposition = 'credit_settlement_recorded';
SQL
```

Every count must be 0. If one isn't, don't release: tell the owner which
campaigns are on credit.

### One active company per advertiser login (D29)

The baseline unique partial index permits at most one active advertiser
membership per login. To move an advertiser to a new company, first disable the
old membership, then create or attach the new company; preserve the old row as
history. An unexpected conflicting membership indicates an invalid database or
operator procedure, not a reason to rerun a removed migration. Record the
operator-authorized change in the operations log. The product has no transfer
screen yet (NX-13 in `issues/planning/current-state-reconciliation-2026-09-23.md`).

## Sessions, password changes, and logout

- Access tokens slide in 60-minute windows during eligible GET navigation, up to an absolute 12-hour lifetime from the original login.
- Logout calls the private BFF session-revocation route, increments the user's
  durable `session_version`, and then clears the current cookie. Every bearer
  issued before that commit is rejected on every device. A 401/403 response
  clears an already-invalid local cookie without claiming a new global
  revocation. If backend revocation cannot be confirmed, the local session is
  retained so the user can retry, the UI displays the failure, and no logout is
  broadcast to other tabs.
- A password change increments the user's `session_version`; every other token for that user is rejected immediately. The fresh token returned by the change-password flow remains valid.
- Admin-created users have `must_change_password=true` and are sent to the role-appropriate password-change screen on first login.
- Elevating an active advertiser or driver to administrator requires the acting
  administrator's current password in the user-update request. On success the
  target's durable `session_version` rotates once, so the target must log in
  again and any earlier password-reset link is unusable. A missing or incorrect
  password, stale administrator session, contained administrator, or target
  disabled before the update resolves leaves the target unchanged. Do not retry
  by removing the password field; inspect the stable error and reauthenticate
  the acting administrator where required. Elevation password guesses consume
  the normal login failure buckets; `RATE_LIMITED` requires waiting for the
  returned retry interval, while `RATE_LIMIT_UNAVAILABLE` means verification
  stopped safely and should be retried after Redis authority recovers.
- Rotating `JWT_SECRET_KEY` invalidates every current session immediately.

### Forgotten-password break glass

There is intentionally no public reset-by-email flow. For an identity-verified user, generate an Argon2 hash inside the API container:

```bash
docker compose exec api python -c 'from getpass import getpass; from app.core.security import hash_password; print(hash_password(getpass("Temporary password: ")))'
```

Open `psql`, use `\set` so the email and generated hash are quoted as values, and run the update in a transaction:

```bash
docker compose exec db psql -U mobility -d mobility
```

```sql
\set email 'person@example.com'
\set password_hash '$argon2id$...paste the complete generated hash...'
BEGIN;
UPDATE users
SET password_hash = :'password_hash',
    must_change_password = true,
    session_version = session_version + 1,
    updated_at = now()
WHERE email = lower(:'email')
RETURNING id, email, must_change_password, session_version;
COMMIT;
```

Require exactly one returned row. The session bump immediately revokes possibly compromised sessions; the user must replace the temporary password at next login. Record the operator, reason, and timestamp in the incident record. A future admin-reset endpoint may replace this procedure, but is not part of F7.

### First staff account

A fresh deployment has no staff login. After migrations, create the first
Terrax admin from the API container (REQ-208):

```bash
docker compose exec api python -m app.operations.create_staff --email ops@terrax.example --name "Ada Obi"
```

The command creates an active Super Admin (department `super_admin`, REQ-346)
and prints a temporary password once. Give it to the person privately; they
must choose a new password at first sign-in. It refuses an email that already
has an account and changes nothing. The audit log records `admin.user.created`
with source `cli` and the new login's departments. Further staff are added from
the admin portal by a Super Admin, who gives each login one or more departments
(Operations, Compliance, Finance, Customer Service or Super Admin). The last
active Super Admin cannot be suspended, demoted or moved out of Super Admin.

## Driver PWA session behavior

While tracking, the mounted PWA sends a lightweight GET keepalive every 10 minutes. Middleware can refresh a near-expiry session without downloading a full page. Keepalive errors are fail-open and retried: buffered pings remain client-side, and a later flush surfaces the existing error if the session ultimately expires. No refresh can cross the 12-hour absolute login cap, so a trip longer than 12 hours must reauthenticate.

Logout and refresh serialize on the same locked user row. If refresh commits
first, logout immediately invalidates the refreshed bearer; if logout commits
first, refresh returns `SESSION_REVOKED` and writes no refresh event. The logout
broadcast occurs only after the backend confirms revocation, then stops active
tracking in other open tabs before they navigate to the login page.

The manifest and service worker are scoped to `/driver`. The forced first-login route `/driver/change-password` stays inside that scope. The shared `/login` route does not: if a driver's session fully expires, a standalone PWA can show browser scope-escape UI until navigation returns below `/driver`. This predates F7 and needs a separate product decision about a driver-scoped login or a wider manifest scope.

## Login rate limiting

Default failure/in-flight thresholds are:

| Bucket | Limit | Window |
|---|---:|---:|
| Normalized account | 5 | 15 minutes |
| Client IP | 150 | 5 minutes |
| Platform global (alert only, never blocks) | 250 | 5 minutes |

Successful login deletes the account counter and refunds its IP reservation. Only rejected sign-ins and wrong current-password proofs increment the global alert counter; successful or in-flight attempts never consume its notify-once marker. Redis/Lua reserve errors return `503 RATE_LIMIT_UNAVAILABLE` with `Retry-After` before password verification; a refund failure after valid credentials is warning-only and may overcount until TTL expiry. A failure-alert storage error is warning-only and does not change the credential rejection. The login form presents backend `429` responses and the retry delay.

Password-change attempts share the same buckets so a stolen session cannot brute-force the current password: a wrong current password keeps its reservation and is audited as `auth.password.change_failed`; proving the current password refunds it. Limit transitions appear as `auth.password.change_rate_limited`.

With client-header trust disabled, FastAPI uses its direct socket peer. Browser login calls arrive through the BFF, so they share the Next server's IP bucket. An unauthenticated attacker sustaining roughly 150 junk form submissions per five-minute window can therefore block all web-UI logins. The per-account bucket remains the primary credential-guessing control in this topology. Repeating `auth.login.rate_limited` records with `bucket=ip` in `/admin/audit` identify this condition. The platform-global bucket never refuses a sign-in: when 250 confirmed failures accumulate within five minutes the API logs one ERROR, "Login failure volume reached the global alert threshold", per window, which Sentry records as an event when `SENTRY_DSN` is configured; it writes no audit row. Treat that alert as a sign of a distributed guessing attempt and block the source at the edge.

Clear only login limiter keys during an approved lockout response:

```bash
docker compose exec -T redis sh -c "redis-cli --scan --pattern 'ratelimit:login:*' | xargs -r redis-cli DEL"
```

This is temporary relief, not a substitute for blocking the source at the edge. Do not flush unrelated Redis data.

### Production trusted-edge authority

The production Compose topology trusts login client-IP headers from exactly two
fixed peers on the dedicated `10.255.254.0/24` application network: the
frontend `10.255.254.10/32` (browser logins relayed by Next) and the edge
`10.255.254.20/32` (the native driver app's route, D177, which reaches the API
directly). `LOGIN_RATE_LIMIT_TRUSTED_PROXY_CIDRS` must be exactly
`10.255.254.10/32,10.255.254.20/32`; update a host's environment file to that
value in the same deploy that ships the native route. Release preflight rejects
disabling the relay/trust pair, any other CIDR list, or moving either address.
Driver sign-up and company registration trust the same two peers, so each
visitor is limited by their own address (D216); both read these settings: set
`DRIVER_REGISTRATION_RATE_LIMIT_TRUST_CLIENT_IP_HEADER=true` and
`DRIVER_REGISTRATION_RATE_LIMIT_TRUSTED_PROXY_CIDRS=10.255.254.10/32,10.255.254.20/32`.
Preflight rejects any other value, including in `PREVIOUS_ENV_FILE`, so update a
host's environment file in the same deploy that ships this setting. Do not
copy this authority to a different topology without a new edge review. Its
required invariants are:

1. A public reverse proxy is the only client entry point and derives client identity from its accepted TCP socket peer, not from a client-supplied forwarding header.
2. The proxy discards the inbound `X-Client-IP` value by overwriting it from the accepted socket peer, and does not preserve a client-supplied `X-Forwarded-For` value.
3. Next passes only that proxy-created value through the login action; it never parses `X-Forwarded-For` itself.
4. Both API `8000:8000` and frontend `3100:3000` host mappings are unpublished. Postgres and Redis mappings are also unpublished.
5. `LOGIN_RATE_LIMIT_TRUSTED_PROXY_CIDRS` contains only the exact peers FastAPI sees directly: the BFF container and, for the native driver route, the edge container. An empty allowlist means trust nobody.
6. A test proves forged direct headers cannot select a limiter bucket and distinct edge socket peers do receive distinct buckets.

If any condition is absent in a replacement topology, stop release rather than
falling back to a shared browser-login bucket. The browser-to-API path is
`browser → edge → Next/BFF → FastAPI`, and the driver app's path is
`app → edge → FastAPI` for the allowlisted calls only; FastAPI trusts the value
only when its direct peer is one of those two exact `/32` addresses. The edge
overwrites `X-Client-IP` from the socket peer on every route.
Driver-registration header trust remains off (REQ-343's last stage adds only
the edge's `/32` there, with its own review).

## Post-trip processing worker

The `worker` service runs an arq worker (`arq app.jobs.worker_entry.WorkerSettings`) that completes the pipeline for **sealed** trips (D15 — a trip seals at end when the client watermark is satisfied, when a late batch completes it, or via the seal sweep after `TRIP_SEAL_GRACE_SECONDS`; the money chain never runs on merely-ended trips): analytics and fraud flags, one current-formula impression estimate, and one current-formula payout calculation plus its ledger entry. It fills missing stages and refreshes an existing impression estimate when its analytics or open-fraud inputs are stale; it never rewrites a historical payout, and old-formula analytics must be recomputed through the admin endpoint. Work arrives two ways: a fail-open enqueue after each seal commit, and a periodic sweep that derives due (sealed) trips from Postgres. A sibling seal sweep on the same cadence force-seals ended trips past the recovery grace and logs `job=seal_ended_trips sealed=... enqueued=...`. The strict entry module rejects a missing `REDIS_URL` before arq constructs a worker or opens a socket.

```bash
docker compose up -d worker
docker compose logs -f worker
docker compose stop worker
```

The same worker runs `sweep_ready_assignment_starts` every `WORKER_SWEEP_INTERVAL_MINUTES` (REQ-346 round 2, amends D116): it starts each accepted job whose campaign has started (not cancelled or ended) and that has approved installation photos (its newest approved revision, even while replacements are in review), through the same transaction as a staff activation with no staff actor (audit actions `system.campaign_assignment.activated` and `system.campaign.activated`). Each job runs in its own transaction; a job refused by any activation check (funding, production, eligibility, a suspended or disabled driver login, exclusivity) rolls back with no reservation and stays on Operations' Jobs to start list. Each run walks the list oldest photo approval first in pages of 100, past blocked jobs, and stops after 1,000 attempts; the rest wait for the next run. The job result reports `started` and `blocked` counts; a persistent `blocked` count is work for Operations or Finance, not a worker fault.

`sweep_earned_paintings` runs at the same interval (REQ-410, D234): it sends Operations one notice for each twelfth campaign a driver completes and reports `milestones_noticed`. A milestone nobody could be told about is sent on a later run.

The worker publishes no host port. Settings: `WORKER_SWEEP_INTERVAL_MINUTES` (default `5`; must be a divisor of 60 between 1 and 60 — anything else fails Settings validation at startup), `WORKER_SWEEP_BATCH_SIZE` (default `25` trips per sweep), and `TRIP_SEAL_GRACE_SECONDS` (default `600` — how long an incomplete/legacy trip end waits for late GPS batches before the seal sweep finalizes it).

REQ-180 adds immediate `scan_file` and `deliver_email` jobs after successful outer
database commits. Enqueue is bounded to one second per commit and fails open to
the durable sweep; no provider runs in the API process. Files remain quarantined
until clean, and early scan replays respect `next_scan_at`. Email claims, retries
and current recipient permissions remain authoritative. Deterministic job IDs
deduplicate queued/running work; `keep_result=0` permits later catch-up.

Set `PUBLIC_ORIGIN`, `PASSWORD_RESET_PUBLIC_URL` and
`DRIVER_ACCOUNT_SETUP_PUBLIC_URL` to the actual browser origin and corresponding
`/reset-password` and `/driver-account-setup` pages. Local compose defaults use
`http://localhost:3000`; when using a demo tunnel, override all three together.
Both emailed links carry the one-time token after `#` (D163/REQ-316), so it
never reaches server or proxy logs. If either URL contains a `#`, the email is
not sent. It fails with the safe code `password_reset_public_url_invalid` or
`driver_account_setup_public_url_invalid`, and you fix the setting. An unset
`PASSWORD_RESET_PUBLIC_URL` fails with `password_reset_public_url_missing` in
every environment, including local. Local compose and `.env.example` set it.
`DRIVER_ACCOUNT_SETUP_PUBLIC_URL` is a required release value (D106): without
it an approved driver's email cannot carry a link. The link works once, for 24
hours (`DRIVER_ACCOUNT_SETUP_TTL_SECONDS=86400`). If the setup URL is missing,
the email asks the recipient to contact Terrax for a replacement link and never
includes a bare token. D108/REQ-211 removes daily display proof and its configuration.
Trip start requires current staff-approved weekly installation photos, not a daily photo.
Driver applications, website enquiries and installation photos need no
deployment switch. An account-name lookup does
not verify a payout account: when it is unavailable, D89 permits staff to make a
small test transfer and record its bank reference. Only the trimmed reference's
hash is retained; the exact bank version and first-manual-payout rules still apply.

| Failure | Effect | Recovery |
|---|---|---|
| Redis down at trip end | Trip end still returns 200; API logs a `event=trip_enqueue_failed` warning | Sweep completes the trip within one interval |
| Redis data loss (flush, restart) | Queued jobs lost | Sweep re-derives all due work from Postgres |
| Worker down | Ended trips accumulate unprocessed | Start the worker; sweeps drain the backlog in batches |

Watch for `job=process_trip trip_id=... overall=... stages=...` per enqueued trip and `job=process_unprocessed_trips selected=... processed=... partial=... failed=... skipped=...` per sweep. A non-zero `failed` count, with a stackful log and a Sentry event per failure when a DSN is set, means trips need operator attention. Savepoint convergence handles the six known uniqueness races inside the write services; any integrity error that escapes those services is a real failure and remains visible.

The sweep reads due-work facts only from Postgres and attempts at most one keyset page per occurrence (`WORKER_SWEEP_BATCH_SIZE`, 25 trips by default). Its last `(ended_at, trip_id)` cursor is a disposable Redis traversal hint: the next occurrence resumes at the following page, and a short or empty page clears the cursor so the subsequent occurrence wraps to the oldest due trip. Redis loss merely restarts that traversal; it cannot mark work complete. Therefore a corrupt prefix can consume one occurrence but cannot permanently starve healthy trips behind it.

Positive current-formula payout calculations missing ledger entries are money-invariant repair work. The sweep selects them even when analytics is on an old formula, heals every missing ledger for the trip, and audits all created ledger IDs. Zero, blocked, and insufficient-data calculations remain terminal. Old-formula analytics otherwise blocks impressions and payouts until the admin recompute endpoint writes the configured formula. Downstream rows carry source fingerprints; changed analytics requires an estimate refresh, and a payout whose source fingerprint changed fails clearly with `PAYOUT_CALCULATION_STALE` instead of rewriting historical money.

Each trip run reads one timestamp from the database clock and injects it through analytics, impression, and payout services. This keeps the worker path frozen-time testable and prevents stages in one run from acquiring unrelated application-clock timestamps.

**Money model.** The payout stage uses the accepted, frozen `payout_v5`
weekly amount and signed v2 evidence (D230). A trip waits for the driver's
earlier trips of the same week; one still unpriced 24 hours after it sealed
raises a Finance alert. Corrections cover one driver and one week and never
silently rewrite accepted money. The worker also owns location-ping
partition premake, coverage alarms and audited retention, so it is mandatory in
every deployed environment.

## Manual money operations (D112–D114 / REQ-213)

One active admin may prepare, approve and reconcile a manual payout batch and
approve/apply a correction. Enter a reason for each action; the audit records
it. Check the current net amount, destination and verified provider result.
The first payout to a new bank account stays manual; held or flagged pay never
auto-releases. A stale correction must be prepared again.

Record an overpayment as a manual negative adjustment on the original trip,
with a reason and the actual Nigeria day (choose one for a cross-midnight trip).
It appends a ledger entry and never edits paid history. Under D146 / REQ-260/262,
the deduction only corrects that trip, never a fine: worth is
`max(recomputed pay − manual deductions, 0)` and debt is
`max(S − W, 0)`, where `W` is trip worth and `S = cash paid + offsets funded − offsets received`. Payable is `max(released worth − S, 0)`, less reserved and in-flight amounts (floored at zero). Recompute preserves the manual deduction. Actual
overpaid cash is recovered from the next eligible payout(s), using final
audited noncash offsets; a fully offset credit settles without a batch.
Uncertain or already claimed transfers must be verified by their existing
reference before any new submission. Partial corrected cash can settle a trip;
the Paid display follows actual verified cash against net earned pay.

Drivers see "₦X paid · ₦Y to be deducted" until recovered, then plain net, with
deductions dated to the corrected Nigeria day and labelled Deduction without
staff notes or metadata (D140/D146 / REQ-256/262).

Manual receipt handling records then confirms the exact expected amount and
currency before allocation. Mismatches remain recorded. Budget checks retain
D104's accepted-price exception, 80/95 warnings and strict-above-100 pause;
resume requires a reason and changed funding/budget facts. No automatic resume.
A budget pause is the only pause: there is no operational pause or resume
(REQ-346 round 2).

Late GPS uploads are admitted before pay has been calculated for any affected
Nigeria day. Otherwise the signed acknowledgement drops the batch and the
audit records it, without storing its coordinates or repricing pay. There is
no staff apply/discard step. Review pay-changing flags directly as confirmed
or dismissed; confirmation keeps the hold and never creates an automatic debit.

### Reversing a payment (REQ-325 / D164)

When you reverse a receipt, choose why:

- **Returning it to the advertiser.** The money is real, and you are sending it
  back. Then record the refund with its bank or Paystack reference.
- **Money never arrived or was taken back.** Use this for a bounced transfer, a
  receipt recorded by mistake, or a lost card chargeback. Cardvert lowers the
  cancellation's "Refund still due" by that payment's share. It refuses any
  refund from it.

If a chargeback arrives after you already refunded that payment, open the
reversed receipt and use **Payment not received**. The closeout then shows the
amount owed back by the advertiser. Recover it outside Cardvert. Cardvert
doesn't yet record the repayment.

After a cancellation where the advertiser is owed a refund or paid nothing,
Cardvert refuses new payments on that campaign. Don't record a bank transfer
that arrives after that; return it to the advertiser. A late online payment is
kept unassigned and listed under **Online payments not applied to this
campaign** on the campaign's billing page. An earlier online overpayment that
was never applied appears there too. Return each one outside Cardvert (for
example a Paystack refund), then reverse it there as "Returning it to the
advertiser".

Refunds can only come from payments that counted towards the cancellation's
refund, and each is capped at what that payment counted.

## Paystack setup (REQ-324)

Cardvert uses one Paystack **secret key** for checkout, payouts (Transfers) and
webhook signatures. There is no separate webhook secret.

- **Test or live key.** Settings refuse a live key (`sk_live_`) outside
  `ENVIRONMENT=production`, and a test key (`sk_test_`) in production.
- **Server settings.**
  - `PAYSTACK_SECRET_KEY`.
  - `PAYSTACK_CHECKOUT_RETURN_URL`, which must be `PUBLIC_ORIGIN` +
    `/advertiser/billing/paystack/return` outside local.
  - A blank key turns online payment and Paystack payouts off.
- **Paystack dashboard → Settings → API Keys & Webhooks.**
  - Set the webhook URL to `https://<public host>/api/v1/webhooks/paystack`.
  - Set the callback URL to the same return URL.
  - Test mode and live mode each have their own key and webhook URL.
- **The webhook needs the API, not the website.** Paystack must reach
  FastAPI's `/api/v1/webhooks/*`. In production, the Caddy edge forwards that
  path to the API. A tunnel or proxy that points only at the website returns
  404 to Paystack, and payments then confirm only when the advertiser comes
  back to the site.
- **Check after any change.**
  1. Make one test payment with a Paystack test card.
  2. In the dashboard, check that the webhook delivered with status 200.
  3. Check that the invoice shows the payment once.
- **Payouts.** Transfers must be on in the Paystack account. Automatic payouts
  stay paused until finance enables them.

## Location-ping data lifecycle (S4)

`location_pings` is range-partitioned by UTC month on `recorded_at`
(baseline `0106_development_baseline`, including the bounded partition
`location_pings_legacy`). Three daily worker crons own the
lifecycle — **running the worker is mandatory in production from S4
onward** (`docker compose --profile worker up -d worker` in the production
topology): retention enforcement is a legal obligation, and partition
premake prevents a write outage on the hottest table.

| Cron | What it does | Settings |
|---|---|---|
| `premake_ping_partitions` | Idempotently creates monthly partitions covering the current UTC month through now + `PARTITION_PREMAKE_MONTHS` (default 4). Coverage-based, so it coexists with the legacy partition. Runs the coverage check inline afterward. | `PARTITION_PREMAKE_MONTHS` |
| `check_ping_partition_coverage` | Alarms when no partition covers now + 1 month: logs `status=uncovered`, captures to Sentry, and fails the job. | — |
| `purge_expired_ping_partitions` | Drops partitions whose entire range is older than `PING_RETENTION_MONTHS` (default 12), with append-only evidence in `data_purge_audit`, then deletes ping batches that have zero remaining pings and are older than the window. Concurrent runs no-op via an advisory lock. | `PING_RETENTION_MONTHS` |

**Monitoring (both detectors must be wired):**

- Point uptime monitoring at `GET /api/v1/health/partitions` — 200 with
  `covered_until` when a partition covers now + 1 month, 503 `degraded`
  otherwise (also 503 if the table is not partitioned). This catches a dead
  worker; do not fold it into `/ready` (a month-out coverage gap must not
  drop live traffic).
- Alert on Sentry events from `check_ping_partition_coverage` /
  `premake_ping_partitions` failures.

**Purge evidence.** Every purge writes `data_purge_audit` lifecycle rows:
`purge_started` (with row count, range, retention config) commits **before**
any destruction; `dropped` commits atomically with the `DROP TABLE`; a
partial unique index allows exactly one `dropped` row per partition;
`detach_finalized` records recovery of an interrupted concurrent detach.
The table is append-only — never UPDATE or DELETE it. An interrupted run
honestly shows `purge_started` without `dropped` and the next daily run
completes it. Recovery is deliberately gated: a pending detach is FINALIZEd
only when a matching `purge_started` row exists **and** the partition is
still retention-expired under current settings — anything else (a manual
detach, a widened retention window) is refused with an error log
(`pending_detach=... outcome=refused`) plus a Sentry event, and the run
skips all destruction (partition sweep and batch purge) until an operator
resolves it, because a pending partition is invisible through the parent
and purging around it could cascade-delete retained pings. Standalone
partition tables require consistent, complete month bounds reconstructed from
the immutable trail and revalidated against current retention before DROP.
Missing, conflicting or still-retained bounds block the whole run with
`outcome=refused orphans=...` and `purge_blocked_reason=refused_detached_orphan`.
Existing `dropped` evidence for a present table also fails closed. Investigate
the table's identity and lawful retention authority before any recovery action;
never fabricate or rewrite purge evidence to unblock deletion.

**Backups respect retention (§24.2.5):** backup rotation must stay ≤ 35
days so purged pings age out of backups automatically. The local
`scripts/db_backup.sh` enforces both newest-14 and age-at-most-35-days bounds;
`BACKUP_RETENTION_DAYS` may narrow that age but cannot exceed 35. Keep approved
encrypted off-host copies on the same or a shorter bounded rotation. Terrax staff handle privacy requests manually across the affected stores until a lawyer sets rules (D110).

| Failure | Effect | Recovery |
|---|---|---|
| Worker down for days | Coverage shrinks; `/health/partitions` 503s ~1 month before writes would fail | Start the worker; premake catches up idempotently (4-month horizon ≈ 3 months of headroom) |
| `no partition of relation found for row` on ping insert | Coverage exhausted (both alarms ignored) | Start worker or run premake once; the insert path recovers immediately — no data was lost, the write was rejected |
| Retention crash mid-run | `data_purge_audit` shows the interrupted state | Next daily run recovers (evidence-gated FINALIZE + evidenced-orphan drop); no manual SQL needed |
| Purge job logs `pending_detach=... outcome=refused` | A pending detach lacks purge evidence or is no longer retention-expired | All destruction pauses. Reconcile exact catalog bounds, immutable evidence and current retention authority; preserve retained data and obtain an explicit recovery decision if those sources conflict. Manual FINALIZE alone does not authorize DROP. |
| Purge job logs `outcome=drop_refused` (run fails) | `dropped` evidence already exists for a table that is present again | Manual investigation — the evidence cannot account for the table; the job fails closed and retries daily |
| Purge job returns `refused_detached_orphan` | A standalone `location_pings_*` table has missing/conflicting bounds or remains within current retention | All destruction pauses. Resolve identity and retention authority without altering immutable evidence; a table name alone never authorizes deletion. |

## Local Playwright reset and overrides

Ordinary Playwright CI runs each project with one worker on its own fresh stack,
because the specs share mutable demo accounts and flags. Use a disposable Compose project, fresh demo
data and the synthetic E2E authority override; concurrent-user correctness is
also checked with dedicated PostgreSQL overlap tests. For local demo data only:

```bash
docker compose down -v
export LOGIN_RATE_LIMIT_ACCOUNT_MAX_FAILURES=50
export LOGIN_RATE_LIMIT_IP_MAX_FAILURES=500
export COMPOSE_FILE=docker-compose.yml:frontend/e2e/support/docker-compose.e2e.yml
docker compose up -d
docker compose exec -T api alembic upgrade head
docker compose exec -T api python -m app.seeds.demo
cd frontend && npm run test:e2e
```

The volume reset is destructive and is for local demo/e2e data only. CI uses a fresh database and applies the same rate-limit overrides. If a previous local run filled a bucket, use the targeted Redis command in the rate-limit section.

## Demo seed

`python -m app.seeds.demo` introspects the live Alembic head and is deterministic and append-only for a given seed namespace. Rerunning it must not duplicate trips or rewrite existing ledger amounts. `F7_SEED_MAX_TRIPS_PER_DAY` controls density: local default `2`; CI uses `1` so its deterministic key set is a strict subset. Staging is in the seed's production-environment denylist, so setting `ALLOW_DEMO_SEED` alone does not permit a staging seed. Do not weaken that guard without written approval and a disposable database.

**Repairing campaign review history on an already seeded database.** Starting a job needs the campaign's approved review. Older seeds wrote approved, active and paused campaigns without one, so their new jobs could never start. Without reseeding, run this inside the API container with the same environment as the seed:

```bash
docker compose exec -T -e ALLOW_DEMO_SEED=true api python -m app.seeds.campaign_reviews
```

It only touches campaigns the seed wrote (their metadata has `demo: true` and a seed version, `slice_12_v1` or `f7_rich_v1`) that are approved, active or paused and have no review history at all. A campaign anyone created through the app, or one with any review event (a submission, a rejection), is never touched. For each such campaign it writes two `campaign_review_events` rows: the advertiser's submission (with the campaign's review snapshot), dated at the campaign's creation, and the approval bound to it, an hour later, by the seeded Operations login. It writes nothing else. A second run writes nothing. The demo seed runs the same step at its end.

Measurements from the 12 Jul 2026 local Docker/PostGIS verification host:

| Path | Density | Budget | Last measured |
|---|---:|---:|---|
| Compose-style clean seed | 1 | 4 minutes | 5.66 seconds (178 F7 trips) |
| Backend PostGIS seed tests | 1 | 10 minutes | 26.80 seconds (12 tests) |
| Local comparison | 2 | Informational | 8.27 seconds (318 F7 trips) |

Re-measure on the hosted CI runner after the first workflow run. If density 1 exceeds budget there, reduce the CI rolling window or share a module seed as specified by the tests; do not change the local default or legacy objects merely to hide runtime.

## Feedback button for test versions (REQ-336 / D172 / D173)

Switch it on only for a preview or staging host; production refuses it.

1. Set `FEEDBACK_ENABLED=true` for the API and worker.
2. Rebuild the frontend image with the build argument
   `NEXT_PUBLIC_FEEDBACK_ENABLED=1` so the button shows on every page.
3. Restart the stack, then open `<site>/feedback`. It has no password (D173):
   anyone with the URL can read every note and screenshot and mark notes
   resolved, so use it only on hosts that hold synthetic data.

To switch it off, set `FEEDBACK_ENABLED=false` and rebuild the frontend without
the build argument; every feedback route then answers 404. Stored notes stay in
`project_feedback_items`; no retention job deletes them yet. Submit needs Redis
and answers 503 without it.

## Sentry-ready error tracking

All hooks are inert when their DSN is empty. No Sentry account is created by this repository.

- FastAPI uses runtime `SENTRY_DSN`, with tracing disabled and default PII collection off. Restart the API after changing it.
- Next server instrumentation uses runtime `SENTRY_DSN`. Restart the frontend after changing it.
- Browser instrumentation uses `NEXT_PUBLIC_SENTRY_DSN`, which Next.js inlines at build time. For the containerized frontend, set the value and rebuild: `NEXT_PUBLIC_SENTRY_DSN=... docker compose build frontend`. A restart without a rebuild does not enable or change browser reporting.
- Local `npm run dev` reads `frontend/.env.local` at dev startup.
- Removing a browser DSN also requires rebuilding the image. No source-map upload token is configured.

Confirm an inert build before enabling a real DSN, use a non-production/dummy DSN for a controlled exception, and check that neither request bodies nor credentials appear in captured events.

## Private file and KYC incidents

Production storage, malware scanner and key-custody selections remain external
deployment inputs. The local MinIO, ClamAV and keyring adapters prove the
provider-neutral contracts; they are not production-provider approval.

Unfinished company registrations are deleted by the daily
`purge_expired_company_registrations` worker cron once their 7 days are up.
A run that deletes any appends one `company_registrations_purged` row with
the count to `data_purge_audit`.

KYC file retention is fixed at six calendar months in code (D119 / REQ-218,
client item 17, owner confirmed 20 October); there is no setting to configure.
The worker runs the purge once daily. An active admin can run the dry-run and
reconcile its eligible count before manual execution:

```text
POST /api/v1/admin/operations/file-kyc-retention
{"dry_run":true,"reason":"approved_retention_review_reference"}
```

A rejected or expired submission becomes eligible six calendar months (same
time of day, month-end clamped) after it stopped being in use (D215); upload
time does not count. That moment is the review decision that rejected it; for a
car approval ended by the scheduled expiry sweep, the approval's own end date;
for a car approval a staff expiry decision ended early, that decision; and for a
version created by an identity key rotation, the original version's decision.
The deletion worker checks the same deadline again before deleting each KYC
object, so a receipt queued too early waits. Pending and approved submissions
remain untouched. Execution commits payload clearing,
document detachment, redacted audit authority and object-deletion receipts before
calling storage. Immutable review decisions and their minimal submission identities
remain. Shared files referenced by KYC, vehicle, campaign, installation, display
proof or reports remain. Storage errors leave durable pending cleanup; they do
not restore retired NIN or vehicle snapshots. Resume the stored-object deletion
worker after recovery and reconcile every receipt to `completed`. Legacy KYC
receipts whose payload has not retired wait for the current-policy retention
sweep. Never manually mark a receipt completed or restore a purged payload.
KYC object cleanup removes and verifies every exact-key version and delete
marker. Remaining versions leave pending authority and a durable
`storage_object_remains` failure for retry; a delete marker alone is insufficient.
Migration 0087 downgrade refuses any retained purged identity.

| Failure | Fail-closed effect | Recovery evidence and action |
|---|---|---|
| Scanner unavailable or timing out | File stays quarantined; confirmation, download, creative/KYC use and approval cannot treat it as clean | Restore the configured scanner, verify the worker records a successful clean scan for the same stored-file ID, then retry the blocked workflow. Never edit scan status manually. |
| Private storage unavailable | Upload confirmation, reads and retention object deletion return unavailable; no public URL or false completed-object receipt is allowed | Restore the configured storage endpoint/credentials, verify a private signed read and an unsigned denial, then resume the bounded deletion worker. Already-absent objects are idempotent successes; verify all durable receipts complete without restoring payloads. |
| Active key unavailable or ciphertext authentication fails | NIN/bank reveal, new encryption and rewrap fail; masked records remain readable but plaintext is never substituted or logged | Restore the exact approved key version through the custody adapter and rerun a masked/reveal check under an audited purpose. If the key is irrecoverable, preserve the ciphertext and escalate to the privacy/security owner; do not overwrite it with guessed data or a new identity. |
| Retention policy absent or invalid | Scheduled deletion is disabled and an execution request returns `FILE_KYC_RETENTION_POLICY_REQUIRED` | Obtain the missing legal/privacy decision, record its production configuration reference, configure the approved positive day count, run dry-run, then execute only after reconciliation. |
| Concurrent retention run | One PostgreSQL advisory-lock holder proceeds; another reports `lock_acquired=false` and deletes nothing | Let the holder finish, inspect `file_kyc.retention_executed` audit counts, then rerun normally if eligible records remain. |

Incident records must identify the environment, stored-file/submission IDs,
time window, observed error code, operator and recovery evidence. Do not include
filenames, NIN, bank values, object credentials, ciphertext keys or scanned
file contents. Whole-platform breach, ROPA and DSR handling remains owned by
W3-00A/B.

## Report publication cleanup

New publication writes have durable receipts before any storage call. Cleanup must
not run to completion while a receipt is `registered` or `uncertain`. A lease expiry,
worker restart, successful later generation, empty GET or delete marker does not
prove an earlier request cannot still write. The worker reports the unresolved count
and continues safe cleanup of later generations. Restore storage for definitively
settled calls and verify deletion of every version and marker of both exact keys.

Inventory `report_publication_writes` where state is not `settled`, joined to
`report_publication_intents`. The baseline enforces durable write receipts and
a default-free write-protocol marker. An unresolved receipt, including any
`legacy_untracked_write` recovered from an archived dataset, is not verified
absence. Preserve receipts and publication history. Obtain provider
request/transport settlement evidence and an independently reviewed
reconciliation procedure before resolving uncertainty. Never edit receipt state,
infer settlement from object absence, broaden bucket permissions or drop the
receipt table. An image without the current write contract is not a compatible
publisher. Disposable pre-baseline databases are recreated as described above;
there is no historical rollout/backfill step to execute.
Production versioning/IAM/CORS and real provider fault evidence remain release gates.

## Secret rotation

Keep secrets in the host/platform secret store, not Git or image layers. Rotate one dependency at a time and retain a tested rollback value until health checks pass.

1. Take a database backup and record the current deployment revision.
2. Rotate the database password in Postgres, update `POSTGRES_PASSWORD` and `DATABASE_URL`, recreate API/database services as required, then check readiness.
3. Rotate Redis authentication and its TLS certificate/key/CA material together in the private topology, update the verified `REDIS_URL`, then test limiter degradation and recovery. Rotate PostgreSQL TLS material with its matching URL/CA authority in the same deliberate one-dependency-at-a-time manner.
4. Rotate `JWT_SECRET_KEY` during a communicated window. This intentionally logs out every user immediately.
5. Rotate Sentry DSNs at runtime for servers; rebuild the frontend for `NEXT_PUBLIC_SENTRY_DSN`.
6. Revoke the old value only after API health, login, tracking, and admin checks pass.

## Common failures

| Symptom | Check | Response |
|---|---|---|
| API not ready | `docker compose logs api db`; `/api/v1/health/ready` | Confirm PostGIS is running and migrations are at head; do not repeatedly restart the database during recovery. |
| `password authentication failed` | Database and API secret versions | Restore a matching `POSTGRES_PASSWORD`/`DATABASE_URL`, then rotate deliberately. |
| `relation ... does not exist` | `alembic current` versus `alembic heads` | Stop new writers, back up, and run reviewed pending migrations. |
| All web logins return 429 | `/admin/audit` rate-limit transitions and Redis TTLs | Block the attacking source at the edge; clear only `ratelimit:login:*` keys if approved. |
| One account returns 429 | Normalized account bucket and retry time | Wait for expiry or clear the targeted limiter keys after verifying identity; do not disable the limiter globally. |
| Redis unavailable during login/password change | `503 RATE_LIMIT_UNAVAILABLE`, API warning logs, `/api/v1/health/ready` | Restore authenticated TLS Redis, confirm its script and worker-heartbeat components are `ok`, then retry. Do not bypass the limiter. |
| Driver pings stop flushing | Device network, tracker error, 12-hour cap | Keep the app visible, preserve buffered pings, reauthenticate if the absolute cap passed, and retry. |
| Restore stops after a rename | Script's stage/recovery output and database names | Keep writers stopped; follow the exact printed recovery SQL. Never drop the safety database first. |
| Browser Sentry remains silent | Image build arguments | Rebuild with `NEXT_PUBLIC_SENTRY_DSN`; a container restart is insufficient. |
| Local e2e assertions drift | Persistent demo/e2e records | Reset only the intended local Compose volumes, reseed, and rerun with test rate limits. |

## Scheduled job check-ins and Finance health (D82)

The pilot has no audience producer, export or ad-platform job (D115/REQ-214).
Report publication and all retained worker check-ins continue independently.

Every `WorkerSettings.cron_jobs` entry emits `in_progress`, then `ok` or
`error` (including cancellation, and a run that finished but reported an
unexpected error), to `cardvert-<job-name-with-hyphens>`. Its
UTC schedule accompanies the start check-in, with five minutes of check-in
margin and a 60-minute maximum runtime. Sentry is inert without a configured
DSN. This implementation creates no account and requires no local provider call.
A missing or error check-in requires checking worker health, queue and safe job
logs, then the relevant recovery procedure; never blindly resend money.

`sweep_business_health` runs every five minutes, even when automatic payouts
are off. Alerts appear in Finance's automatic-payout alerts and notify all active
admins under D38e. Each check creates at most one alert per UTC date; a persistent
problem can recur tomorrow. Recovery creates no alert and never resolves an
existing item. Finance records investigation and manually resolves it. Counts
are capped at 1,000 (shown as 1,000+); inspect the relevant operator worklist.

| Check | Threshold and response |
| --- | --- |
| Stuck payouts | Submitted lines or unresolved submission intents with no durable progress for more than 60 minutes. Review the frozen payout and intent/reconciliation evidence; use existing recovery controls, never create a duplicate transfer. |
| Unprocessed webhooks | Payment or payout events over 15 minutes old with no successful terminal processing attempt, including failed retries. Check worker errors and retry through the existing event processor. |
| Paused payouts | Finance pause has remained on strictly longer than 24 hours. Confirm the reason and ask the authorized Finance operator to resume only after investigation. |
| GPS rejection spike | At least 20 authenticated attempts in the preceding 15 complete UTC minutes and at least 25% with time/accuracy/speed rejection, including partial rejections and retries. Investigate device clocks/accuracy and service health without copying routes or identities into monitoring. |
| GPS telemetry unavailable | Redis unavailable, invalid counters, no observations, or a recorded counter-write failure affecting that window. A quiet window is unknown rather than proof of successful ingestion. Check Redis and safe `gps_health_telemetry_unavailable` logs; this never changes ingestion acceptance. |
| Stale trips | Active trips without accepted ping/start activity for more than 30 minutes, or ended unsealed evidence past grace that has not been terminally adjudicated. Review the trip/evidence worklist; do not seal or reprice manually. |
| Partition coverage | Existing coverage service cannot prove contiguous coverage through now plus one month. Follow the partition premake/recovery procedure above. |
| Email failures | Terminal email failure within the last 24 hours, or pending email older than 15 minutes. Inspect safe failure codes and outbox/provider evidence; preserve idempotency when recovering. |

Redis stores only `cardvert:health:gps:<UTC-minute>` with integer attempts and
rejected counts, expiring after one hour. No trip, user, IP, coordinate or payload
is included. A failed counter write independently creates/updates the existing
UTC-daily Finance item with `counter_incomplete_until`, an operational UTC time
through the failed minute leaving the window. Other workers and restarts honor
it even when Redis recovers or Finance resolves the item. It contains no request
identity or payload and remains operational failure evidence with that alert;
it is not a retained counter. Concurrent failures extend the time without
creating duplicate notices. If both Redis and the database are unavailable,
`gps_health_failure_signal_unavailable` means the durable outage signal could
not be stored: investigate these safe logs alongside the Cron failure signal.
These operational thresholds do not alter product or money rules.

**Lock-busy items (REQ-317).** The scheduled-report sweep runs two minutes
after the five-minute sweeps, so their database locks rarely overlap. When an
item still meets the 10-second lock timeout (PostgreSQL 55P03), the sweep
rolls it back, counts it as `busy` and logs it at info, with no Sentry error.
Trip processing defers itself with an arq retry. A later sweep picks the item
up, and nothing is lost. A `busy` count that stays high across many sweeps
points to a long-held lock. Investigate it, but never resend money or reprocess
a trip by hand.
