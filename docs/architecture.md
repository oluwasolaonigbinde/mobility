# Cardvert System Architecture

The design rules Cardvert is built to. Read the **Core** part before any
change, **Where code lives** (section 12) when placing new code, and a
**domain** section only when the change touches that domain.

- Every rule here is true of the code today. A wrong rule is a bug: fix it in
  place in the same change.
- **Amendment rule (D186):** this file changes only when a design rule changes,
  and the change edits that rule where it stands: no changelog, no amendment
  entry.
- Records written before 7 Dec 2026 cite sections ("§N") of the old file,
  [archive/architecture-v1.193.md](archive/architecture-v1.193.md): history,
  not a rule source.
- Product rules the client sets live in [client-decisions.md](client-decisions.md)
  by topic; formal decisions in [decisions-log.md](decisions-log.md). Where
  this file and a later D-row disagree, the D-row wins and this file is fixed.

---

# Core

## 1. Purpose and pilot scale

A mobility advertising platform for Nigeria: business **Terrax Media**,
product **Cardvert** (Q29/D18). Advertisers run geo-targeted campaigns on
shared-ride cars; drivers carry the branding, track trips by GPS and are paid.
Advertisers and fleets register themselves and drivers apply; staff check
drivers and cars, approve what goes live, review fraud and move money.

- **Pilot shape (Q30/D18):** Abuja, 10 cars, 5 paying advertisers, 3 months.
  Design for that scale with a stated path to about 10× (500 cars,
  multi-city) and no further.
- **Clients:** advertiser portal (`/advertiser`), staff portal (`/admin`),
  the web driver app (`/driver`, installable PWA) and the standalone Android
  driver app (`driver-app/`, D177).
- **Scope baseline:** the client proposal
  (`docs/Mobility_AdTech_MVP_Proposal_5_Month_Retargeting.docx`, D11) as
  superseded by later client decisions. Post-pilot only: an iPhone app,
  push for the Android app, edge-AI counting, multi-city scale-out.

## 2. Conformance

- Build to this file and the cited D-rows. A D-row wins over the proposal.
- An unanswered client value stays unset and fails closed; never invent one.
- Build the smallest design that works under every still-open answer.
- Contract-changing work moves all three API baselines together (section 6).
- If section 12 has no place for a feature, add its row.

## 3. Principles

When two principles seem to conflict, the lower number wins.

1. **Modular monolith.** One FastAPI app, one arq worker (same image), one
   Next.js app.
2. **Postgres is the only source of truth.** Redis is disposable (rate limits,
   queue transport, short-lived counters). Losing Redis never loses data;
   security-sensitive auth and registration entry points fail closed until it
   returns. Scheduled jobs derive work from Postgres.
3. **Contract first.** `openapi.json` is the API's identity; frontend types are
   generated, never written.
4. **Thin routers, services own the logic.** Routers validate, authorize and
   delegate. The same service code runs from a request, a job or a CLI.
5. **Ports and adapters for every vendor.** Payments, disbursement, messaging,
   object storage, malware scanning, encryption and banks sit behind small
   interfaces; vendor code lives in `app/adapters/*`.
6. **Money is boring.** Decimals as strings on the wire; append-only ledgers;
   every computation stamped with a formula version; every mutation audited;
   corrections are new rows, never edits.
7. **Privacy by architecture.** GPS traces are personal data (NDPR).
   Trip-scoped tracking only; retention enforced by jobs; raw pings read only
   by the analytics, fraud and pay chain; advertiser output is aggregated
   above a car floor.
8. **Async means jobs, not push.** Background work is idempotent queued or
   scheduled jobs; client liveness is polling.
9. **Idempotency at every retry boundary.** Ping batches, webhook events, job
   runs and notification sends carry a natural or explicit key and tolerate
   replay.

## 4. Hard constraints

Breaking any of these is an architecture change, not a feature.

- **No WebSockets or SSE** anywhere. Browsers and apps poll.
- **Browsers never call FastAPI** (section 7). Only the Android app calls the
  API directly, through the exact edge allowlist (section 21).
- **Managed files only.** Uploads go through the stored-file, scan, purpose,
  authorization and private-object boundary (section 16); never container
  files or database blobs.
- **Approval before driver work.** Public driver application is built, but no
  applicant gets work before identity, payee, car and staff approval complete.
- **Raw location never leaves the analytics domain.** Advertiser output is
  aggregate and governed (section 19).
- **Money never as a float.** Money and rates are `Decimal` and cross the wire
  as strings.

## 5. System shape

```
Browser (advertiser, staff, web driver app)      Android driver app
        │ HTTPS, session = JWT in httpOnly cookie        │ bearer, exact allowlist
        ▼                                                ▼
   Caddy edge ─────────────► Next.js 16 (BFF, frontend/)  │
        │  /api/v1/webhooks/*, health, native allowlist  │
        └──────────────────────────────┬─────────────────┘
                                       ▼
          FastAPI (app/)  + arq worker (app/jobs, same image)
                 │                         │
     PostgreSQL 16 + PostGIS 3.4      Redis 7 (rate limits, arq queue)
     object storage (S3/MinIO) + ClamAV for managed files
```

- The Next.js server talks to FastAPI over the private network with
  `Authorization: Bearer <JWT>`.
- The edge exposes exactly three parts of the API: `/api/v1/webhooks/*`, the
  health endpoints (`/health`, `/api/v1/health*`) and the Android app's exact
  method + path allowlist. Everything else goes to the frontend.
- Demo data is seeded by CLI only (`python -m app.seeds.demo`), gated by
  `ALLOW_DEMO_SEED`; production and rehearsal refuse it (D150 allows staging).

## 6. API invariants

Every endpoint obeys all of these.

1. **Role namespaces.** Business endpoints live under `/admin`, `/advertiser`
   or `/driver` with the matching dependency in `app/api/v1/dependencies.py`.
   Exceptions: public/session `/auth`, user-scoped `/me` and `/notifications`,
   `/health`, signature-authenticated `/webhooks`, public `/qr/{code}` (D122),
   `/campaign-enquiries` (D93) and `/feedback` (D172/D173). Do not add a mixed
   role namespace.
2. **Error envelope.** Errors render through `app/core/errors.py` as
   `{"error": {"code", "message", "details", "request_id"}}`. Services raise
   `AppError(code, message, status_code=..., details=...)`, taking the status
   constant from `starlette.status`; they never import FastAPI request or
   response objects or hand-roll error JSON. Validation failures are 422
   `VALIDATION_ERROR`. A lost race on a registered exclusivity constraint
   (`app/db/integrity.py`) returns the same 409 code as its pre-check.
3. **Request IDs.** `RequestIdMiddleware` accepts or generates `X-Request-ID`
   and puts it on the response and in every error envelope.
4. **Pagination.** List endpoints return `{items, total, limit, offset}`. No
   cursors, no bare arrays.
5. **Decimals as strings.** Money and rates are `Decimal` in Pydantic and
   serialize as strings (`DecimalStringMixin` in the schema modules).
6. **GeoJSON.** Zones accept and return GeoJSON (MultiPolygon, SRID 4326,
   PostGIS-validated, area-capped); heatmaps return a `FeatureCollection`.
7. **Idempotent retryable writes.** Ping batches carry a client
   `idempotency_key`, unique per `(trip_session_id, idempotency_key)`; a
   replay returns the recorded batch. Apply the same pattern to any new
   retry-prone write.
8. **Versioned computation.** Analytics, views, fraud and pay stamp a
   `formula_version` (`route_analytics_v1`, `impressions_v2`,
   `fraud_assessment_v1`, `exposure_v1`, `payout_v5`). Changing a formula
   bumps its version; frozen history is never rescored.
9. **Audit trail.** By default every mutation writes `audit_events` through
   `app/services/audit.create_audit_event` in the same transaction.
   `tests/test_audit_route_coverage.py` fails on a mutating route that neither
   audits nor is a registered exception there. The registered ingestion
   exceptions keep append-only evidence instead and leave the auditing to
   the worker that applies the money change:
   - ping-batch ingestion (`POST /driver/trips/{trip_id}/pings`): the
     immutable `location_ping_batches` row is the evidence;
   - payment callbacks (`POST /webhooks/payments`, `POST /webhooks/paystack`)
     and advertiser checkout verification
     (`POST /advertiser/payment-checkouts/{reference}/verify`): each writes an
     append-only `payment_gateway_events` row, and the worker audits the
     receipt and allocation changes.
10. **Contract baselines move together.** `openapi.json`,
    `docs/api/openapi.snapshot.json` and `frontend/src/lib/api/schema.d.ts`
    change in the same commit as the backend change that caused them:
    `python scripts/update_openapi_snapshot.py` rewrites both JSON files,
    then `npm run api:types` (in `frontend/`) regenerates the types from the
    committed `openapi.json`. CI checks both (`--check` and the contract drift
    step). When the baselines change, rerun the R14-B native contract
    fixtures. The shared `ErrorResponse` model documents the envelope,
    including for 422.

## 7. BFF rule

**The browser never calls FastAPI.** All backend access happens on the
Next.js server.

1. `src/proxy.ts`: unsafe `/api` commands must match `PUBLIC_ORIGIN` exactly
   (missing origin, contradictory Fetch Metadata or wrong media type fail
   closed); no session cookie on `/advertiser|/driver|/admin` redirects to
   `/login` (the driver manifest stays public).
2. Server layouts call `requireRole(role)` (`src/lib/auth/current-user.ts`),
   which reads `GET /api/v1/me` with the cookie's JWT and enforces
   `must_change_password`.
3. Server Components and Server Actions use `createApiClient(token)`
   (`src/lib/api/client.ts`, openapi-fetch, `cache: "no-store"`).
4. Non-OK responses become a typed `ApiError` (`src/lib/api/errors.ts`).

- The session is the `mobility_session` cookie: httpOnly, sameSite=lax,
  secure in production. No token in localStorage or client JS.
- `env.ts`, `client.ts`, `session.ts` and `current-user.ts` are
  `server-only`. Client components get data by props or Server Actions and
  never import the API client. Nothing backend-related is `NEXT_PUBLIC_`.
- `proxy.ts` and `requireRole` are conveniences; FastAPI re-authorizes every
  call. Dynamic BFF routes validate UUID segments and return 404 without a
  backend call.
- Sanctioned exception: browsers upload file bytes straight to object storage
  with short-lived presigned POSTs (section 16).

## 8. Auth and staff access

- **Tokens.** HS256 JWT `{sub, exp, iat, auth_time, sv}`
  (`app/core/security.py`), 60 minutes, refreshed by `POST /auth/refresh`
  inside a 12-hour absolute cap. Every claim is required and strictly typed;
  bad claims are 401 `INVALID_TOKEN`. No refresh tokens, no per-device
  sessions.
- **Revocation.** `sv` (session version) is checked on every request.
  Password change or reset, every real status change, a department change
  and global logout rotate it in the same locked transaction.
- **Accounts.** Roles are exactly `admin`, `advertiser`, `driver`,
  `fleet_owner`. Only ACTIVE users sign in or keep a session (D162).
  Advertisers and fleet owners register on the website (staff can also invite
  advertisers); staff create staff logins; drivers apply. A login's role is
  fixed at creation (D218). Admin-created users must change their password
  first (403 `PASSWORD_CHANGE_REQUIRED`).
  Passwords: argon2, minimum 12 characters, hashed off the event loop.
- **Login limits (D45).** Redis per-account 5 per 15 minutes and per-IP 150
  per 5 minutes; global 250 per 5 minutes alerts only. Fail closed with 503
  when Redis is down. `X-Client-IP` is believed only from the frontend
  (`10.255.254.10/32`) and the edge (`10.255.254.20/32`).
- **Sign-up limits (D216).** Applications, company registrations, link requests
  and bank checks, each counted separately: Redis per visitor address 10 per
  hour and per email (or application) 3 per hour, failing closed. The website
  relays the edge's `X-Client-IP`, believed from the same two peers.
- **Company registration.** `POST /auth/register-advertiser` and
  `/auth/register-fleet` give every email the same answer and create only a
  pending `company_registrations` row and its email (no link for a known user).
  `POST /auth/company-registration/complete` creates the active user and their
  company or fleet, deletes the row in one transaction and signs them in. The
  link is stored as a hash and lasts 7 days; registering again after 10 minutes
  replaces it.
- **Fleet owners (D235).** `FleetDriverRead`, after the details are sent, and
  `FleetPayRead` are all they see: no papers, reasons, trips or routes.
- **Staff departments (D181).** A staff login (role `admin`) holds departments
  in `users.staff_departments`: `super_admin`, `operations`, `compliance`,
  `finance`, `customer_service`. `app/core/staff_access.py` is the one table
  of 39 capabilities. Every `/api/v1/admin/*` route declares its capabilities
  with `Annotated[User, staff(Capability.X)]`; a caller without one gets 403
  `FORBIDDEN_DEPARTMENT`. `tests/staff_capability_matrix.py` must list every
  staff route. Services recheck the exact capability on the locked actor row.
  Nobody changes their own status or departments (D171); the last
  active Super Admin cannot be removed (409 `LAST_SUPER_ADMIN`). `GET /me`
  carries `staff: {departments, capabilities}`; the frontend uses it only to
  choose menus. Staff logins are listed, counted and searched only for a caller
  holding `staff.manage` (D187).
- **State decides what is offered (D187).** An action or picker is offered only
  for records it can apply to; the server enforces the same rule and filters a
  picker's list by it before paging.
- **Automatic accounts.** The automatic-payout and report-automation accounts
  hold no department, are hidden from staff lists and cannot be edited.

## 9. Code organisation

The `app/` tree is in section 12.

**Import direction** (true today; keep it):

- Only `app/main.py` imports `app.api`.
- `app/jobs` never imports `app.api`.
- `app/services` never imports `app.api` or `app.jobs`.
- `app/adapters` never imports `app.services` or `app.models`; adapters are
  stateless translators and retries live in services or jobs.
- Frontend: `components/` → `lib/`; `schema.d.ts` is never edited;
  server-only modules stay server-only. The Android app imports shared
  framework-free modules from `frontend/src/lib`, never copies them.

**Naming.**

- Tables snake_case plural; event/log tables end `_events`/`_entries`; enums
  are Python `StrEnum` plus a DB check constraint.
- Endpoints: role prefix, plural resource, transitions as sub-resources
  (`.../{id}/approve`).
- Migrations: sequential `NNNN_description.py` from the D83 baseline
  `0106_development_baseline`, one linear head, frozen once merged
  (`tests/test_architecture_current_state.py`).
- Frontend routes mirror the role IA (`app/{role}/...`), server actions in a
  colocated `actions.ts`, shared logic in `src/lib/{domain}/`.
- Formula versions `{domain}_v{n}`; settings SCREAMING_SNAKE, typed in
  `app/core/config.py`.

## 10. Background jobs

One arq worker (`app/jobs/worker.py`, compose service `worker`, mandatory in
production). No Celery, no `BackgroundTasks`, no scheduler in the web process.
Rules for every job:

1. **Idempotent and re-runnable.** A killed and retried job never double-moves
   money or double-sends; use status guards and unique keys.
2. **Sweeps derive work from Postgres.** Enqueued one-off jobs (for example
   on trip seal) are only latency optimizations over a sweep that would do the
   same work.
3. **No business logic in `app/jobs/*`.** Wrappers fetch due work, call
   services and record the outcome.
4. **Observable.** One structured log line per run (name, duration, counts);
   errors and cron check-ins go to Sentry. No job-history table.
5. **Time from the DB clock or an injected `now`**, so jobs test with frozen
   time.

A lock-not-available item is counted `busy` and retried, not reported as a
fault. The trip chain (analytics → fraud → views → pay) runs only on
**sealed** trips.

## 11. Security essentials

- FastAPI is not public except the three edge parts in section 5. Webhooks
  authenticate by provider signature over the original bytes, bodies capped at
  1 MiB at the edge and in the app (D84).
- Server-side role and department checks on every request; frontend checks
  are UX only.
- Startup guards outside local/test: the JWT secret must be changed and at
  least 32 characters; no wildcard CORS; PostgreSQL and Redis need TLS and
  explicit authenticated hosts.
- Sensitive data: bank numbers, NIN and KYC identifiers are encrypted through
  the one crypto port (D17) and revealed only to the holding capability
  (`bank.reveal`, `identity.reveal`), audited.
- Logs and Sentry redact emails, phones and credentials
  (`app/core/observability.py`; canonical UUIDs are never treated as phones,
  D61). Sentry is inert without a DSN and sends no default PII. The website
  builds each report from a fixed list of fields (`errorReport` in
  `frontend/src/lib/observability.ts`) and loads only the SDK parts that catch
  errors (D223).
- Audit rows record the actor's departments at the time
  (`audit_events.actor_departments`); the full activity log is Super Admin
  only.

---

# Where code lives

Read when placing new code.

## 12. Where code lives

```
app/
├── main.py         create_app(): middleware, errors, routers, /health
├── api/v1/         routers only, one module per area + dependencies.py
├── core/           config, security, errors, middleware, rate limits, staff access
├── db/             engine, session, base, integrity classifier
├── models/         SQLAlchemy models
├── schemas/        Pydantic request/response models
├── services/       all business logic (billing/ and payouts/ are packages)
├── adapters/       vendor code: payments, disbursement, messaging, storage,
│                   scanner, crypto, banks.py
├── jobs/           arq task wrappers + worker.py schedule
├── operations/     operator CLIs (create_staff, payment_events, readiness, recovery, storage)
└── seeds/          demo seed CLI
```

Where new work goes. Paths are under `app/` unless shown otherwise. If a
feature is missing, add a row.

| Feature | Code home | Must not touch |
|---|---|---|
| Auth, sessions, password reset, account setup | `core/security.py`, `services/auth.py`, `services/account_recovery.py`, `services/driver_account_setup.py` | role enumeration; plaintext tokens |
| Rate limits | `core/rate_limit.py`, `core/campaign_enquiry_rate_limit.py`, `core/qr_rate_limit.py` | new limiter modules for the same Redis pattern |
| Staff departments and capabilities | `core/staff_access.py`, `staff(...)` in `api/v1/dependencies.py`, `services/work_sources.py`, `services/staff_overview.py`, `services/users.py`; `frontend/src/lib/staff/`, `frontend/src/components/staff/` | a staff route or in-transaction check without a capability |
| Campaigns, zones, changes, cancellation | `services/campaigns.py`, `campaign_zones.py`, `campaign_changes.py`, `campaign_cancellations.py`, `campaign_lifecycle.py`, `campaign_pause.py`, `design_changes.py` | money outside `services/billing/` |
| Quotes, invoices, receipts, checkout, budget | `services/billing/`, `adapters/payments/`, `api/v1/billing.py`, `api/v1/webhooks.py`, `jobs/payment_gateway.py`, `jobs/budget_enforcement.py` | report logic; business logic in the webhook handler |
| Pay calculation, ledger, corrections | `services/payouts/`, `services/payout_eligibility.py`, `services/payout_corrections.py`, `services/payout_adjustments.py` | editing calculations or ledger rows |
| Release, payment runs, provider transfers | `services/earnings_release.py`, `services/disbursements.py`, `services/paystack_disbursements.py`, `services/automatic_payouts.py`, `services/payout_operations.py`, `services/payout_balances.py`, `adapters/disbursement/`, `jobs/disbursements.py`, `jobs/automatic_payouts.py` | direct vendor calls from services; plaintext bank data in lists |
| Trips, evidence, seal | `services/trips.py`, `services/trip_evidence.py`, `services/trip_processing.py`, `api/v1/trips.py`, `jobs/trip_processing.py` | recomputing money on evidence apply |
| Analytics, views, exposure | `services/trip_analytics.py`, `services/impressions.py`, `services/exposure_scores.py` | rescoring frozen formula versions |
| Fraud assessment, holds, disputes | `services/fraud_assessments.py`, `services/fraud_holds.py`, `services/fraud_disputes.py`, `services/route_replay.py` | a second hold predicate |
| Offers, assignments, activity | `services/campaign_assignments.py`, `services/assignment_activity.py`, `jobs/campaign_assignments.py`, `jobs/assignment_activity.py` | UI-only constraint checks |
| Driver application, KYC, cars | `services/driver_applications.py`, `services/driver_onboarding.py`, `services/vehicle_onboarding.py`, `services/kyc.py`, `services/bank_capture.py`, `services/document_reviews.py` | work authority before approval; a second rule for "can take jobs"; writing a driver back to Waiting |
| Files and scanning | `services/stored_files.py`, `services/file_kyc_lifecycle.py`, `adapters/storage/`, `adapters/scanner/`, `jobs/file_scanning.py`, `jobs/file_lifecycle.py` | container files, DB blobs |
| Installation evidence | `services/installation_evidence.py`, `services/evidence_verification.py` | mutable approved evidence |
| Notifications and email | `services/notifications.py`, `services/email_delivery.py`, `services/email_templates.py`, `adapters/messaging/`, `jobs/email_delivery.py` | inline provider calls |
| Complaints and Customer Service inbox | `services/complaints.py`, `api/v1/complaints.py` | message text in audit or notification payloads |
| Advertiser reports and disclosure | `services/disclosure.py`, `services/campaign_report_*.py`, `services/report_issuances.py`, `services/campaign_live_positions.py`, `services/heatmaps.py`, `jobs/campaign_reports.py` | raw identifiers or routes in advertiser output |
| QR links and scans | `services/campaign_engagement.py`, `core/qr_privacy.py` | destination parameters; scan IP/UA retention |
| Public front door and enquiries | `frontend/src/app/page.tsx`, `frontend/src/components/marketing/`, `services/campaign_enquiries.py` | creating accounts |
| Fleets | `services/fleets.py`, `services/fleet_*.py`, `frontend/src/app/fleet/` | driver papers or trips in a fleet read |
| Company registration | `services/company_registrations.py`, `frontend/src/app/register/` | an answer or error that shows whether an email is known; what the visitor typed in the email |
| Feedback button (test versions) | `services/project_feedback.py`, `api/v1/project_feedback.py`, root `FeedbackWidget`, `/feedback` | enabling it in production |
| Retention and partitions | `services/data_lifecycle.py`, `jobs/data_lifecycle.py` | aggregates, `trip_sessions` |
| Health and business alerts | `api/v1/health.py`, `services/business_health.py`, `jobs/business_health.py`, `jobs/monitoring.py` | resolving operator-owned alerts automatically |
| Staff and advertiser pages | `frontend/src/app/{admin,advertiser}/` | the BFF rule; new raw hex colours |
| Web driver app | `frontend/src/app/driver/`, `frontend/src/lib/trips/` | public bearer API |
| Android driver app | `driver-app/`, shared `frontend/src/lib` modules, `Caddyfile` `@native_api`, `tests/native_driver_edge.py` | widening the allowlist beyond section 21; copied web code; refresh tokens |
| Deployment and release checks | `Caddyfile`, `docker-compose.production.yml`, `deploy/`, `scripts/release_contract.py` | applying templates or calling providers without owner approval |

---

# Domain sections

## 13. Money in

- **Boundary.** `app/services/billing/` (checkout, quotes, receipts, invoices,
  authority, gateway, settlements, budget) is the only code that computes what
  an advertiser owes. Reports read billing facts; they never compute them.
- **Terms.** Every campaign gets a custom quotation (Q1); accepting it freezes
  immutable `commercial_terms` (lines, production scope). Approval adds the
  quote request (D241). Adding, recording and accepting one need an
  approved, active or paused, unfinished campaign (`campaign_lifecycle.ensure_campaign_open_for_quotation`,
  also in `quotes.open_quote_request_clause`, D220), under the
  campaign's terms lock that cancellation also takes.
- **Paid in full first (D239).** Nothing starts until confirmed payments cover
  the invoice after its notes: `queries.paid_in_full_since`, SQL twin
  `work_sources._paid_in_full`; zero is never paid. Funding approval checks it
  inside the lock. `queries.approval_in_force_clause`: the newest approval,
  unless one of its payments was reversed.
- **Invoices.** Prices are entered before VAT; VAT is computed once on the net
  total, half-up. Issued invoices are immutable; corrections are append-only
  credit or debit notes with derived VAT. Every invoice read carries one staff
  `state` (`finance_reads.invoice_state`). The invoice is issued automatically
  on acceptance, with a one-step staff issue as fallback (D183). Numbers come
  from `invoice_number_sequences` per issuer prefix and year. A verified issuer
  profile needs complete D42 facts and `INVOICE_ISSUER_EXTERNAL_INPUT_REFERENCE`
  (accountant sign-off, REQ-042); local/test/staging may use the synthetic
  issuer (D141).
- **A new design (D236).** `services/design_changes.py` owns it. Its
  price is a second quotation, terms and invoice, marked `design_change_id`.
  "The campaign's terms" are the unmarked row, so a design payment never
  reaches funding, budget, driver pay, production or a refund. Printing needs
  cleared money for the whole invoice.
- **A guarantee (D238)** is `production_scope.guarantee` on the campaign's own
  terms. Only the server writes it and its `GUARANTEE` line, equal to the rest.
- **Receipts.** One receipt is one immutable row with separate allocation
  rows; money is recorded only against an issued invoice (D139). Finance
  records one amount: the amount owing, or less when marked a part payment
  (D183). Reversals carry a `kind`; payments that never arrived and the shared
  refund position follow D164.
- **Production authority.** Production waits 24 hours after the full
  payment unless the advertiser accepts the expedited waiver (Q24/D20,
  D153). Authority, reversal and refund settlement share one campaign
  advisory lock order (receipt row first, then campaign locks in stable order).
- **Online checkout (Paystack).** Durable `payment_checkout_intents` fix one
  exact issued balance before initialization. An unknown outcome is recovered
  only by verifying the same saved reference (D85). Permanent failures stop
  automatic retries (D133). Pay with an earlier initialized checkout asks
  Paystack first, with no transaction open, then re-reads the locked row:
  paid is applied, abandoned or failed is `replaced` by a new one, anything
  else blocks; a confirmed checkout never becomes failed
  (`checkout.close_abandoned_checkout`, D208).
- **Webhooks.** `/api/v1/webhooks/{provider}`: verify signature → insert into
  the owning event table, unique on the provider event id (duplicate is a
  200 no-op) → enqueue → 200. Processing happens in the worker. A payment
  event is stopped after 20 failed attempts (`gateway.payment_event_is_stopped`,
  D209): Finance sees the alert `stopped_payment_events`, and only
  `operations/payment_events.py retry` resumes it.
- **Budget.** Spend inputs are confirmed unreversed allocations (or the
  production obligation after start); driver cost is not spend. Thresholds,
  pause and resume are recorded append-only. Warnings and the pause apply only
  to a campaign that can run: approved, active or paused and not past its end
  (`budget.CAN_RUN`, D210).
- **Cancellation (Q24).** One idempotent command under the campaign lock sets
  an immutable financial cutoff that ingestion, pay and release honour.

## 14. Money out

- **Formula `payout_v5` (D230).** Staff enter one weekly amount, a start
  time and a reason on an append-only revision. The first can start immediately
  using the database clock (D244). Scheduled starts and later revisions require
  a future time. With none set, no offer, job or trip starts. The offer freezes
  the revision and acceptance copies it to the binding. Later revisions never
  change accepted work. Paid
  time is a trip's eligible seconds inside the frozen target zones, by
  Africa/Lagos day; miles are recorded, not priced. Stops up to five minutes
  count; a longer stay is excluded whole. Forty hours (144,000 s) earn the
  weekly amount; they belong to the driver and the Monday-Sunday week, across
  campaigns and cars, in trip order `(started_at, id)`. Each trip earns
  `P(before + this) - P(before)`, HALF_UP to kobo. Calculations are write-once
  and fingerprint every input.
- **Order and locks (D230).** Trip, route-replay, driver-week
  (`acquire_driver_week_locks`, in week order), then batch and driver money
  rows; the driver row is locked `FOR NO KEY UPDATE`. A trip waits while an earlier trip of the driver
  in one of its weeks can still earn (`trip_can_still_earn`); the sweep, in
  end order, finishes both. A trip unpriced 24 hours after it sealed raises
  an `unpriced_trip` alert.
- **One weekly amount at a time (REQ-425).** Offer, acceptance and start are
  refused while another job of the driver touching the same week has a
  different frozen amount.
- **Money held for a job (RM12, D237).** Weekly amount x the Monday weeks from
  the one it starts in to its binding's end, plus each `assignment_extensions` row's
  `held_amount`. A trip is priced by the job's end as it stood when the trip
  ended (`paid_window`).
- **Corrections (RM6).** `payout_v5` is the only calculation path. Changes go
  through append-only maker-checker orders, one per driver and Lagos week,
  across campaigns, with the pricing function and status gate of first
  pricing. The executed order is the authority for every trip's seconds and
  amounts. A week needs a trip with a pay calculation and is never in the
  future; pay history decides, not the campaign's present status (D187).
- **Release (Q22).** Clean trips release on schedule; flagged trips wait for
  review (seven-day SLA, D18). Only dismissal of a fraud flag removes a hold.
  A flag open seven days after detection is late (`trip_review_late_clause`,
  D188).
  Paid rows are immutable; later corrections create currency-scoped debt
  (RM11).
- **Overpayment recovery (D146).** Actual overpaid cash is recovered from
  later eligible earnings through append-only `payout_recovery_offsets`
  before any new cash line. No fines, and paid cash is never rewritten.
- **One transfer per driver a week (RM10, D183, D231).** A
  `payout_batch_lines` row is one provider transfer to one driver;
  `payout_line_entries` holds the ledger entries it pays and how much of each.
  The database checks that they add up to the line and that an entry has one
  active payment. What was paid is read from those amounts, never the line's
  total. `payout_selection.py` alone
  says what a driver can be sent now: ended Lagos weeks only (a trip
  belongs to the week it ends in), per trip the released worth less cash,
  offsets and active payments. The run, To pay, Pay
  (`POST /admin/payout-batches/pay`, up to 200 rows, all exactly as shown)
  and the check just before a send all use it. Pay with no checked account is only listed. An entry's status only
  labels that position.
- **Payee (D235).** Accepting a job freezes the driver's fleet in its binding.
  A line has one payee, that fleet or the driver, checked by the
  database. Hours, limits and holds are per driver; debts per payee.
- **Before and after a send (D204, D205, D231).** A line never attempted whose
  trip is flagged, loses pay or has a stale fraud check, or whose account was
  replaced, is voided with a stored reason and the next run or Pay builds a new
  line. An attempted line is voided in two cases only:
  the provider refused it (D184), or it is above what its trips are owed and a
  lookup 24 hours or more after its last send finds nothing. A
  failed line's pay is owed again and waits for a person; there is no retry chain. Only an applied
  reversal event moves a line from succeeded to failed.
- **Locks for a line (D231).** Driver fraud lock, the line's trips in id order,
  then batch, line and intent, then driver money and entries. A path reads
  the trips a line holds, locks them, reads again and starts over if one was
  added. No trip lock follows a batch lock.
- **Refused and unconfirmed payments (D184).** A refusal is not resent; it ends
  after the provider confirms no transfer exists. An hourly job checks
  payments still sending. Failure reasons are stored. Paystack `abandoned`,
  `blocked` and `rejected` count as failed; `otp` and `pending` do not (D203).
- **Automatic payouts (D39(c), D40, D231).** A disabled system actor sends each
  driver one line per ended week, under a Pause control; a unique index on
  driver and week enforces it, so sweeps can repeat. A driver waits
  while a trip of an ended week is open or unchecked, for 24 hours at most. A run
  stops if its preparer or approver loses Finance before it is sent. It takes
  only entries `app/services/automatic_payouts.py` proves safe; anything else
  stays in To pay for a person:
  - **Clean earnings only:** an uncorrected `payout_v5` trip payout in naira,
    with no fraud hold, no review flag, no open dispute and a current fraud
    assessment, never pay the bank refused or Finance cancelled.
  - **First payment to an account is manual:** the payee account must be
    verified and must already have received a successful payment made by a
    person (`new_bank_destination`).
  - **Weekly ceiling:** a driver's automatic pay for one Lagos week, across
    all campaigns, may not exceed that week's frozen weekly amount; a missing
    or differing amount goes to a person (`over_weekly_limit`,
    `no_weekly_amount`, `weekly_amounts_differ`).
- **Fees.** Terrax bears transfer fees outside Cardvert; Cardvert stores and
  shows none (D67).
- **Provider.** Paystack transfers behind `adapters/disbursement/`. Live
  submission waits for `EXT-DISBURSEMENT-PROVIDER` and `EXT-SETTLEMENT-BANK`.

## 15. Fraud review and approvals

- **Hold and review (D5, RM8).** Every sealed trip converges on one current
  versioned assessment (`pending | clean | flagged | error`). Flags move
  `open → confirmed | dismissed`; one shared `hold_active`
  predicate governs every money consumer. Route-replay regrouping never
  removes an unresolved hold. Drivers see sanitized reasons and can dispute.
- **Copied routes (RM9 software part).** MNY-09A detects identical and
  time-shifted cross-trip route replay as reviewable evidence. GPS still proves
  only that a phone moved, not the branded car.
- **Campaign and artwork review.** Status changes and append-only review
  evidence live in the campaign services; review never schedules or activates.
- **Job start (D182).** Accepted jobs with approved installation photos start
  automatically (`sweep_ready_assignment_starts`) through the same activation
  transaction and single liability reservation as a staff start. Offers need
  an active driver login and a car free for those dates (Q16). Activation is
  one atomic check of campaign, funding, job, installation and trip state
  (RM13c).

## 16. Files

- **Storage port.** `adapters/storage/` (S3-compatible; MinIO locally) with
  private buckets. Every file is a `stored_files` row with owner, purpose,
  server-derived MIME, size and checksum.
- **Upload flow.** Server action → short-lived presigned **POST** (enforces
  length and type) → browser uploads straight to storage → confirm → malware
  scan (ClamAV via `adapters/scanner/`) → usable only when clean. Unconfirmed objects expire through a bucket
  lifecycle rule. The CSP allows only the configured storage origin.
- **Reads.** Purpose-scoped, authorized and audited; artwork and photo previews
  load through the app, not from the storage origin.
- **KYC.** Identity and bank identifiers are encrypted through the crypto port
  (D17). Terminal KYC files are kept six calendar months from the rejection
  or the approval's real end, then deleted with evidence (D119, D215); the
  deletion worker checks that period again before each KYC object.
- New creatives bind one tenant-owned, purpose-matched clean stored file; a
  legacy `asset_url` cannot authorize an offer or activation.

## 17. Notifications and complaints

- **Outbox.** Services insert `notifications` rows; only the worker talks to
  providers. Templates are typed code builders. Business triggers use stable
  source-event keys. Every row has a recipient user except the
  `company_registration` email, which holds only its pending row's id and is
  dropped if that row is gone or expired.
- **Staff notices** go to the owning department
  (`notifications.staff_department`), falling back to Super Admin; budget
  warnings go to all staff.
- **Channels.** In-app for everyone, transactional email to advertisers (one
  preference row per company, default on), ops WhatsApp handled by staff.
  Automated WhatsApp/SMS is post-pilot. The client's support phone is in
  client-decisions.
- **Complaints (D39(d)).** `complaints` and append-only `complaint_messages`;
  Customer Service works them in the Inbox. Cancellation requests are
  Operations' to decide (D183). Message text never goes into audit or
  notification payloads.

## 18. Matching and assignments

- Recommendations rank eligible cars, drivers who usually drive near the
  campaign first; staff send offers; drivers accept or decline. One active
  campaign per car (Q16), enforced at acceptance with the booking predicate.
  Competitor separation and approval-before-work apply.
- Drivers name the Abuja districts they usually drive in (`app/core/districts.py`). A
  district is near a campaign when its centre is within 2 km of the target
  zones less the excluded ones (`services/near_districts.py`). It orders the
  car list, before pagination, and never decides work or pay. The
  recommendation fingerprint covers both sides, so an edit makes it stale.
  Offers freeze the areas; offering and starting a job need them.
- An application is complete once Details and Car have both been sent. Every
  evidence read, bank check and review decision goes through
  `require_evidence_review_open`: open while a pending application is complete
  and once approved, closed when turned down. Renewals and drivers with no
  application are not gated. `current_application_step` names the applicant's
  step.
- **A job's end (D237)** is `job_end_expression()` / `job_end_at()`: its latest
  extension or stop, else its binding's end. Every read of a job's end uses
  them. `assignment_extensions.py` carries jobs on after `lock_campaign_jobs`:
  terms, driver and car locks before the campaign row.
- **Guaranteed car-days (D238)** are counted by `driven_days`: closed days for
  staff, released days for the advertiser. A `free_extension` change applies
  like any extension, after the advertiser's own; they see it once applied,
  never its reason.
- Staff cancel on an offered job withdraws the offer. Photo decisions are
  refused on closed campaigns and jobs.
- The campaign conditions for an offer (status, not ended, full window, not
  paused by budget, complete current pay terms, a target area, usable artwork)
  are SQL clauses in `offer_eligibility.py`, used by the offer write and
  every list that offers the choice (D187).
  A paused campaign is its own job-start blocker (`CAMPAIGN_PAUSED`).
- A car wears the design of its latest approved photos, else its offer's
  (`design_changes.car_design`). `job_designs` adds the one replacing it once
  printing has started; photos, their review and the driver's artwork allow
  only these two (D236).
- Shared job clauses in `work_sources.py` (D188): `running_job_clause()` (an
  Active job not past its end, on a campaign that is Active and not paused);
  `open_offer_clause()` (offered, unexpired, campaign neither ended nor
  cancelled) and `current_job_or_offer_clause()` back the assignment list
  scopes `running`, `open_offers` and `current`.
- Driver standing and readiness are separate (D221). The standing (Waiting,
  Active, Suspended, Not approved) is written to Active for the first time
  only by `reconcile_application_approval`, and never back to Waiting.
  "Approvals current" is in `vehicle_onboarding.py`: the work gate in
  Python, and `person_approval_current_clause()` and `car_work_ready_clause()`
  in SQL, kept equal by a parity test. It includes who is paid: an active
  fleet, or the driver's own checked account (D235). Every picker, list and read uses them;
  no screen decides readiness from a stored submission or car status.
- The activity-floor sweep (Q20) runs in the worker.

## 19. Disclosure and advertiser reports

- **No retargeting (D115).** An audience product needs a new client decision.
- **Governed outputs.** `DISCLOSURE_ROUTE_INVENTORY`,
  `require_governed_advertiser_output` and `record_disclosure`: every
  advertiser result, map and report read checks current company membership and
  records the output.
- **Released days (D160).** Figures come only from closed Africa/Lagos days
  with zero or at least three distinct cars; area figures use complete weeks
  with three cars per touched-area partition. Only an open fraud flag keeps
  its day closed; a trip with a confirmed flag is left out of every advertiser
  figure (D211) except trips checked, which counts every ended trip on a
  released day that has a passing one (D227). Reports check
  readiness after the snapshot lock. Missing authority stays unavailable. No
  driver identity, raw route or precise location reaches an advertiser.
- **Live dots (D138/D145/D160).** Anonymous delayed positions (at least 15
  minutes old), inside the target area and outside exclusions, latest per car,
  five-minute buckets, three-decimal coordinates, hidden after 30 minutes
  parked within 200 m; no stable IDs, timestamps or trails.
- **Issued reports (D71/D118).** Worker-issued CSV/PDF pairs from a frozen
  snapshot, stored with checksums; downloads recheck current authority and
  every frozen binding. A new design is listed from the start of its printing;
  no advertiser read says how many cars changed (D236). No ROI wording without
  full conditional-ROI authority (D20).
- **QR (D122).** One random-code link per creative redirects only to its
  stored validated https site and counts anonymous daily scans. Only staff see
  scan totals (D227).

## 20. Data lifecycle and privacy

- **Pings.** `location_pings` is range-partitioned monthly by `recorded_at`.
  A daily advisory-locked job drops partitions older than
  `PING_RETENTION_MONTHS` (default 12, Q31) and deletes batch rows only when no
  pings remain. Partition premake and coverage jobs run daily; never use
  default partitions or edit frozen migrations.
- **Unfinished registrations.** A daily job deletes `company_registrations`
  rows past their 7 days.
- **Purge evidence.** Every destruction appends to `data_purge_audit`.
- **Kept.** Aggregates (`trip_analytics`, `impression_estimates`) and
  `trip_sessions` timestamps; route-replay hashes are derived location-linkage
  data and belong in the retention schedule (RM15).
- **Personal-data requests (D110).** There is no in-app DSR workflow; staff
  follow [data-subject-request-runbook.md](data-subject-request-runbook.md)
  until the lawyer approves rules.
- **Backups.** `BACKUP_RETENTION_DAYS` is 1 to 35, enforced by
  `scripts/release_contract.py`; restore goes through `scripts/db_restore.sh`,
  which checks the dump's Alembic revision.

## 21. Driver PWA and Android app

**Shared contract.** Both driver clients use the same trip, evidence and seal
contract (D15, D16, D25, D142, D143).

**Readiness on Home and Track (D221).** The shared journey loader takes the
identity step from the profile's `work_blocks`, and the car step from the job
car's own read (`work_ready` / `work_block`) while a job runs, otherwise from
the car code in `work_blocks`; never from stored submission statuses. An open
trip can always be ended.

- **Trip lifecycle.** `active → ended → sealed`; only sealed trips start
  money. Protocol-v2 trips seal only on the exact check of the immutable,
  ordered content manifest and signed receipts, run when the app reconciles
  or by the server when the closing window ends (D202). An upload that counts
  towards the End record (scope `manifest`) always gets a signed receipt,
  including when no point is accepted, so a refused upload never blocks the
  seal (D196). The server auto-ends a trip two hours after the last batch
  with an accepted point (else the start), building the manifest from
  batches it already signed (gaps allowed); later uploads get 409
  `TRIP_ALREADY_ENDED`.
- **Web driver app (D3/D18).** Screen-on installable PWA under `/driver`.
  Points persist to encrypted IndexedDB as recorded; the batch idempotency
  key is minted once at batch-cut time; a Web Locks guard stops a second tab;
  `/driver/keepalive` rotates the cookie while tracking. Physical-device proof
  is a pilot gate (ADR 014).
- **Android app (D177).** `driver-app/` (Expo/React Native) covers the whole
  driver journey and tracks with the screen off during a trip. It imports the
  website's framework-free modules from `frontend/src/lib`;
  `frontend/src/lib/driver-app-shared.test.ts` fails if one loads Next, React
  or server-only code.
  - **Edge route.** `@native_api` in `Caddyfile` passes exactly the pairs in
    the table below straight to the API. The whole "METHOD path" is matched
    at once against the path as received; ids must be UUIDs
    (joining codes 22 URL-safe characters); anything else
    goes to the website. Bodies are capped at 64 KiB, except trip End at
    2 MiB. This table, the `Caddyfile` and `tests/native_driver_edge.py`
    change together. Admin, operations, advertiser, feedback,
    `analytics-summary`, `kyc/submissions` and WhatsApp-consent routes are
    never added.
  - **Drivers only.** The edge strips `X-Cardvert-Native-Client` everywhere
    and sets it only on this route, where login (403 `DRIVER_APP_ONLY`, after
    the password is proven) and `get_current_user` refuse a non-driver.
  - **Trusted addresses (D216).** `scripts/release_contract.py` requires
    `DRIVER_REGISTRATION_RATE_LIMIT_TRUSTED_PROXY_CIDRS=10.255.254.10/32,10.255.254.20/32`:
    the website and the edge.
  - **Sessions.** The ordinary login and refresh (60-minute tokens, 12-hour
    cap). The token lives only in Android Keystore-backed storage; one
    serialized refresh routine; a 401 or the cap clears it while the trip
    keeps recording. Sign-out is blocked during a trip or with unsent points.
  - **Queue.** App-private SQLite with AES-GCM payloads under a per-driver key
    in secure storage. Capture about every 5 s between Start and End; upload
    every 15 s or 20 points, batches of at most 40. Unknown accuracy is sent
    as null (pays less, never more). Local data is deleted only after the
    server reports the trip sealed or adjudicated. Backups and cleartext
    traffic are off; logs carry no coordinates or tokens.
  - **Signing and App Links (D179).** The release app
    `com.terraxmedia.cardvert.driver` is signed with one permanent key held
    in the client's Expo account (project `cardvert-driver`), copied to the
    GitHub Actions secrets `ANDROID_RELEASE_*`; builds run in
    `.github/workflows/driver-app-release.yml` (master only), which checks the
    signer against the pinned fingerprint. App Links cover only `/apply` and
    `/driver-account-setup`; the website's `/.well-known/assetlinks.json`
    answers 404 until `ANDROID_APP_LINK_SHA256_FINGERPRINT` is set. The
    pull-request `android_apk` job uses a test key without App Links.
  - **Not yet proven:** a locked-phone trip of at least 50 minutes on a real
    phone, OEM battery-saver behaviour and a pilot-device check (RM14).

Native allowlist (one row per method + path):

<!-- native-allowlist:start -->
| Method | Path | Stage | Body cap |
|---|---|---|---|
| GET | `/api/v1/me` | 1 | 64 KiB |
| POST | `/api/v1/auth/login` | 1 | 64 KiB |
| POST | `/api/v1/auth/refresh` | 1 | 64 KiB |
| POST | `/api/v1/auth/logout` | 1 | 64 KiB |
| POST | `/api/v1/auth/change-password` | 1 | 64 KiB |
| POST | `/api/v1/auth/password-reset/request` | 1 | 64 KiB |
| POST | `/api/v1/auth/password-reset/complete` | 1 | 64 KiB |
| GET | `/api/v1/driver/profile` | 1 | 64 KiB |
| GET | `/api/v1/driver/kyc/current` | 1 | 64 KiB |
| GET | `/api/v1/driver/vehicles` | 1 | 64 KiB |
| GET | `/api/v1/driver/vehicles/{id}` | 1 | 64 KiB |
| GET | `/api/v1/driver/vehicles/{id}/evidence-current` | 1 | 64 KiB |
| GET | `/api/v1/driver/current-job` | 1 | 64 KiB |
| GET | `/api/v1/driver/campaign-assignments` | 2 | 64 KiB |
| GET | `/api/v1/driver/campaign-assignments/active` | 2 | 64 KiB |
| GET | `/api/v1/driver/campaign-assignments/{id}` | 2 | 64 KiB |
| POST | `/api/v1/driver/campaign-assignments/{id}/accept` | 2 | 64 KiB |
| POST | `/api/v1/driver/campaign-assignments/{id}/decline` | 2 | 64 KiB |
| POST | `/api/v1/driver/campaign-assignments/{id}/deactivate` | 2 | 64 KiB |
| POST | `/api/v1/driver/campaign-assignments/{id}/artwork/download` | 2 | 64 KiB |
| GET | `/api/v1/driver/campaign-assignments/{id}/installation-evidence` | 2 | 64 KiB |
| POST | `/api/v1/driver/campaign-assignments/{id}/installation-evidence` | 2 | 64 KiB |
| GET | `/api/v1/driver/installation-evidence/policy` | 2 | 64 KiB |
| POST | `/api/v1/driver/files/uploads` | 2 | 64 KiB |
| POST | `/api/v1/driver/files/uploads/{id}/confirm` | 2 | 64 KiB |
| GET | `/api/v1/driver/files/{id}` | 2 | 64 KiB |
| GET | `/api/v1/driver/earnings/days` | 1 | 64 KiB |
| GET | `/api/v1/driver/earnings/summary` | 3 | 64 KiB |
| GET | `/api/v1/driver/earnings/ledger` | 3 | 64 KiB |
| GET | `/api/v1/driver/trips/{id}/earnings-breakdown` | 3 | 64 KiB |
| GET | `/api/v1/driver/fraud-holds` | 3 | 64 KiB |
| POST | `/api/v1/driver/fraud-holds/{id}/disputes` | 3 | 64 KiB |
| GET | `/api/v1/driver/complaints` | 4 | 64 KiB |
| POST | `/api/v1/driver/complaints` | 4 | 64 KiB |
| GET | `/api/v1/driver/complaints/reference-options` | 4 | 64 KiB |
| GET | `/api/v1/driver/complaints/{id}` | 4 | 64 KiB |
| POST | `/api/v1/driver/complaints/{id}/messages` | 4 | 64 KiB |
| GET | `/api/v1/notifications` | 4 | 64 KiB |
| GET | `/api/v1/notifications/unread-count` | 4 | 64 KiB |
| POST | `/api/v1/notifications/{id}/read` | 4 | 64 KiB |
| POST | `/api/v1/notifications/read-all` | 4 | 64 KiB |
| PATCH | `/api/v1/driver/profile` | 4 | 64 KiB |
| GET | `/api/v1/driver/contact` | 4 | 64 KiB |
| PUT | `/api/v1/driver/contact/phone` | 4 | 64 KiB |
| POST | `/api/v1/driver/contact/phone-verification` | 4 | 64 KiB |
| GET | `/api/v1/driver/documents` | 4 | 64 KiB |
| POST | `/api/v1/driver/documents/person-payee` | 4 | 64 KiB |
| POST | `/api/v1/driver/vehicles/{id}/evidence-submissions` | 4 | 64 KiB |
| GET | `/api/v1/auth/driver-onboarding/banks` | 4 | 64 KiB |
| POST | `/api/v1/auth/register-driver` | 5 | 64 KiB |
| GET | `/api/v1/auth/fleets/{join_code}` | 5 | 64 KiB |
| POST | `/api/v1/auth/driver-onboarding-access/request` | 5 | 64 KiB |
| POST | `/api/v1/auth/driver-onboarding/continue` | 5 | 64 KiB |
| POST | `/api/v1/auth/driver-onboarding/leave-fleet` | 5 | 64 KiB |
| POST | `/api/v1/auth/driver-onboarding/vehicles` | 5 | 64 KiB |
| POST | `/api/v1/auth/driver-onboarding/account-name` | 5 | 64 KiB |
| POST | `/api/v1/auth/driver-onboarding/person-payee` | 5 | 64 KiB |
| POST | `/api/v1/auth/driver-onboarding/vehicle` | 5 | 64 KiB |
| POST | `/api/v1/auth/driver-onboarding/files/uploads` | 5 | 64 KiB |
| POST | `/api/v1/auth/driver-onboarding/files/uploads/{id}/confirm` | 5 | 64 KiB |
| POST | `/api/v1/auth/driver-onboarding/files/{id}/status` | 5 | 64 KiB |
| POST | `/api/v1/auth/driver-account-setup/complete` | 5 | 64 KiB |
| GET | `/api/v1/driver/trips/current` | 1 | 64 KiB |
| POST | `/api/v1/driver/trips/start` | 1 | 64 KiB |
| GET | `/api/v1/driver/trips/{id}` | 1 | 64 KiB |
| POST | `/api/v1/driver/trips/{id}/pings` | 1 | 64 KiB |
| GET | `/api/v1/driver/trips/{id}/evidence` | 1 | 64 KiB |
| POST | `/api/v1/driver/trips/{id}/end` | 1 | 2 MiB |
| POST | `/api/v1/driver/trips/{id}/evidence/reconcile` | 1 | 64 KiB |
<!-- native-allowlist:end -->

## 22. Deployment, CI and observability

- **Topology.** One or two VMs running `edge` (Caddy), `frontend`, `api`,
  `worker`, `redis`, `clamav` and a private pinned PostGIS (or managed PostGIS
  if the release environment chooses it). No service publishes a host port
  except the edge; TLS ends at the edge. The client preview runs on the
  Hetzner host (`deploy/hetzner/`); deploys need the owner's yes each time.
- **Street map (D180).** A self-hosted Nigeria PMTiles archive served by the
  edge from `/map/*` (read-only mount at `/srv/map`), drawn by MapLibre
  through the `pmtiles` protocol (`frontend/src/lib/map/config.ts`). The CSP
  needs no map origin. `deploy/hetzner/build-nigeria-map.sh` rebuilds it
  monthly and swaps `style.json` only after validation.
- **Release contract.** `scripts/release_contract.py` validates the release
  environment and rendered Compose model (images, trusted addresses, map
  mount, storage origin, style URL).
- **CI (D41, D169, D232).** `.github/workflows/ci.yml` runs on pull requests and
  `master` pushes: `backend_static`, sharded `backend_tests`, `backend`,
  frontend `quality`, `coverage`, e2e, `driver_app` and `android_apk`. Merge
  only after the pull request's full CI passes on the exact head SHA, without
  squashing. When a commit only refreshes the coverage list, `scope` reuses the
  measured commit's run (D135, D232); any doubt means the full run.
- **Coverage (D32/D33/D36/D81).** Changed-code floors of 90% lines and 80%
  branches; separate 85% branch floors for the money and privacy groups in
  `scripts/check_changed_coverage.py`. Coverage is measured in CI only. Any
  change to the measurement policy needs a reviewed D33 receipt refresh.
- **Dependency audit.** Every high or critical finding fails CI except D168's
  dated picomatch exception (`scripts/check_frontend_audit.mjs`, expires
  2026-12-18). Dependabot opens security fixes only.
- **Observability.** Sentry on FastAPI and Next.js (inert without a DSN), cron
  check-ins for every worker job, `/health/partitions`, and the business
  health sweep every five minutes (D82). Uptime monitors reach the public
  health endpoints.

## 23. Frontend IA and staff departments

- **Stack.** Next.js 16 App Router, React 19, TypeScript strict, Tailwind v4
  tokens in `src/app/globals.css` (one white/brand-green palette, D98; new
  components use the tokens, not raw hex colours), zod, react-hook-form, MapLibre + terra-draw,
  openapi-fetch, TanStack Query for polling, Vitest and Playwright.
- **Staff shell (D181–D185, REQ-355).** One workspace definition
  (`frontend/src/lib/staff/workspaces.ts`) and the user's departments from
  `GET /me` build the menus. `/admin` is the Super Admin Overview
  (`GET /admin/overview-summary`); workspace homes `/admin/operations`,
  `/admin/compliance`, `/admin/finance`, `/admin/customer-service`;
  Administration holds Staff, Activity and System. Record pages are readable
  by any staff login; an action the user does not own shows the server's
  "This belongs to <department>" refusal.
- **Back (D187).** `BackLink` returns to the page the person came from in that
  tab, with its query and scroll, from a trail (`lib/staff/back-trail.ts`) kept
  only in the tab's session storage, keyed by the staff id and a one-way digest
  of the sign-in, cleared at sign-out. With no trail it opens `backFallback`: the
  record's list if the person's workspaces hold it, otherwise their home.
- **Work queue.** `app/services/work_sources.py` is the one registry of work
  sources and their counts; every count has a server list filter behind it.
  Each source belongs to one menu item (`departmentSources` in
  `workspaces.ts`): a menu number is the sum of its sources and a department's
  number on the Overview and the switcher the sum of its menu items (D188).
  A figure links to its records only where one list shows exactly that set.
- **Company status (D188).** `company_status_expression()` gives staff one
  word per company, the company's own state first (suspended, disabled), then
  `company_login_expression()`; lists, the `login` filter and the invite
  button read it, and the company row carries it as `login.company_status`.
- **Phones.** Under 640px staff lists are two-line rows
  (`DataTable stack="rows"`); up to two secondary record actions are named
  buttons and more go under More (`lib/staff/named-actions.tsx`); dialogs have
  a corner Close; form controls are 16px.
- **Advertiser and driver portals.** Billing is the only invoice entry point;
  Account holds the company profile; Nigeria calendar dates throughout.
- **Product copy.** No internal gate, decision or placeholder wording in the
  UI; demo states come from the seed.

## 24. Testing

- Backend pytest in `tests/`; PostGIS-dependent tests skip unless
  `DATABASE_URL` is `postgresql+asyncpg://`. Frontend Vitest beside the code,
  Playwright in `frontend/e2e/` against the demo seed (keep it
  deterministic). Driver app Jest in `driver-app/__tests__`.
- Locally run only the tests a change touches; the full suite runs in CI.
- Money and concurrency rules need PostgreSQL race tests; privacy rules need
  tests that the disclosure floor and authority checks deny.
- `tests/test_architecture_current_state.py` pins the single linear Alembic
  head and the public driver-onboarding routes.

## 25. Live gates and open remediation

The 6 Aug 2026 review's register (D13). Closed rows stay listed because the
pilot-gate evaluator checks them. Gates block the named live or financially
effective action, not local build or synthetic tests; `docs/progress.md`
controls build order and external inputs.

| ID | State | What remains |
|---|---|---|
| **RM1** | Closed | Cross-midnight day allocation fixed (D14). |
| **RM2** | Closed | Stationary-time detector (D22). |
| **RM3** | Closed | Seal protocol; sealed trips alone start money (D15, D25). |
| **RM4** | Closed | Batch idempotency key minted once at cut time (D15). |
| **RM5** | Closed | Durable on-device ping queue (D15). |
| **RM6** | Closed | Immutable pay revisions, acceptance bindings, maker-checker corrections. |
| **RM7** | Closed | Exclusivity races return stable 409s (FND-07). |
| **RM8** | Closed | One current fraud assessment and one hold predicate. |
| **RM9** | Partial | Copied-route detection built. Open: bind job to one device and car, start-of-shift proof of display, evidence renewal, random spot checks. |
| **RM10** | Closed | Per-line provider reconciliation; live submission needs `EXT-DISBURSEMENT-PROVIDER`. |
| **RM11** | Closed | Post-payment corrections become debt; paid rows immutable. |
| **RM12** | Open | Bound driver liability by confirmed funding and effective-dated terms before production spend. |
| **RM13** | Open | Receipt identity, cancellation cutoff and atomic activation proven on live money. |
| **RM14** | Reopened (D177) | Android background tracking proof on real phones. |
| **RM15** | Partial | Privacy controls built; counsel approval of artefacts, thresholds and retention missing. |
| **RM16** | Partial | Report issuance built; live method and disclosure approval missing. |
| **RM17** | Partial | Release foundation built; staging deployment, restore and device matrix not run (D23). |
| **RM18** | Partial | File/KYC controls built; production KMS, storage, scanner and breach programme missing. |

### Live-use gates

| Gate | Blocks | Rows |
|------|--------|------|
| **G-money** | Any real earnings release, export or transfer | RM1, RM6, RM8, RM10, RM11 closed; transfers need `EXT-DISBURSEMENT-PROVIDER` and `EXT-SETTLEMENT-BANK`; D112 allows one staff member with reasons and audit; D146 recovers actual overpaid cash from later earnings |
| **G-GPS** | Any real-driver tracking, web or Android | RM2–RM5 closed; RM9, RM14, RM15, RM18 |
| **G-commercial** | Real invoice issuance, production spend or live activation | RM12, RM13 |
| **G-advertiser** | Any live advertiser map or issued report | RM15, RM16; `EXT-BASEMAP`, `EXT-LEGAL-PRIVACY`, `EXT-PRIVACY-RESTORATION`, `EXT-REPORT-METHOD` |
| **G-pilot** | Production pilot | All of the above, RM17, the D18 production-PWA acceptance (ADR 014) and the D177 Android real-phone proof (RM14) |
