# Mobility AdTech Platform — System Architecture

**Version 1.180 — 2026-11-27. Canonical source of truth: current state AND target state.**

> **Read §35 before building anything.** An independent review (6 Aug 2026,
> code-verified) produced a remediation register with gates. Seven rows
> originally described defects in already-built code; RM1/RM3/RM4/RM5/RM7 are
> closed and RM2/RM6/RM8/RM10/RM11 are now closed; RM9's software control is
> delivered while its physical-proof residual remains. The other rows are
> requirements the owning slice must honour. Gates in §35.3 block named live
> actions while permitting their owning slices to build and test synthetically
> in the dependency order controlled by `docs/progress.md`.

> **Scope baseline and translation contract:** the client-facing proposal
> `docs/Mobility_AdTech_MVP_Proposal_5_Month_Retargeting.docx` (D11) is the
> requirements baseline **as superseded by later direct client decisions,
> currently D18–D23**. The later row wins wherever Somto's final questionnaire answer
> conflicts with the proposal or an older D-row. **This
> doc is its architectural translation**: it converts those requirements into
> system design using best-practice decisions, and agents build from this doc,
> not from proposal literalism. Where the proposal's wording and this doc
> differ, the resolution is recorded in `docs/decisions-log.md` (e.g. D12:
> hourly pay supersedes Module E's "mileage-based" phrasing) — never silently
> diverge in either direction. Narrower scope claims in older docs (notably
> `docs/build-loop/`) are historical.

This document defines both **what exists** (Part II, verified against integrated
pre-R60 commit **`163961343754c17702eb4c1032ee5a7b871e2354`**) and **the architecture the
finished product should have**. Future development — human or AI agent —
conforms to Part III (target) while respecting Part II (current) as the
verified starting point.

> **F7 hardening is committed.** The former [PLANNED-F7] layer (sliding session
> via `POST /api/v1/auth/refresh` with `sv`/`iat`/`auth_time` claims,
> `must_change_password`, Redis rate limiting, audit API + UI, migrations
> `0011`/`0012`, rich seed, backup/restore scripts, Sentry hooks, backend CI)
> is now [BUILT] and verified. Staging remains **research only** — nothing is
> deployed (`docs/staging-options.md`).

---

## 1. How to use this doc

Read this document **before designing or building any feature**. It exists so that
implementations conform to one architecture instead of drifting apart, agent by
agent, PR by PR.

### 1.1 Pilot simplification (D108–D119 / REQ-210–219) [BUILT]

Owner direction on 20 October supersedes conflicting designs in §§8, 14–24,
27, 30 and 35 for Lane A's approved S1–S60 inventory. Implementation and
criterion verification follow [the contract](req210-slimdown-delivery.md).
Local implementation and focused verification are recorded in
[the receipt](../issues/testing/req210-slimdown-2026-10-20.md). Full CI, merge
and external launch evidence remain controller-owned. REQ-230 resolves the 35 unbaselined Python type diagnostics in source using the CI installation and exact basedpyright command; the baseline only prunes resolved entries.
Earlier descriptions below are historical where they conflict with this amendment.

- D108–D110: remove daily display proof entirely, high-earner/concurrent
  challenges, unset weekly hours floor, named complaint assignment, DSR workflow,
  no-op disclosure-history purge and obsolete pay environment keys. Keep weekly
  five-view/seven-day approved installation photos. Inspector records passed/failed
  plus note; failure holds pay. Inactivity is seven days, self-closing, one notice.
- D111–D114: existing frozen proportional in-area daily formula, no minimum,
  one-day cap, identical eligibility defaults. No publishing/cadence/run-limit
  switches or subsidy; Pause remains. Same admin can perform manual payout and
  correction actions with reasons/audit and stale/add-only checks. First new-bank
  payout stays human, holds stay held, provider per-line proof stays mandatory.
  D146 supersedes D113's no-future-recovery direction: manual deductions correct
  trip worth only; actual overpaid cash is recovered from the next eligible payout(s).
  Receipts recorded→confirmed/reversed; direct booked/budget rule exactly D104.
  Late uploads apply before day pay calculation, otherwise audit/drop; only
  explicit corrections change calculated pay. Keep speed/stationary/gap/replay/
  exclusion/failed-spot flags, open→confirmed/dismissed; never auto-release.
- D115–D116: remove pilot retargeting/audience/export/adapter/job/privacy cells
  and ROI, with no report recommendations. Remove bonus zones, Scheduled and
  unused non-money enums; artwork retains PNG/JPEG/WebP images and PDF as image/pdf.
  One advertiser role with company isolation. Photo
  approval reuses every locked activation check; unmet prerequisites are shown.
  Funding, window/waiver, artwork, frozen terms, eligibility and exclusivity stay. Fitted artwork cannot be added/swapped after production starts or active/later status; replacements go through Terrax (client, 20 Oct, D116/REQ-215). Creative create/update share the campaign production-authority lock with production start.
- D117/D119: fixed existing security/tracking/infrastructure numbers without
  weaker values, queued retry email sent/failed without signed receipts, opt-out
  retained. Phone needs only support number 07074200080 configuration; expiry,
  attempts and staff audit stay. KYC file retention is fixed six months.
- D118: one weekly/final campaign report plus staff Re-run. Preserve D71 issued
  bytes/hashes and old downloads. Advertisers select period and one/all owned
  campaigns, CSV/PDF with charts: dates, three-car areas, cars, verified distance/
  driving days/trips/time, labelled estimated views, creative previews and status.
  Measured and estimated sections visibly distinct; no money/budget/CTR/ROI.
  Fixed estimate formula; Finished derives from date, no stored completed values.
  Reports and the owned campaign seven-day distance/car series share Nigeria-day
  grouping: seven entries including partial today, empty days zero, existing disclosure rules.

Placement remains in existing domain services, APIs and jobs. Remove obsolete
routes/tables/services without compatibility aliases. Reporting adds only the
approved `/advertiser/reports` surface/navigation and changes campaign reports.
All §9 baselines and R14-B follow API changes. Signed trip evidence, tenant/file
boundaries, exact ledger and kept provider adapters remain. No visual redesign,
REQ-196 change, S25/S26, Day X of Y or progress edit is authorized. Controller
must reconcile obsolete launch wording for evidence/DSR/audiences/method gates;
this amendment makes no launch, CI, merge or provider claim.

### 1.2 Clean-audit repairs (REQ-231–234 / D130–D132)

The approved REQ-209 repair contract supersedes conflicting earlier descriptions
of enquiry conversion, first-login invitations, application links and report
notices. Local verification and the independent clean audit remain separate gates;
the controller owns CI, commits and the independent rerun.

- Migration `0118_installation_review_json_guard` replaces the installed photo
  submission guard's two raw `json` comparisons with `::jsonb` comparisons.
  Identity fields remain immutable; approval/rejection/expiry remain mutable.
  The baseline migration and column types are unchanged. Migrated-schema tests
  cover the actual review fields, every immutable field and catalog JSON checks.
- Quotation versions remain immutable. A revision takes the same campaign terms
  lock as acceptance and refuses after accepted terms exist, before recording a
  version or notification. Staff Money pre-fills the latest lines and keeps
  optional production as its own line; a zero production line is omitted.
  Invoice issue requests select no issuer ID: the server resolves the configured
  `INVOICE_ISSUER_EXTERNAL_INPUT_REFERENCE`. Only admin commercial reads expose
  `issuing_available`; verified facts retain D42. D141 / REQ-263 extends the
  synthetic exception to local, test and staging, with rehearsal/production
  still fail-closed. There is no issuer form or invented real bank/accountant fact.
- Staff change review displays existing before/after dates, budgets, the
  advertiser's reason and funding amount. Advertiser reads expose only
  `pause_kind` (`budget`, `operational`, `unknown`, or null); fixed UI copy never
  exposes budget or staff notes. Resume authority is unchanged. Campaign Details
  links to `/advertiser/billing`, which retains invoices and payments. New
  enquiries join Customer Service's `support` Work queue area and badge counts.
  Reset-link recovery, missing-photo labels, artwork next steps and Areas controls
  use the existing server authority; Areas editing is shown only in draft/rejected.
- D130: enquiry conversion creates a company without choosing or creating a
  login, then opens People. The conversion's `owner_user_id`, changed-owner
  conflict and unused `converted_owner_user_id` are removed; the internal company
  factory's owner argument stays. Contact email does not establish a login or
  personal audit subject. Staff explicitly send a login invite only while the
  active company has no active membership. Existing suspended/disabled logins
  with active membership are not bypassed. Add company creates the company and
  sends its invite in one transaction; a refused email leaves no company. The
  public create request takes `name`, `email` and optional `currency`, with no
  existing-owner selection or temporary password. `/admin/users` creates only
  staff and driver accounts. Invited advertisers cannot be activated or have
  their role changed there; another role cannot become an advertiser there.
  Staff-created driver logins (D62) and internal fixture/seed factories stay.
- Migration `0119_advertiser_login_invites` extends `password_reset_tokens` with
  an invite purpose and company binding. Normal reset tokens still require a
  reset attempt; invite tokens have none, so no IP or request-attempt value is
  invented. Both use the existing hashed, single-use, session-version mechanics.
  Invites expire after a fixed 7 days (D185; 24 hours before 4 Dec 2026, and
  invites already sent keep their deadline). Company locking serializes send/use;
  resending revokes prior tokens, and changing email disables the prior pending
  user and membership. Completion activates both, rotates the session version
  and requires normal sign-in. Invited advertisers cannot use Forgot password.
  The two commands are `/admin/advertiser-organizations/{organization_id}/login-invite`
  and `/auth/advertiser-invite/complete` under `/api/v1`; the members read adds
  `login_invite_available`. Email uses the existing public-origin/reset URL
  configuration and `/advertiser-invite#token=…`; the browser strips the fragment
  before monitoring. No new environment variable, role or rate limiter is added.
- D131: issuing application access locks the application before access rows and
  invalidates every previous bearer. Old pages fail neutrally on their next read
  or write. The public recovery form retains its rate limit and same-mailbox
  delivery; someone who knows the email can therefore invalidate the old link.
- D132: weekly/final publication creates `report_ready` in-app/email notices
  inside `_ready`, before its final lease check and commit. The event key is
  `report_ready:v1:{campaign_id}:{kind}:{period_end_at}` across retries and reruns.
  Only active users/members of the active company receive them, with the existing
  business-email opt-out. Custom reports send none. The notice says the report
  is ready and links to the signed-in campaign report; it has no figures,
  attachment or driver information. Expired publication rolls the notices back.

All three §9 artifacts move with their API changes, followed by R14-B. No launch
gate, external approval, provider call, payout rule or driver auto-sign-in changes.

### 1.3 Integrated recovery safety (D133 / REQ-236–245) [TARGET, verification pending]

The reviewed recovery contract and criterion evidence are consolidated in
`docs/delivery-recovery-2026-10-25.md`. Existing D108–D132 decisions, package
status and external gates are unchanged. Mechanical fixes enforce existing
tracking/session/UI authority; the following new operational safety choices
amend §§6, 10, 12, 14, 15 and 26:

- `Settings.environment` is required and normalized once. Supported values are
  local/dev/development/test/testing and staging/rehearsal/production. API,
  worker/import-time, migrations, seeds and OpenAPI tooling share it. CI and
  pytest explicitly select test; missing-mode subprocess tests control `.env`.
  SMTP uses the system trust store, required peer verification and hostname
  checking through `ssl.create_default_context`; nonlocal configured SMTP
  refuses plaintext. Explicit local/test capture remains possible.
- Both supported log formats and the API/worker/Uvicorn chain use a safe
  formatter/filter. Exception diagnostics contain only type and at most16
  module/function/line frames, with no exception text, source or locals. Bounded
  SQLSTATE codes from supported PostgreSQL drivers and an exact boolean
  connection-invalidation flag identify database failures without SQL or values;
  frames preserve application callers as well as deepest driver locations.
  Structured extras are allowlisted/redacted; request, release and worker job
  correlation remains. Optional Sentry failure cannot remove local diagnostics.
  Public `/q/*` and internal `/api/v1/qr/*` failures suppress scan access,
  exception and telemetry records; the existing edge boundary remains required.
- `billing.gateway.payment_attempt_is_terminal` is shared by processing,
  failure recording and the oldest100 sweep. Confirmed/unallocated/ignored
  outcomes and failed attempts with the explicit permanent terms/binding code
  allowlist stop automatic work; transient failures still recover. Event-row
  locking serializes attempt evidence; failed-persistence errors propagate for
  retry. The existing `app.jobs.payment_gateway` operator log records only
  terminal event UUID and allowlisted reason. No remediation API or new outcome
  schema is added; terminal failures create no money records.
- CI installs the hashed production Python lock before constrained separate
  dev/static tooling and no-dependency editable metadata. It machine-checks all
  locked installed versions plus `pip check` in static and every shard.
  Coverage instrumentation, source eligibility and floors remain unchanged.

- Fixed PostgreSQL bounds (D134) are statement120s, lock10s, idle-transaction60s,
  with10s pool wait. Each API process has5+5 connections; each worker has5+6,
  retaining explicit arq concurrency10 and execution300s. Two API processes plus
  one worker can use31 of the measured97 nonreserved connections, leaving66
  before migrations, short-lived operations engines, health and other clients.
  Recalculate `API processes * 10 + worker replicas * 11` when either count
  changes; these pilot-fixture bounds make no production load-capacity claim.
  Scanner30s, SMTP15s, Paystack20s, report lease120s and D117 remain unchanged.
  A trip-processing transaction aborted with trusted `40P01` or `40001` requests
  redelivery of the same arq job only after rollback and session release. The
  existing five-attempt ceiling and five-minute sweep fallback remain; other
  database errors propagate, and cancellation retains its existing handling.

Fresh runtime, specialist,
minimal-change, D33 and full CI evidence remain required before merge.

### The conformance rule

> If your design contradicts this document, **stop and flag it**. Either the doc is
> stale (fix the doc first, in its own change) or your design is wrong (fix the
> design). Never silently diverge.

### The four tags — four layers of truth

Every architectural claim below is tagged:

| Tag | Meaning | What you may do |
|-----|---------|-----------------|
| **[BUILT]** | Verified against commit `163961343754c17702eb4c1032ee5a7b871e2354` (the Part II pin), or against the later delivery evidence named in the relevant changelog row. | Rely on it. If the code no longer matches, the doc is stale — flag it. |
| **[PLANNED-F7]** | Historical tag for the F7 hardening plan. F7 is delivered — remaining occurrences mark F7 items that deliberately did **not** ship (e.g. staging deploy, which stayed research-only). | Treat like [TARGET]: do not build ad hoc. |
| **[TARGET]** | The designed end-state architecture for functionality not yet built. Structure is decided; some parameters may still be [OPEN]. | Build **toward** it. New features must fit these boundaries. Do not implement a [TARGET] component ad hoc — it gets its own planned build phase. |
| **[OPEN]** | An execution parameter/artifact the client or an external owner has not yet supplied. **Since D18–D20 (14 Aug 2026), Q1–Q34 product directions and the three implementation clarifications are client-confirmed in `docs/decisions-log.md` Part 2**; older Q-referencing `[OPEN]`/“Blocked-by” prose has no force where those rows answer it. | Do not invent missing provider credentials, legal wording, statutory facts, permit evidence, policy thresholds or commercial values. Build provider-neutrally where the registered live-use gate permits. |

**[TARGET] vs [OPEN]:** a [TARGET] section fixes the *shape* (which component, which
boundary, which tables/ports) even when a business *parameter* inside it is [OPEN]
(which payment provider, what the hourly rate is). The point: open questions must
not block architectural direction, and architectural direction must not foreclose
open questions.

### Where a new feature goes

Before implementing anything, find your feature in the **Feature placement map
(§30)**. It tells you where the code lives, what it may touch, which invariants
apply, and what it is blocked by. If your feature has no row, add one in the same
PR — that is an architecture change and follows the amendment rule.

### Amendment rule

Any PR that changes the architecture (new endpoint group, new table, new surface,
changed convention, implemented F7/[TARGET] item, answered questionnaire item)
**must update this document in the same commit** — including moving claims between
tags ([PLANNED-F7]/[TARGET] → [BUILT], [OPEN] → decided) and appending to the
changelog (§34).

### Reading paths

- **"Where does feature X go?"** → §30 placement map, then the referenced section.
- **"What exists today?"** → Part II (§5–§12); delivered-work summary vs. the
  client promise → `docs/progress.md`.
- **"How should I build the next phase?"** → `docs/progress.md`, whose package
  queue exclusively controls execution order and authorization; its 71-item
  checklist controls internal completeness, while §31 is roadmap
  context, then the relevant Part III section supplies design context.
- **"What external evidence is still missing?"** → §33 routing and `docs/progress.md` external register.

---

# PART I — PRODUCT INTENT

## 2. Purpose, scope, and end state

### 2.1 What the product is (from the client brief)

A mobility advertising platform for the Nigerian market: business **Terrax
Media**, product/app **Cardvert** (Q29/D18). Advertisers run geo-targeted ad campaigns on shared-ride
vehicles; drivers carry the branding, drive with GPS trip tracking, and earn
payouts; operators (admins) onboard everyone, approve what goes live, review
fraud, and move the money. The engine computes route analytics, impression
estimates, fraud flags, and payouts from GPS data over PostGIS.

### 2.2 The intended end state

From the developer brief + decisions D1–D7 + the D18/D20 client direction, the finished
product is:

1. **Advertiser side** — self-serve portal: campaigns with zone targeting,
   creative upload with ops approval, attribution reports, exposure heatmaps,
   quotes/invoices, prepaid funding (gateway later), budget enforcement.
2. **Driver side** — a production-hardened **screen-on installable PWA** for
   the pilot (D18/Q10, superseding D11's native timing), using the built durable
   offline/retry and trip-seal contract; D177 adds a standalone Android driver
   app with screen-off tracking for the pilot (§23), and the PWA stays. It provides campaign offers with transparent zone-tiered hourly
   pay + daily payable-hours cap, trip tracking, earnings ledger with
   release-schedule payouts, dispute channel.
3. **Operator side** — the control plane: the Q26-confirmed onboarding checklist
   (exact legal wording and renewal intervals remain external),
   campaign/creative approval queues, installation photo verification,
   assignment with competitor separation, fraud hold-and-review, payout release +
   disbursement, audit trail.
4. **Platform layer** — notifications (in-app + advertiser email + ops WhatsApp;
   automated WhatsApp/SMS post-pilot), payment collection
   and payment/disbursement integrations behind provider adapters (Q3/Q27),
   NDPR-compliant data retention and governed aggregate campaign reports (§22).
   D115 removes retargeting and audience export from the pilot.
5. **Future layers** (post-pilot, explicitly out of current scope): an iPhone
   driver app and push for the Android one (D177 moved the Android app into the pilot), edge-AI
   vehicle/pedestrian counting, multi-city scale-out and audience attribution
   network.

### 2.3 Scale honesty

Confirmed pilot shape (Q30/D18): **Abuja, 10 vehicles, 5 paying advertisers,
3 months.** Every sizing decision in this doc is made for that scale with a
stated path to ~10× (500 vehicles, multi-city), and **no further**. We do not
design for imaginary web scale (see P1, §4).

---

## 3. Product decisions & constraints

Confirmed decisions live in **`docs/decisions-log.md`** (Part 1: append-only
D-rows, supersede-never-edit; Part 2: per-Q statuses — D18 records the direct
client answer, while D20 records the later three-point implementation
clarification). Summary with build status:

| # | Decision | Status vs code |
|---|----------|----------------|
| D1 | **Operator-led onboarding** — no self-serve signup; admin creates users/orgs. *Narrowed by Q13: applies to advertisers/orgs; drivers get self-registration (§23).* | [BUILT] advertiser/admin creation and public driver application/onboarding routes coexist behind approval-before-work |
| D2 | **Driver pay = fixed hourly rate** (naira/hour × verified payable time; D18 adds base/premium zone tiers) | [BUILT] §16.1 preserves `payout_v2` history and binds accepted work to immutable `payout_v3` base/premium terms; v1/v2 history is never repriced |
| D3 | **Screen-on pilot tracking** — installable PWA, phone mounted; native app later, identical backend contract. D18/Q10 reconfirms D3 and supersedes D11's native-in-MVP timing. D177 (27 Nov 2026) brings a standalone Android app with screen-off tracking into the pilot on the same contract; the PWA stays. | [BUILT] provider-neutral production PWA (§8.6/§23); representative physical-device and live-route evidence remains an external pilot gate |
| D4 | **Payable-hours cap** per campaign/driver/day, shown in driver's offer | [BUILT] in v2 and preserved in the accepted-work-bound v3 terms (§16) |
| D5 | **Hold-and-review fraud posture** — flags hold earnings for admin review; multipliers become secondary | [BUILT] §17 holds, review/dispute state, release gating, and explanations share one governed chain |
| D6 | **Retargeting is in the MVP** (shape confirmed by D18/Q11, scope extended by D11) | [BUILT] provider-neutral aggregate source/link/segment/approval/delivery boundary (§22); legal and live-platform gates remain |
| D7 | **In-platform creative upload** (Q18 confirmed) | [BUILT] managed-file upload, malware scanning, review, and activation evidence boundary (§19); live storage/scanner authority remains environment-gated |
| D11 | **The 5-month client MVP proposal established the scope baseline** — retargeting at full Module G scope, CSV/PDF export and pilot deployment remain in scope; D18/D20 later supersede its native-app timing and any other conflict. | [BUILT] provider-neutral retargeting, report export, and release-preparation surfaces; approved staging/pilot execution remains external (§22/§27/§31) |
| D17 | **One encryption-provider boundary and ciphertext schema** spans pilot bank data and later KYC/national identifiers; W2-02D upgrades custody, not the data shape | [BUILT] §16.3/§19.3 provider-neutral custody boundary and shared ciphertext shape; production KMS/vault remains external |
| D18 | **Somto's final Q1-Q34 answer is the direct client authority, later clarified for Q11/Q24/Q30 by D20** — production screen-on PWA for the pilot, `payout_v3` base/premium zone pricing, clean-immediate/flagged-seven-day review, automated pilot transfers, 24-hour refund eligibility, Cardvert/Terrax Media and the Abuja pilot shape | [BUILT] provider-neutral product and control surfaces across §15–§25; live provider, legal, permit, method, device, staging, and pilot evidence remains gated |
| D20 | **The client approved the three implementation clarifications** — Q11 activation uses geography/time/context only and never person-level route retargeting; Q24 standard production waits 24 hours unless an advertiser requests expedited production and accepts an immutable refund waiver; Q30 defaults to Campaign Performance Analysis and includes true ROI only with conversion/revenue inputs plus an approved reproducible method | [BUILT] governed aggregate activation inputs, immutable waiver/production authority, and performance-only/conditional-ROI projections; live-use gates remain (§15/§22/§27/§35) |

Hard constraints (violating any of these is an architecture change, not a feature):

- **No realtime web push** — no WebSockets/SSE ([BUILT] §6.5; reaffirmed for
  target, §14.4). The MVP PWA polls; any later native push adapter does not
  relax this constraint.
- **Managed files only** — uploads use the §19 stored-file, scan, purpose,
  authorization, and private-object boundary; never add container-file or raw
  database-blob shortcuts.
- **Approval before driver work** — public driver self-registration/onboarding
  is built, but no applicant may receive work authority before the governed
  identity, payee, vehicle, and administrator approval chain completes (§23).
- **Browser never calls FastAPI** (§8.2). Native apps will (§23) — browsers never.
- **Raw location data never leaves the analytics domain** (§22.2) — new, binding now.
- Every build phase implementing a decision references its D-number in the commit
  message (per decisions-log usage rules).

---

## 4. Architectural principles

These govern every design choice below and every future one. When two rules seem
to conflict, the earlier-numbered principle wins.

- **P1 — Modular monolith, one deployable per tier.** One FastAPI app + one worker
  process + one Next.js app. No microservices, no service mesh at this scale.
  Modularity lives in the service layer, not the network. Split a service out only
  when a measured constraint (load, team, deploy cadence) demands it.
- **P2 — The database is the only source of truth.** Postgres holds all facts.
  Redis is disposable infrastructure (rate limits, queue transport, cache): losing
  Redis must never lose data and security-sensitive authentication/registration
  entry points fail closed until it recovers. Scheduled jobs derive
  their work-lists from DB state, not from queue contents.
- **P3 — Contract-first.** `openapi.json` is the API's identity; the three
  baselines (§9) move together; frontend types are generated, never written.
- **P4 — Thin routers, fat services, reusable everywhere.** Routers
  validate/authorize/delegate. Business logic lives in `app/services/*` and is the
  same code whether invoked by a request, a worker job, or a CLI.
- **P5 — Ports and adapters for every external vendor.** Payments, disbursement,
  messaging, object storage, map tiles, encryption/key custody: services depend on a small interface;
  vendor SDK code lives in `app/adapters/*`. Vendor choice ([OPEN] in several
  places) must never block or leak into domain design.
- **P6 — Money is boring.** Decimals as strings on the wire; append-only ledger;
  every computation stamped with a `formula_version`; every mutation audited;
  corrections are new entries, never edits.
- **P7 — Privacy by architecture.** GPS traces are personal data (NDPR).
  Trip-scoped tracking only; retention enforced by a job, not by promise; raw
  pings readable only by the analytics/fraud domain; everything advertiser-facing
  or exported is aggregated above a k-threshold.
- **P8 — Async means jobs, not push.** Background work = queued/scheduled jobs
  that are idempotent and re-runnable. Client "liveness" = polling. No
  WebSockets/SSE in the MVP target.
- **P9 — Idempotency at every retry boundary.** Ping batches (built), webhook
  events, job executions, notification sends: all carry a natural or explicit
  idempotency key and tolerate replay.
- **P10 — Smallest thing under all open options.** Where a question is [OPEN],
  build the smallest design that works under every still-open answer, and say so
  in the PR.
- **P11 — Every claim verifiable.** Architecture claims cite code or an executed
  check. Counts, behaviours and invariants in this doc carry verification
  comments where practical.
- **P12 — Agent-legible structure.** Follow the placement map (§30), the naming
  conventions (§29), and the amendment rule (§1). A feature an agent cannot
  place from this doc is a doc bug — fix the doc.

---

# PART II — CURRENT STATE (verified)

## 5. System overview **[BUILT]**

```
        ┌─────────────────────────── Browser ───────────────────────────┐
        │  Advertiser portal      Admin console      Cardvert Driver PWA │
        │  /advertiser/*          /admin/*           /driver/* (install-│
        │                                            able, GPS tracking)│
        └───────────────┬────────────────────────────────────────────---┘
                        │  HTTPS — session = JWT in httpOnly cookie
                        │  (browser NEVER calls FastAPI directly)
        ┌───────────────▼───────────────┐
        │  Next.js 16 App Router (BFF)  │  frontend/
        │  Server Components / Actions  │  typed client (openapi-fetch)
        │  proxy.ts fast-path redirects │  requireRole in server layouts
        └───────────────┬───────────────┘
                        │  Authorization: Bearer <JWT>, internal network
        ┌───────────────▼───────────────┐
        │  FastAPI  (app/)              │  /api/v1 — 282 operations
        │  SQLAlchemy 2 async + Alembic │  request/response + worker
        │  services layer, audit trail  │  enqueue (§6.5); no WebSockets
        └───────┬───────────────┬───────┘
                │               │
   ┌────────────▼─────────┐   ┌─▼──────────────────────────┐
   │ PostgreSQL 16 +      │   │ Redis 7                    │
   │ PostGIS 3.4          │   │ [BUILT] login rate-limit   │
   │ 112 mapped tables,   │   │ counters (F7) + arq queue  │
   │ (Point/MultiPolygon) │   │ (§6.5); disposable queue,  │
   └──────────────────────┘   │ fail-closed auth buckets   │
                              └────────────────────────────┘
```

Not boxed above: the arq `worker` container (§6.5, §14) shares the FastAPI
codebase/image and sits on the same Redis + Postgres. The target-state version
of this diagram is §13.

<!-- architecture-current-state:start -->
<!-- Generated by scripts/update_architecture_inventory.py; do not edit this block. -->

Current OpenAPI: **283 operations across 256 paths**; **282 operations under `/api/v1`** plus root `/health`.

| Prefix | Operations | Paths |
|--------|-----------:|------:|
| `/api/v1/admin/*` | 146 | 135 |
| `/api/v1/advertiser/*` | 53 | 40 |
| `/api/v1/auth/*` | 18 | 18 |
| `/api/v1/campaign-enquiries` | 1 | 1 |
| `/api/v1/driver/*` | 48 | 45 |
| `/api/v1/feedback*` | 5 | 5 |
| `/api/v1/health*` | 3 | 3 |
| `/api/v1/me` | 1 | 1 |
| `/api/v1/notifications/*` | 4 | 4 |
| `/api/v1/qr/*` | 1 | 1 |
| `/api/v1/webhooks/*` | 2 | 2 |
| `/health` | 1 | 1 |

SQLAlchemy metadata contains **112 mapped tables**.
Alembic contains **22 linear revisions**, from base `0106_development_baseline` to the single head `0127_payment_loose_ends`.

Required public driver-onboarding paths:

- `/api/v1/auth/driver-onboarding/files/uploads`
- `/api/v1/auth/driver-onboarding/files/uploads/{upload_id}/confirm`
- `/api/v1/auth/driver-onboarding/files/{file_id}/status`
- `/api/v1/auth/driver-onboarding/person-payee`
- `/api/v1/auth/driver-onboarding/vehicle`
- `/api/v1/auth/register-driver`
<!-- architecture-current-state:end -->

## 6. Backend architecture

### 6.1 Module layout **[BUILT]**

```
app/
├── main.py            # create_app(): middleware, CORS, error handlers, routers, root /health
├── api/v1/            # one router module per domain area + dependencies.py + router.py
├── core/              # config.py (pydantic-settings), security.py (JWT/argon2),
│                      # errors.py (AppError + envelope), middleware.py (request-ID)
├── db/                # base.py (DeclarativeBase), session.py (async engine/session)
├── models/            # SQLAlchemy models — 112 mapped tables (see §7)
├── schemas/           # Pydantic request/response models, incl. pagination + decimal mixins
├── services/          # all business logic; routers stay thin
└── seeds/demo.py      # demo seed CLI (python -m app.seeds.demo) — NOT an endpoint
```

**Invariant:** routers validate/authorize and delegate; business logic lives in
`app/services/*`. Follow this split for new endpoints. (Target-state additions to
this tree: §29.1.)

W3b (D81/REQ-162/163) places payout rules, evidence, daily terms, engine,
ledger, corrections and read projections in `services/payouts/`; billing
checkout, quotations, receipts, invoices, authority, gateway, settlements and
budget operations live in `services/billing/`. Shared primitives and read
queries have explicit imports; callers import their owning domain directly.
Existing complexity exceptions are attached to individual functions. Ping
ingestion shares the campaign lock before locking its trip; cancellation and
terms writers stay exclusive, with no reader-to-writer upgrades.

### 6.2 API surface **[BUILT]**

The generated current-state inventory above is the count and prefix-group
authority for the FastAPI surface.

Role-specific business endpoints live under `/admin`, `/advertiser`, or
`/driver` and use the matching dependency (`AdminUserDependency`,
`AdvertiserUserDependency`, `DriverUserDependency` in
`app/api/v1/dependencies.py`). The deliberate exceptions are public/session
`/auth`, user-scoped `/me` and `/notifications`, operational `/health`, and
signature-authenticated machine `/webhooks`. D122 adds public `/qr/{code}`:
a random-code lookup redirects only to the stored validated website and counts
anonymous daily scans; it accepts no identity, tenant or destination parameter.
New endpoints use one of those
existing authority shapes; they do not create an unclassified mixed-role
namespace.

**There is no seed endpoint.** Demo data is seeded by CLI only
(`python -m app.seeds.demo`), gated by `ALLOW_DEMO_SEED` (default `false`).

### 6.3 Auth model **[BUILT]**

- **Service-owned auth commands (R09, GOV-007):** login, password change,
  bearer issuance and refresh are reusable typed commands in
  `app/services/auth.py`. They own the business decision, the stable `AppError`,
  and the audit event; routers own the HTTP envelope, rate-limit accounting and
  the transaction — including committing an audited failure before returning its
  error, so a rejection's evidence is never rolled back with the request. A direct non-HTTP
  caller gets the same decision, error and audit row as a request. Lock order
  across the surface is fixed: password reset takes `password_reset_tokens` then
  `users`; login, change-password and admin status updates take `users` only.
- `POST /api/v1/auth/login` exchanges email+password for a bearer JWT.
- JWT: HS256, payload **`{sub, exp, iat, auth_time, sv}`**
  (`app/core/security.py`), default lifetime 60 min
  (`ACCESS_TOKEN_EXPIRE_MINUTES`).
- **Sliding session with a 12h absolute cap (F7):** `POST /api/v1/auth/refresh`
  rotates the JWT while `auth_time` is within
  `SESSION_ABSOLUTE_LIFETIME_MINUTES` (default 720); the cap is also enforced on
  every authenticated request (`app/api/v1/dependencies.py`). The driver
  tracking surface additionally rotates its cookie via `GET /driver/keepalive`.
- **Revocation (F7, extended by R09/R11):** `sv` (session_version) is compared
  against the DB on every request, invalidating all outstanding tokens except
  the fresh one returned by the flow that rotated it (`SESSION_REVOKED` /
  `SESSION_EXPIRED` error codes). Two authorities rotate it: a completed
  credential transition (change-password or password reset), **every real
  user-status transition**, and D26 global logout — see "User lifecycle" below.
  The private BFF logout transport locks and re-reads the user, verifies the
  presented `sv`, increments it once and writes `auth.session.revoked` in the
  same transaction. Refresh locks the same row and re-decodes the bearer before
  minting, so either race order leaves no valid pre-logout capability.
- **Strict bearer claims (R10):** every protected bearer request requires the
  complete signed claim set above. `sub` is the canonical lower-case hyphenated UUID
  string; `exp`, `iat`, `auth_time`, and positive `sv` are exact integers (no
  boolean, float, string, or null coercion); and timestamps must be representable
  with `auth_time <= iat < exp`, a non-future `iat`, and a future `exp`.
  Invalid claims use the stable 401 `INVALID_TOKEN` envelope, including refresh
  if expiry is crossed before its second decode.
- **`POST /api/v1/auth/change-password` (F7, fenced by R09):** requires the
  current password, refuses reuse, enforces min length, bumps `sv`, returns a
  fresh token. The transition runs against the `users` row locked
  `FOR UPDATE` and reloaded (`populate_existing`, so an already-loaded ORM user
  cannot decide on stale state): the locked `session_version` is snapshotted and
  must still equal the bearer's `sv`, status is re-checked, and only then is the
  current password verified against the locked hash. A caller that lost a race
  to another credential transition gets `SESSION_REVOKED` instead of
  overwriting it.
  Current-password guesses share the login rate-limit buckets (refunded once
  the password is proven) and failures are audited
  (`auth.password.change_failed`).
- **`must_change_password` (F7):** set on admin-created users; every endpoint
  outside `{/me, /auth/change-password, /auth/refresh, /auth/logout}` returns 403
  `PASSWORD_CHANGE_REQUIRED` until the password is replaced.
- **Login rate limiting (F7, D45):** Redis-backed, per-account 5/15 min and
  per-IP 150/5 min blocking; global 250/5 min is an alert-only threshold,
  never a global sign-in lockout. Atomic Lua reserve/refund, **fail-closed with a
  stable 503** when Redis is down; trusted-client-IP header honored only behind the documented
  edge preconditions (§12, runbook).
- Passwords: argon2 (`argon2-cffi`), enforced minimum length 12
  (`PASSWORD_MIN_LENGTH`, validator refuses lower). Request-path hashing and
  verification run off the event loop with a four-thread limiter per API
  process; cancellation waits for the work to finish. Login first serializes
  normalized-email attempts with a PostgreSQL transaction advisory lock for
  both known and unknown accounts, before locking an existing user row.
  Synchronous seed helpers remain available.
- Roles: exactly **`admin`, `advertiser`, `driver`** — `UserRole` StrEnum plus a
  DB check constraint `ck_users_role`. <!-- verified: app/models/user.py -->
- **Staff departments and capabilities (REQ-346, D181) [BUILT]:** a staff
  login (role `admin`) holds one or more departments in
  `users.staff_departments` (`super_admin`, `operations`, `compliance`,
  `finance`, `customer_service`; check constraint `ck_users_staff_departments`
  allows departments only on `admin` logins). `app/core/staff_access.py` is the
  one code table: 39 capabilities and the departments that hold them. Super
  Admin holds all 39; a staff login with no department holds none; unknown
  stored values grant nothing. Operations, Compliance, Finance and Customer
  Service all hold `staff.read` (ordinary staff reads) and `review_files.view`
  (artwork and installation photo files). `identity.reveal` (NIN, identity and
  car document files) and `routes.view` are Compliance's; `bank.reveal` is
  Finance's; `staff.manage`, `audit.read_all`, `system.tools` and
  `overview.read` are Super Admin's only.
  - **Route gate.** Every `/api/v1/admin/*` route declares its capabilities
    with `Annotated[User, staff(Capability.X)]` (`app/api/v1/dependencies.py`).
    The gate admits an active `admin` login holding at least one declared
    capability; a non-staff caller gets `FORBIDDEN_ROLE`, a staff caller
    without one gets 403 `FORBIDDEN_DEPARTMENT` with the owning departments in
    `details.departments` and nothing else disclosed. A gate with no
    capability cannot be built. `tests/staff_capability_matrix.py` is the
    hand-written route-to-capability table; a test fails if any staff route is
    missing from it or declares a different capability.
  - **In-transaction recheck.** Every service that acts on a staff decision
    requires the exact capability on the locked actor row under its existing
    lock, so losing a department takes effect on the next request. Seven mixed
    routes (create user, update user, update driver profile, file download,
    bank number reveal, alert resolve, company profile update) declare every
    capability that may enter and then require the exact one for what is being
    done; a patch needs every capability its fields implicate or is refused
    whole. Compliance may reveal a bank number (`identity.decide`) only for
    the subject's latest identity-and-bank submission awaiting review, that
    exact bank account version, and purpose `person_payee_approval`. Nested
    commands pass the caller's capability down (for example, installation
    approval starts the job and reserves the liability under
    `installation.review`). Before sending, the payment worker requires
    `payouts.prepare` of each run's preparer and requester and
    `payouts.approve` of its approver.
    Webhook, provider and scheduled-job paths keep their system authority.
  - **Automatic accounts.** The automatic-payout and report-automation
    accounts hold no department and keep their identity-based checks; they
    are hidden from staff lists and cannot be edited.
  - **Staff management (`staff.manage`).** `POST /api/v1/admin/users` with
    `role: "admin"` requires at least one department and the acting Super
    Admin's current password. `PATCH /api/v1/admin/users/{user_id}` with a
    department change also requires that password and rotates the target's
    `session_version`, ending its sessions; leaving the `admin` role clears
    the departments. Nobody changes their own role, status or departments
    (`SELF_LOGIN_CHANGE_FORBIDDEN`, D171). The last active Super Admin cannot
    be removed, demoted or suspended (409 `LAST_SUPER_ADMIN`); actor and
    target are locked in id order before the count, proven by a concurrent
    PostgreSQL test. `GET /api/v1/admin/users/{user_id}` returns the user,
    `staff_departments`, `can_change_departments` and `can_change_status`.
    `create_staff` makes a Super Admin.
  - **`GET /api/v1/me`** carries `staff: {departments, capabilities}` for
    staff and `null` for drivers and advertisers. The frontend uses it only to
    choose menus; the server stays the gate.
  - Migration `0124` made every human staff login Super Admin; until each
    department's workspace ships, existing staff and demo logins stay Super
    Admin.
- **User lifecycle (R09):** suspended and disabled users are rejected at login
  **and** on every authenticated request. Any real change of `status` rotates
  `session_version` in the same locked transaction as the status write — into
  containment, **and back out of it on reactivation** — so no capability issued
  under the previous status survives the transition. Restating the current
  status is not a transition and rotates nothing. Because an unused password
  reset is fenced on the `session_version` captured at issuance, containment
  also invalidates outstanding reset tokens without a separate revocation
  record; reset completion additionally re-reads live status under its lock and
  refuses a contained account with the generic invalid-token response, leaving
  the token unconsumed.
- **Administrator grants (AUT-006, D27):** creating an administrator (including
  an invitation), changing an active non-admin user to `admin`, and activating
  an existing inactive administrator require the acting administrator's current
  password. The service locks and reloads actor and target in UUID order and
  rechecks the actor's active admin role and presented `session_version` before
  verifying the password. Invited administrators cannot authenticate or use
  previously issued credentials to activate themselves. A
  credential proof reserves the existing login failure buckets and fails closed
  if that Redis authority is unavailable; only a correct proof refunds the
  reservation. A successful elevation increments the target's
  `session_version` exactly once
  in the same transaction, invalidating all earlier bearer, refresh and password
  reset capabilities; a combined status/elevation update still rotates once.
  Missing or incorrect proof, stale or contained actor authority, and a target
  disabled before the target lock resolves leave the target unchanged and write
  no success audit. Exact role/status no-ops do not repeat elevation proof or
  revocation. Non-admin creation and ordinary status changes retain their prior
  behavior. No per-device session state or migration is added.
- Advertiser/admin users are created by admins (`POST /api/v1/admin/users`);
  drivers enter through the public, non-enumerating application/onboarding
  routes and remain unable to work until the governed approval chain completes.
  Config guards: JWT secret must be changed and ≥32 chars outside local/test
  environments; wildcard CORS origins refused outside local/test.
- Do not add other claims named `sv`. MVP auth evolution beyond F7 is password
  reset and production-PWA hardening (§23); native refresh grants are Phase 2.

### 6.4 Cross-cutting API conventions — INVARIANTS **[BUILT]**

Every new endpoint must obey all of these:

1. **Error envelope.** All errors — `AppError`, HTTP exceptions, validation — are
   rendered by the handlers in `app/core/errors.py` as:
   ```json
   { "error": { "code": "...", "message": "...", "details": {}, "request_id": "..." } }
   ```
   Raise `AppError(code, message, status_code=..., details=...)` in services;
   never hand-roll error JSON. Validation failures return 422 with code
   `VALIDATION_ERROR`. **[BUILT] FND-07 (RM7):** the four
   vehicle/assignment/driver/trip exclusivity constraints are registered in
   `app/db/integrity.py`, and a lost DB race at assignment create/activate or
   trip start returns the same stable 409 code as its guarding pre-check —
   unrelated integrity failures stay unexpected 500s.
2. **Request IDs.** `RequestIdMiddleware` accepts or generates `X-Request-ID`,
   echoes it on the response, and injects it into every error envelope.
3. **Pagination.** Every list endpoint returns `{items, total, limit, offset}`.
   No cursors, no bare arrays.
4. **Decimals cross the wire as strings.** Money and rates are `Decimal` in
   Pydantic and serialized via `DecimalStringMixin` (`app/schemas/payouts.py`).
   Never emit floats for money.
5. **Geo data is GeoJSON.** Campaign zones accept/return GeoJSON geometry dicts
   (MultiPolygon, SRID 4326, PostGIS-validated with an area cap); heatmaps return
   a GeoJSON `FeatureCollection` (`HeatmapFeatureCollection`).
6. **Idempotency where writes can retry.** Ping ingestion
   (`POST /driver/trips/{id}/pings`) carries a client `idempotency_key`, unique
   per `(trip_session_id, idempotency_key)` (DB constraint
   `uq_location_ping_batches_trip_idempotency_key`); replays return the recorded
   batch instead of double-counting. Apply the same pattern to any future
   retry-prone write (P9).
7. **[BUILT — W2-02C] New creatives are managed-file records.** Each new
   `campaign_creatives` row binds one tenant-owned, purpose-matched clean
   `stored_files` row; MIME and checksum are server-derived. Nullable
   `asset_url` remains only for readable legacy rows and cannot authorize a
   new offer or activation (§19, D7).
8. **Computation is versioned.** Analytics/impressions/payouts stamp a
   `formula_version` (`route_analytics_v1`, `impressions_v1`, `payout_v4`) from
   settings. Changing a formula means bumping its version, not silently changing
   outputs.
9. **Audit trail.** Mutating flows write `audit_events` via
   `app/services/audit.create_audit_event` — **mandatory for all new
   mutations.** F7 added authentication events (`auth.login.succeeded/failed/
   rate_limited`, `auth.password.changed/change_failed/change_rate_limited`),
   the admin-only filterable
   `GET /api/v1/admin/audit-events` API (Super Admin, `audit.read_all`, since
   D181), the activity UI (now `/admin/administration/activity`), and query
   indexes (migration `0012`). **[BUILT] S4 backfill:** trip start/end
   (`driver.trip.started/ended`), analytics recompute
   (`admin.trip_analytics.recomputed`), traffic-density profile create/update
   and impression estimation (`admin.traffic_density_profile.*`,
   `admin.impression_estimate.computed`) now write audit events atomically
   with their mutation, and the route-table-driven regression test
   (`tests/test_audit_route_coverage.py`) fails on any future unregistered
   mutating route.
   **Approved exception (S4, orchestrator-approved):** ping-batch ingestion
   (`POST /driver/trips/{id}/pings`) writes NO audit event — at ~1 batch per
   10–15 s per active vehicle it would make this append-only, indefinitely
   retained table >90% telemetry noise. The immutable, idempotency-keyed,
   payload-hashed `location_ping_batches` row is the compensating ingestion
   evidence, and its destruction is itself evidenced in `data_purge_audit`
   (§24.2.4). Idempotent replays perform no mutation and create no audit
   event.
   **[BUILT — W2-02E]** The residual S4 gaps are closed: successful session
   refresh, driver self-profile update, and driver assignment accept/decline/
   deactivate mutations write actor/entity audit events in the same
   transaction. Idempotent assignment retries do not amplify audit rows.
   The coverage registry now has no known unaudited mutating route.

### 6.5 Background / async story **[BUILT]**

**One arq worker — everything else strictly request/response.** No Celery, no
`BackgroundTasks`, no schedulers in the web process, no WebSockets, no SSE.
<!-- verified: grep BackgroundTasks|celery|websocket app/ → 0 hits -->
Until this change the story was "none — strictly request/response"; the §14
trip-processing pipeline is now **[BUILT]**: one arq worker (`app/jobs/*`,
compose service `worker`) completes missing rows for **sealed** trips (RM3: the
seal, not the end, is the money-chain trigger) and refreshes
an impression estimate when its analytics or open-fraud inputs are stale. It is
fed by a fail-open enqueue-after-commit on trip seal
(`app/core/trip_enqueue.py`) and backstopped by a Postgres-derived cron sweep,
plus a seal sweep. Under D25/migration `0074`, ordinary client End requires
exact signed v2 manifest reconciliation; grace expiry alone never seals it.
**[BUILT — D143 / REQ-264, integration awaiting full CI/merge]** The sweep also
auto-ends an active trip after two hours without a received batch, using the
server-attested signed-batch manifest described in §14.3, with gaps allowed.
Admin recompute endpoints remain the synchronous recompute/override tools.
Redis's consumers: **[BUILT] F7 login rate limiting** (`app/core/rate_limit.py`
— fail-closed under D27/R12 when Redis authority is unavailable) and **[BUILT]**
the arq queue (still
disposable — the sweep re-derives work from Postgres). Do not introduce
queues/realtime ad hoc — §14 remains the one sanctioned design.

## 7. Data model

### 7.1 Entities **[BUILT]** — 112 mapped tables

The groups below describe selected load-bearing entities rather than an
exhaustive table catalogue. SQLAlchemy metadata and the generated sentinel
are authoritative for the complete mapped-table count.

Identity & orgs:

| Table | Purpose / key relationships |
|-------|------------------------------|
| `users` | All humans; `role` ∈ admin/advertiser/driver (check constraint); argon2 hash; status lifecycle; F7 adds `must_change_password` + `session_version` (migration `0011`) |
| `advertiser_organizations` | Advertiser tenant; currency; status |
| `organization_memberships` | user ↔ advertiser_organization, with membership role/status |
| `audit_events` | Append-only audit trail; `actor_user_id → users` (SET NULL); F7 adds created_at/action/entity query indexes (migration `0012`) |
| `data_purge_audit` | Append-only purge-evidence lifecycle events (S4, §24.2.4 — NDPA compliance artifact; partial unique `dropped` per partition; migration `0014`) |

Supply side (drivers/vehicles):

| Table | Purpose / key relationships |
|-------|------------------------------|
| `driver_profiles` | 1:1 extension of a driver `user`; onboarding status |
| `vehicles` | Owned by `driver_profiles`; type/status enums |

Demand side (campaigns):

| Table | Purpose / key relationships |
|-------|------------------------------|
| `campaigns` | Owned by `advertiser_organizations`; budgets, dates, status; `created_by_user_id` |
| `campaign_creatives` | Campaign creative metadata plus a unique clean managed-file binding for new writes; nullable URL is legacy-read-only (see §6.4.7/§19) |
| `campaign_zones` | Geo targeting per campaign; **PostGIS `geometry(MultiPolygon,4326)`**; zone type (target/bonus/exclusion-style) |
| `campaign_payout_rules` | Per-campaign payout rates (per-km, per-active-hour, zone bonuses, impression rate, fraud multipliers, min/max) |

Matching & execution:

| Table | Purpose / key relationships |
|-------|------------------------------|
| `campaign_assignments` | campaign ↔ driver_profile ↔ vehicle; status lifecycle; `assigned_by_user_id` |
| `campaign_activation_events` | Assignment lifecycle event log |
| `trip_sessions` | A tracked drive under an assignment; denormalized FKs to campaign/driver/vehicle; timestamps only — **no geometry columns**. D25 adds protocol version, immutable v2 manifest header, verified signed receipt and grace-marker authority. D143/migration `0120` adds `auto_ended` seal reason for server-attested inactive-trip finality (§14.3). |
| `trip_evidence_manifest_entries` | D25's append-only ordered v2 descriptors: exact trip/batch sequence, idempotency key, canonical payload hash/version and submitted count; unique by trip+sequence and trip+key. |
| `location_ping_batches` | Idempotent ingestion envelope (unique trip+key) with canonical hash/version, submitted/accepted/rejected conservation, manifest scope and an immutable signed receipt; purged only when zero pings remain (§24.2.1). |
| `location_pings` | Individual GPS points per trip/batch; **monthly range-partitioned by `recorded_at`** with composite PK `(id, recorded_at)` (S4, migration `0014`, §24.2.2) |

Derived (analytics → money):

| Table | Purpose / key relationships |
|-------|------------------------------|
| `trip_analytics` | Per-trip route metrics (distance, active time, zone overlap), `formula_version` |
| `fraud_flags` | Typed/severity-classed flags against trips; links to trip_analytics. Serialized lifecycle `open → confirmed \| dismissed` carries coherent reviewer/time/note evidence; partial unique index `uq_fraud_flags_trip_nonterminal_flag_type` dedupes each trip/type while the hold remains active (`open \| confirmed`) |
| `fraud_assessments` | One current attempt per sealed trip (`pending \| clean \| flagged \| error`) with formula, analytics/input fingerprints and current-flag provenance; pending/error never count as successful-current |
| `route_replay_signatures` | One current detector/config/analytics-bound signature per trip; indexed absolute-payload and time-shift-normalized hashes support bounded cross-trip/account replay reconciliation without persisting raw route facts in review evidence |
| `traffic_density_profiles` | Admin-managed density inputs for impression math |
| `impression_estimates` | Per-trip estimated impressions + confidence, links density profile; one partial-index-pinned canonical authority per trip/formula while additional profiles remain non-authoritative scenarios |
| `campaign_payout_rule_revisions` | Append-only effective-dated payout-v3 rule revisions (MNY-06A) |
| `assignment_rule_bindings` | Acceptance-time frozen payout terms and eligibility/geography fingerprints (MNY-06B) |
| `payout_correction_orders` | Maker-checker projected correction lifecycle with value-complete evidence (MNY-06C) |
| `payout_calculations` | Per-trip payout math snapshot (rule inputs + fraud multipliers) |
| `earnings_ledger_entries` | Driver earnings ledger (typed, statused entries) |
| `payout_recovery_offsets` | D146 / REQ-260/262 final noncash settlement, linking an overpaid source trip to a funding ledger entry within one driver/currency; positive amount, request identity and either a staff actor or automatic run; migration `0121` |

Notes:
- PostGIS columns use **hand-rolled `UserDefinedType`s** (`PostGISPoint`,
  `PostGISMultiPolygon`) that compile to `TEXT` on SQLite for unit tests — the
  project deliberately does **not** use GeoAlchemy2. Follow the same pattern for
  new geometry columns.
- All PKs are UUIDs with `gen_random_uuid()` server defaults (exception:
  partitioned `location_pings` uses composite `(id, recorded_at)` because
  PostgreSQL requires the partition key in unique constraints — S4);
  timestamps are timezone-aware with `func.now()` defaults; enums are Python
  `StrEnum` + DB check constraints (not native PG enums).
- The derived chain is **trip_sessions → trip_analytics → (route_replay_signatures
  → fraud_flags → fraud_assessments, impression_estimates) → payout_calculations →
  earnings_ledger_entries**; each step stores enough context to be queried
  independently.
- Additional built billing, notification, file, audience, privacy, measurement,
  reporting and payout-execution tables follow the boundaries specified in
  their Part III sections and indexed in §30.

### 7.2 Migration policy **[BUILT]**

- Alembic has **22 linear revisions**, from base `0106_development_baseline` to the single head `0127_payment_loose_ends`.
  <!-- verified by scripts/update_architecture_inventory.py from Alembic's ScriptDirectory -->
- The baseline enables `pgcrypto` + `postgis`.
- D83 authorizes the one-time development squash because there is no live data.
  `tests/test_architecture_current_state.py` pins the single baseline and
  requires one linear head; current schema/protection tests
  verify fresh bootstrap, immutable evidence and database parity. Subsequent
  schema changes receive new, unique migration numbers.
- **[BUILT]** Revision-gated restore: `scripts/db_restore.sh` restores into a
  temporary database, validates the dump's Alembic revision against the
  checked-out head (refusing unknown revisions; older ones need `--upgrade`),
  and only then swaps it into place. API, frontend, and the worker (required
  since S4; its profile exists for quiescing like this) are
  quiesced during the swap; frontend/worker running state is preserved.
  Exercised by a local drill — it is **not** a CI job.

## 8. Frontend architecture

### 8.1 Stack **[BUILT]**

`frontend/` — Next.js **16.2.10** App Router, React 19, TypeScript `strict: true`,
Tailwind **v4** (CSS-first `@theme`), zod, react-hook-form, MapLibre GL +
terra-draw (zone drawing), openapi-fetch + openapi-typescript. Vitest (unit) +
Playwright (e2e). <!-- verified: frontend/package.json, tsconfig.json -->
(`@tanstack/react-query` is declared in package.json but currently unused in
`src/` — its sanctioned adoption path is §27.2.)

### 8.2 BFF pattern — THE invariant **[BUILT]**

Custom unsafe `/api` commands require an exact `PUBLIC_ORIGIN` match before
parsing or backend relay. Missing/null origins, contradictory Fetch Metadata and
incorrect media types fail closed. JSON is the default; only the aggregate
export form and explicitly bodyless commands use other body contracts. Missing
production origin configuration denies mutations. Server Actions retain Next's
own origin boundary and backend authorization; public backend webhooks remain
on the separately authenticated edge path. Report authorization refreshes locked
User, Organization, Campaign and Membership state before using their authority.

**The browser never calls FastAPI directly.** All backend access happens on the
Next.js server. Request flow:

```
1. Browser submits <form> / navigates
2. proxy.ts (src/proxy.ts) — unsafe /api commands pass the shared mutation boundary;
   no session cookie on /advertiser|/driver|/admin → redirect /login
   (exception: /driver/manifest.webmanifest stays public — browsers fetch manifests without cookies)
3. Server layout calls requireRole(role) (src/lib/auth/current-user.ts)
   → getCurrentUser() → GET /api/v1/me with the JWT from the httpOnly cookie
   → wrong role redirects to that role's home; no user redirects to /login
4. Server Component / Server Action creates createApiClient(token) (src/lib/api/client.ts)
   → openapi-fetch typed client, baseUrl = API_BASE_URL, cache: "no-store"
   → Authorization: Bearer <token> over the internal network
5. Non-OK responses throw a typed ApiError (src/lib/api/errors.ts) mapped from the
   backend error envelope; auth errors (401/403) route the user back to login
```

Session handling (`src/lib/auth/session.ts`): the backend JWT is stored in an
**httpOnly, sameSite=lax, secure-in-prod cookie** (`mobility_session`), `maxAge`
equal to the JWT's `expires_in`. No localStorage, no client-readable token.
**Sliding session (F7):** the middleware rotates a near-expiry cookie on GET
navigation via `POST /api/v1/auth/refresh` (non-verifying JWT peek in
`src/lib/auth/token.ts`); the driver tracker pings `/driver/keepalive` every
10 minutes while tracking. That route revalidates `/me`, driver role and any
near-expiry refresh on the server: revoked/missing/wrong-role sessions clear
the cookie and stop capture, while a provider/network outage degrades the
tracker without pretending the session was renewed. Confirmed global logout
broadcasts the same-origin stop signal and retains encrypted local trip
evidence; an unconfirmed logout outage remains local and visible. The 12-hour
absolute cap is enforced by the backend; when it lapses, the next validation
401s and the user lands on `/login` with no redirect loop. Forced password
change (`must_change_password`) is enforced per-request by `requireRole` in
every protected server layout.

Rules for agents:
- Backend truth is authoritative: `proxy.ts` and `requireRole` are UX
  conveniences; every proxied call is re-authorized by FastAPI. Never treat a
  frontend check as the security boundary.
- `server-only` imports guard `env.ts`, `client.ts`, `session.ts`,
  `current-user.ts` — keep it that way. Client components receive data via props
  or call Server Actions; they never import the API client.
- Server env (`src/lib/env.ts`, zod-validated): `API_BASE_URL`,
  `SESSION_COOKIE_NAME`, `NODE_ENV`. Nothing backend-related is `NEXT_PUBLIC_`.

### 8.3 Directory layout **[BUILT]**

```
frontend/src/
├── proxy.ts                    # Next middleware (fast-path auth redirects)
├── app/
│   ├── layout.tsx, page.tsx, login/, error.tsx, not-found.tsx
│   ├── change-password/        # forced password change (advertiser/admin) (F7)
│   ├── apply/                  # public driver application entry point
│   ├── api/                    # same-origin route handlers for application, file,
│   │                           # notification, evidence and report-download flows
│   ├── advertiser/             # portal: campaigns/maps/reports, billing/company,
│   │                           # planning sources and governed notification preferences
│   ├── admin/                  # console: identity/onboarding, campaigns/assignments,
│   │                           # billing, payouts, fraud, planning, measurement and audit
│   └── driver/                 # Cardvert Driver PWA
│       ├── (portal)/           # guarded route group: layout (requireRole("driver")),
│       │                       # home, assignments, track, earnings, profile, capabilities
│       ├── change-password/    # forced driver password change, inside PWA scope (F7)
│       ├── keepalive/          # cookie-rotation GET for the tracking surface (F7)
│       └── manifest.webmanifest/route.ts   # scoped PWA manifest (route handler)
├── components/  (shell/ app chrome, ui/ primitives, charts/, driver/ tab-bar + sw-register)
└── lib/         (api/ client+errors+schema.d.ts, auth/, campaigns/, zones/, map/, fonts, format)
```

Per-surface server actions live next to their routes (`actions.ts` files) —
follow that colocation for new features.

### 8.4 Typed client generation **[BUILT]**

`src/lib/api/schema.d.ts` is **generated, never hand-edited**, from the repo-root
`openapi.json` via `npm run api:types` (openapi-typescript). `npm run api:sync`
pulls a fresh `openapi.json` from a running backend (`localhost:8000`) then
regenerates. See §9 for the drift gate.

### 8.5 Design system **[BUILT]**

- Tokens are Tailwind v4 `@theme` variables in `src/app/globals.css`. D98
  replaces selectable product directions with one white/brand-green palette;
  theme registry, picker and stored-choice bootstrap are removed. Advertiser
  and driver typography/surfaces use their portal scope; admin keeps its
  existing typography, geometry, navigation, side panels and behaviour.
- Fonts (`src/lib/fonts.ts`): Fraunces, Inter, Big Shoulders, Poppins, Archivo
  and IBM Plex Mono are self-hosted. Public Terrax styling is namespaced apart
  from the product palette.

### 8.6 Cardvert Driver PWA **[BUILT]**

- Installable **scoped** to `/driver`: manifest route handler (name "Cardvert
  Driver", `standalone`, portrait, `scope: /driver`) so the driver surface
  installs as its own app while advertiser/admin stay regular web.
- Service worker `public/driver-sw.js`, registered production-only with scope
  `/driver`: cache-first for hashed `/_next/static/` assets, **network-only for
  all navigations and API calls** (authenticated data must never be SW-cached),
  truthful inline offline fallback page. Activation removes only older
  Cardvert-owned caches. Keep the SW auth-safe — never add API caching.
- Trip tracking (`app/driver/(portal)/track/trip-tracker.tsx`) acquires one Web
  Locks writer before Start and holds it through visible capture, final drain,
  End and uncertain-response reconciliation. Current visibility, wake lock,
  location permission, server-validated session and durable storage derive the
  `active | degraded | stopped` state; loss stops capture and resume revalidates
  authority. This is foreground/screen-on only per D18—no background claim.
- Location-bearing pings, batches, metadata and terminal dead letters are
  driver-bound AES-GCM records in IndexedDB. The shipped v1 database upgrades
  in place under a migration lock; unresolved ownership or crypto/storage
  failure keeps the queue unavailable. In-tab mutations serialize, each cut
  mints one stable idempotency key, retry keeps the identical payload, and only
  a complete signed accepted/dropped acknowledgement removes a batch.
  End waits for the current drain, derives its watermark from durable counters
  and dead letters, and reconciles ambiguous server authority before resuming
  or releasing the writer.
- Campaign history and earnings are read-only projections of the existing
  assignment, daily-rate payout breakdown, ledger-summary and fraud-hold contracts.
  The PWA renders every canonical settlement category independently and joins
  a pending trip to an active public hold only for `assessment_pending`,
  `under_review` or `issue_confirmed`; it never calculates a balance or creates
  a second money/hold authority. Provider failure is distinct from a successful
  empty result and withholds money and mutation UI.
- Disputes and sanitized in-app notices remain same-origin session/BFF flows.
  Notification queries are scoped to the current user, hidden and removed on
  offline, auth failure or shell disposal, and privileged mutations are disabled
  offline. Already-rendered campaign, money, hold and dispute authority is
  replaced immediately on the browser's offline event. The offline navigation
  response is an explicit `503`, `no-store`
  explanation and contains no cached earnings, review, location or identity
  state. W4-01D's production-build rehearsal exercises this boundary in
  Chromium and an iPhone-sized WebKit profile; it is provider-neutral evidence,
  not physical-device, live-provider or store-distribution validation.

## 9. API contract discipline

<!-- BEGIN coverage-receipt amendment: REQ-249 / D136 -->

**Coverage receipt semantics (D136 / REQ-249) [TARGET — local checks passed; repository CI pending]**

The caller's explicit ancestor selects changed-code comparison and current trusted
floors. A changed adopted receipt is reconstructed from its separately validated
`source_parent_sha` ancestor and that ancestor's exact previous-baseline digest;
branch and master events may use different comparison bases for identical source.
Each receipt field must validate: eligible source content and inventory, critical
membership, measurement policy, origin/previous-baseline lineage, adopted metrics
and producing runtime. Adopted floors cannot decrease against either applicable
prior floor; current global/critical measurements must meet both the current-event
and adopted floors with D41's existing 0.3-percentage-point tolerance. D32's 90/80
changed-code thresholds, eligibility and guarded instrumentation remain unchanged.
D36 exact candidate/report-hash/runtime provenance remains mandatory; an older
origin cannot reopen runtime reconciliation behind a version-3 event baseline.
The unchanged-baseline path continues to permit covered source edits.

`policy_sha256` binds an explicit workflow measurement projection plus the
checker, parsed coverage/pytest configuration, measurement-tool dependency versions,
frontend tooling lock closure, production requirements, Node
version file, shard/installation helpers and local candidate-verification action.
The projection covers ordered producer/preparation steps (including new commands),
effective env/shell/working-directory, runtime setup, shard membership, services,
coverage flags and report production. It requires the four measurement jobs and
their report/verification commands, and rejects unsupported relevant mappings,
aliases and duplicates. Workflow scheduling and setup-cache/artifact-upload
metadata are excluded; frontend measurement ends at its first report upload.
Lint/typecheck step context, new lifecycle hooks and changed script bodies stay
bound; only the known lint/typecheck script bodies are exempt. Existing
instrumentation validation is reused.
This amends D33's policy-content meaning and D41(a)'s exact adopted-receipt
comparison wording only. No schema or baseline refresh is part of REQ-249;
the changed checker/hash still needs a separately reviewed D33 refresh and full
CI before actual repository receipt acceptance can be claimed.

Unrelated pyproject tool sections (including basedpyright), package metadata,
frontend build scripts and packages outside the measurement-tool closure
are excluded. Python coverage/pytest/pytest-plugin requirements, explicit pins
on their reviewed tooling dependency closure, and frontend preparation/test/install
lifecycle hooks remain bound.

<!-- END coverage-receipt amendment -->

D81 adds separately aggregated 85% branch floors for money and privacy to CI,
using the exact source groups in `check_changed_coverage.py`. Missing required
modules or executable LCOV fails closed; empty package files add no branches.
D32/D36 frontend and backend ratchets remain. Any scope or policy change uses
D33's independently reviewed receipt. D135/REQ-248 permits a receipt-only final
commit plus necessary delivery/policy record docs to reuse completed CI
from its exact measured source candidate when all noncoverage jobs pass. A sole
stale-receipt inventory/policy guard failure requires strict same-artifact D33
qualification and independent receipt review; retain the raw failed CI verdict.
Reuse also requires independent proof of unchanged
runtime/source/dependencies/tests/build/workflows/instrumentation/coverage
policy/eligible inventory. Any change to those inputs requires fresh full CI.
Strict whole-range D33 proof and exact nonregression, final consolidated medium
PASS, non-squash merge and post-merge master green remain required. Automatically
triggered receipt-only CI is informational only after equivalence is established.


**[BUILT]** Three baselines exist and must move together on any contract change:

1. `openapi.json` (repo root) — the committed contract, source for type generation.
2. `frontend/src/lib/api/schema.d.ts` — generated types (`npm run api:types`).
3. `docs/api/openapi.snapshot.json` — pretty-printed, key-sorted snapshot
   (regeneration snippet in README §"MVP Contract Baseline"). Currently
   semantically identical to `openapi.json` (formatting differs by design).

The shared `ErrorResponse` describes the runtime `error` envelope, including
required code, message, details and nullable request ID. FastAPI's common 422
response uses this model, so OpenAPI and generated clients do not advertise
`HTTPValidationError`. Both framework request validation and domain validation
retain their existing codes and details; rejected inputs are not echoed.

**CI drift gate [BUILT]:** the frontend workflow regenerates `schema.d.ts` from
the committed `openapi.json` and fails on any diff ("Contract drift check" step
in `.github/workflows/ci.yml`). Backend contract tests
(`tests/test_openapi.py`) assert the schema generates with expected paths.

**Rules for agents:**
- A contract change is its own commit that moves **all three baselines** plus the
  backend change that caused it. Never regenerate `schema.d.ts` from anything but
  the committed `openapi.json`.
- Flow: change backend → run backend → `npm run api:sync` (refreshes
  `openapi.json` + `schema.d.ts`) → regenerate the snapshot → commit together.
- Nothing outside `docs/api/` and `openapi.json` is a contract artifact; don't
  invent new baselines.

## 10. Environments & infra

### 10.1 Docker compose topology **[BUILT]**

`docker-compose.yml` services:

| Service | Image/build | Host port | Notes |
|---------|-------------|-----------|-------|
| `api` | repo `Dockerfile` (digest-pinned Python 3.12), uvicorn `--reload`, source bind-mounted | **8000** | shared `x-backend-env` anchor; depends on db, redis |
| `worker` | repo `Dockerfile`, `arq app.jobs.worker_entry.WorkerSettings`, source bind-mounted | — (none) | shared `x-backend-env` anchor; depends on db, redis; strict pre-socket Redis config boundary; post-trip pipeline + sweep (§6.5, §14) |
| `db` | `postgis/postgis:16-3.4` | **5433** (compose) → **5434 on this machine** via gitignored `docker-compose.override.yml` (5433 taken by another project) | volume `postgres_data` |
| `redis` | `redis:7-alpine` | 6379 | login-rate-limit counters + arq queue, both disposable (§6.5) |
| `frontend` | `frontend/Dockerfile` (multi-stage node:22-alpine, standalone build, non-root user) | **3100**→3000, **profile `full` only** | `docker compose --profile full up`; local dev normally runs `npm run dev` on 3000 instead |

The API image defaults to two uvicorn worker processes (`WEB_CONCURRENCY=2`),
overridable at runtime. Production and R59 command overrides inherit that
default; each process owns a database pool of five connections plus ten
overflow connections. The arq worker remains a separate process. Deployment
connection headroom must include every API pool and other database consumers.

Local quirks: the db override file is **gitignored** — fresh clones get 5433;
this machine uses 5434. Frontend dev on 3000 can collide with other local
projects (Next will auto-pick another port; the compose profile avoids it by
mapping 3100).

### 10.2 Configuration **[BUILT]**

**D117 / REQ-216:** 45 existing numeric security, expiry, file/scanner, tracking,
zone-size, worker and email retry limits are code constants with the exact prior
values, excluded from deployment settings. Site hosts, URLs, secrets, active key
versions, trusted proxies and SMTP transport configuration remain configurable.
The fraud review target is seven days; expiry never releases a pay hold.
Phone verification needs only the Terrax support destination, defaulting to
+2347074200080 (client 07074200080); operator switch/name/reference are removed.
Expiry, attempts and staff audit are unchanged. Earlier adjustable numeric or
operator provisioning descriptions are superseded by this amendment.


- Backend: pydantic-settings (`app/core/config.py`) reading env/`.env`;
  `.env.example` at repo root enumerates every knob (JWT, tracking-validation,
  route-analytics, impression, payout, heatmap tunables, `ALLOW_DEMO_SEED`).
  Settings are validated aggressively at startup (positive ranges, ratio bounds,
  env-gated secret/CORS guards). New tunables go through Settings +
  `.env.example` + compose env, not hard-coded constants.
- Frontend: three server-only vars via zod (`API_BASE_URL`,
  `SESSION_COOKIE_NAME`, `NODE_ENV`); local values in gitignored
  `frontend/.env.local`.

### 10.3 CI **[BUILT]**

One workflow: `.github/workflows/ci.yml`. D169/REQ-333 runs it on pull
requests and on pushes to `master` only; a branch push without a pull request
runs nothing, and the pull request's run on its exact head SHA is the D41
pre-merge evidence. Pull requests have no path filters. Master runs never cancel
one another; other refs retain cancellation. Every job has an explicit timeout
and uses the workspace-root local composite action to verify the candidate SHA.

- Job `backend_static` owns delivery/OpenAPI drift, Ruff, type and
  pre-production static verification. Ten `backend_tests` shards (D169) use
  **postgis/postgis:16-3.4 + redis:7-alpine services** plus real MinIO; planned
  scanner consumers also start ClamAV. Browser/Caddy provisioning remains
  file-selected. Whole files are balanced by the committed JUnit-duration
  snapshot, with collected test count × median per-test time for unseen files.
  Historical timings only guide scheduling: exact complete/disjoint inventory,
  zero-skip execution and artifact/hash verification remain mandatory. Job
  `backend` fails closed on either prerequisite and verifies all ten artifacts
  before combining LCOV. The LCOV artifact includes a hash-bound
  producer sidecar recording the exact SHA, Python implementation/major-minor
  and coverage.py version.
- **[BUILT — D75/REQ-150, `1b951cc9`; fresh integrated attribution verified]** Backend collection
  uses exactly `concurrency = ["thread", "greenlet"]` in `[tool.coverage.run]`
  for SQLAlchemy async greenlets within TestClient threads. The owner approved
  this sole exception to D36/A1/A4 instrumentation preservation on 10 October;
  all other options, dependencies, runtime pins, exclusions and gates remain.
  Static source verification does not prove corrected attribution or coverage
  gains. Fresh complete CI must remove foreign-file raw/exported events and
  recover mandatory normalized statements/arcs before ratios are trusted.
- Job `quality`: exact candidate-SHA verification, `npm ci`, lint, typecheck,
  coverage-enabled Vitest, generated-client **contract-drift gate**, and build.
- Static checks also run basedpyright against its committed basic-mode
  baseline and Ruff C901 with a ten-complexity ceiling and explicit legacy
  file exceptions. L2-0 refreshes the type baseline once from 325 to 389
  existing findings (78 newly exposed, 14 stale entries removed), and the
  complexity baseline once for three files added after Lane 1 branched.
  Python and frontend dependency audits
  and Dependabot security updates supplement those checks; they do not replace
  test, coverage or provider gates.
- D168/REQ-332 permits exactly the high-severity picomatch advisory GHSA-fc5q-39xc-vjpf until 2026-12-18T00:00:00Z, replacing the D59/REQ-107 braces exception that expired on 2026-11-05. Reason: no picomatch release fixes it, and exposure is confined to lint, test and build tooling. `scripts/check_frontend_audit.mjs` reads npm's JSON report and rejects malformed ones: unknown references, advisories without a name and URL, or advisories rated above the entry that lists them. It waives a high entry only if the only high-severity cause in its `via` closure is that advisory on picomatch's own entry, and every audit `via` link follows a real lockfile dependency edge. Every entry traversed must list real installed nodes of the named package. Every entry in the closure that reaches the advisory, cycles included, must itself be rated high, and its nodes must be reached only through the allowlisted lockfile edges observed on 18 Nov 2026. Lower-severity branches that don't reach it only need real nodes. The allowlisted edges are the dev eslint-config-next lint tree, the dev vite/vitest test tree (including the vitest/@vitest/coverage-v8 peer cycle), and the production `@sentry/nextjs` dependency only through `@rollup/plugin-commonjs`. In the locked `@sentry/nextjs` 10.78.0 (re-checked for REQ-334 after 10.75.2; tarball checked against the lockfile integrity hash; re-check when Sentry is upgraded), that plugin is loaded only by Sentry's webpack wrapping loader, which `withSentryConfig` registers at build time; the server, browser and edge runtime entry points do not import it. Lower-severity advisories may share a closure, since they never fail this gate. Critical ratings, other high advisories, other paths, malformed reports and audit errors fail. Only the frontend vulnerability-audit workflow step changes; dependency versions, lint rules and other CI gates remain.
- D169: `.github/dependabot.yml` sets `open-pull-requests-limit: 0` on its pip,
  npm and GitHub Actions entries, so Dependabot opens only security-fix pull
  requests (including major-version fixes) and no routine version updates;
  other upgrades are manual work. Docker base pins include original tags
  alongside unchanged digests and are updated manually.
  Ordinary `e2e` and `r59_real_stack` start independently of `quality`, accepting
  wasted runs on lint failure. Full pull-request CI still must pass before merge.
- D49 records a one-off owner-directed local L2-1a target of at least 70% changed lines and branches. Remaining criteria are reported explicitly. This does not change the CI checker, trusted baselines, D33 refresh prerequisites or ordinary D32 thresholds.
- **D79/REQ-160 is a one-off delivery exception for the agreement/bank change:**
  run 38383211511 on a84eff23 failed five stale test/schema cases. After affected
  local tests and independent reassessment PASS, merge without another full
  pre-merge CI wait. Full CI and source-bound coverage evaluation are deferred
  until after Waves 3/4; skipped coverage is not a PASS. The D33 receipt, checker,
  instrumentation and every floor remain unchanged. Report automatically
  triggered CI without waiting; a real app, migration or money defect stops
  the exception. The cancelled 41439890 run is not accepted as green evidence.
- Job `coverage` (R17/TST-007): consumes both LCOV artifacts, resolves an
  explicit ancestor base, rejects global or named-critical baseline regression,
  and enforces at least 90% line / 80% branch coverage on changed executable
  code with generated, test, fixture, migration, build and vendor exclusions.
  D33 permits an explicit reviewed inventory/policy baseline refresh against the
  caller's trusted ancestor. The checker verifies complete eligible source
  coverage, exact global/backend/frontend ratios, unchanged D32 eligibility and
  guarded instrumentation keys, and a versioned receipt binding the prior baseline, current
  source/policy hashes and inventory additions/removals. Empty/docstring-only
  Python modules contribute zero executable lines; missing executable coverage
  fails closed. Version 3 receipts bind the producing backend runtime; a
  measurement-runtime mismatch fails closed; Python patch releases remain in
  the same major/minor domain. One independently reviewed v1/v2-to-v3 reconciliation
  is permitted only for the unprovenanced baseline and immutable GitHub
  run/job/artifact evidence bound to unchanged eligible source. It cannot be
  reused after v3. CI validates receipts and never rewrites them.
  After stabilized coverage generation, run the checker with the refresh
  origin as explicit `--base`, both `--backend-lcov`/`--frontend-lcov` inputs,
  `--baseline coverage/baseline.json`, and `--refresh-baseline "review reason"`.
  Review the resulting diff; normal verification uses
  `--verify-baseline-provenance`; D136 permits a different event-selected
  comparison base while validating the recorded origin and current trusted floors.
  Changes to instrumentation or source eligibility
  require separate D32 authority, not merely a new receipt. Neither command
  commits or contacts a remote service. D75 grants that separate authority only
  for the exact thread/greenlet option above; every other instrumentation or
  eligibility change still requires it. The unchanged checker does not compare
  concurrency mechanically: explicit D75 authority, independent review and
  D136's parsed `[tool.coverage]` policy binding covers this amendment,
  not a general enforcement claim. Exact trusted refresh floors, D36 runtime
  binding and the closed legacy reconciliation remain; no floor waiver is
  granted if corrected attribution removes false-positive hits.
- Job `e2e`: boots the **real stack** (compose `api`+`db`+`redis` from
  `.env.example` with `ALLOW_DEMO_SEED=true`, relaxed login rate-limit
  thresholds, `F7_SEED_MAX_TRIPS_PER_DAY=1`, waits for `/api/v1/health`,
  `alembic upgrade head`, `python -m app.seeds.demo`), then Playwright against
  it in two projects (`chromium` desktop + `mobile-chrome` Pixel 7).
- Job `r59_real_stack`: runs the isolated mutating release journey against its
  own production-path API, worker, frontend, PostGIS and Redis topology and
  uploads only the sanitized R59 evidence receipt. It is local/synthetic release
  evidence, not a live-provider, deployment or pilot claim.

### 10.4 Deploy **[BUILT / deferred staging]**

- **[BUILT]** Digest-pinned, non-root production images exist for both tiers
  with exact Git-revision labels (root `Dockerfile`; `frontend/Dockerfile`
  standalone output). Python production dependencies are exact-version and
  hash locked (`requirements-production.in`/`.txt`); the frontend uses its
  committed npm lock with `npm ci`. No provider/account is wired up.
- **[BUILT]** `docker-compose.production.yml` is a standalone provider-neutral
  release topology, never an overlay: only Caddy publishes 80/443; application
  and data networks are internal; a separate egress network has no inbound
  port; runtime application containers are read-only, capability-dropped and
  health-gated; migration is one-shot; worker is mandatory.
  `production.env.example`, `Caddyfile`, `scripts/release_contract.py`,
  `scripts/release.sh`, `scripts/recover_release.sh`, and
  `scripts/release_smoke.sh` define the fail-closed operator boundary.
- **[BUILT — R14 deployed boundary]** Caddy emits a deny-by-default CSP,
  framing denial and capability-preserving Permissions Policy, discards
  client-supplied forwarding identity, and supplies its socket-derived
  `X-Client-IP` plus a generated request ID to upstreams. Production startup
  prewarms the password timing equalizer. The bundled PostGIS/Redis adapter is
  TLS-only and authenticated: external CA/certificate/key paths are checked
  before Compose, private keys must be mode 0600 or stricter, certificate
  chains/SANs/key pairs must match `db`/`redis`, PostgreSQL rejects non-TLS
  host connections under the controlled HBA, and Redis disables its plaintext
  port. Managed authenticated-TLS URLs are configuration-valid but stop with
  `MANAGED_DATA_RELEASE_ADAPTER_REQUIRED` because the current release/recovery
  scripts are explicitly the bundled adapter.
  Login client-IP trust is limited to two fixed peers on the private
  `10.255.254.0/24` application network: the frontend `10.255.254.10/32`
  (browser login relay) and the edge `10.255.254.20/32` (native driver route,
  D177, §23); release preflight rejects any disabled, broader or different
  trust authority. The sole
  script relaxation is Next's built inline bootstrap under `script-src`; a
  deployed negative browser oracle proves removing it blocks the current
  production client. The same built-image run covers policy headers on success,
  redirect, not-found and failure responses; framing, cross-origin Server Action
  rejection, PWA capability retention and hardened host-only session cookies.
  A cold built-image restart oracle keeps randomized known-wrong and unique-
  unknown login samples within the same bounded trimmed-mean and p95 timing
  ratios; removing startup prewarming fails that same deployed oracle. A
  server-only import mutation also proves the production build rejects secret
  configuration in a Client Component, and the built static assets contain none
  of the release secret names or synthetic credentials. Styles narrow inline
  permission to attributes only, and `unsafe-eval` remains denied.
- **[BUILT] (W4-03A preparation)** Encrypted revision/config/marker-bound
  PostGIS-plus-private-object backups and isolated agreement restore checks are
  the release recovery path (`scripts/backup_release.sh`,
  `scripts/verify_restore.sh`). The earlier database-only F7 tools remain local
  development recovery. Sentry runtime knobs remain inert when empty.
- **[PLANNED-F7 → deferred]** Staging deploy did **not** ship: staging is
  research only (`docs/staging-options.md`), gated on an explicit project-owner go-ahead (deploys are never autonomous).
- Target production topology: §25.

## 11. Testing strategy (current)

**[BUILT]**

| Suite | Where | Count (verified 2026-07-20) | Gate |
|-------|-------|--------------|------|
| Backend pytest | `tests/` (35 files) | 209 test functions <!-- verified: grep -ch "def test_" tests/*.py summed → 209 --> | CI `backend` job (postgis+redis services) + local |
| Frontend unit (vitest) | `src/**/*.test.ts(x)` | 32 cases in 7 files | CI `quality` job |
| Frontend e2e (Playwright) | `frontend/e2e/` (6 specs) | 48 project-expanded tests (2 projects; a few are project-scoped) <!-- verified: npx playwright test --list → 48 in 6 files --> | CI `e2e` job, real seeded stack |

- **Postgres-gated skips:** backend tests requiring PostGIS skip unless
  `DATABASE_URL` starts with `postgresql+asyncpg://` (`tests/conftest.py`); the
  rest run on SQLite via the geometry `TEXT` compilation shim (§7.1). Don't write
  PostGIS-dependent assertions in un-gated tests.
- Migration-slice tests pin the frozen migration chain (§7.2).
- e2e runs against demo-seeded data — keep the demo seed deterministic; e2e
  fixtures depend on it. (F7 froze this as `SEED_VERSION=slice_12_v1` legacy
  objects plus the `f7_rich_v1` namespace with lifecycle-classed, append-only
  trips; `F7_SEED_MAX_TRIPS_PER_DAY` density defaults to 2 locally, 1 in CI as
  a strict key subset.)
- The contract-drift gate (§9) is a test in spirit: contract moves fail CI.
- Target-state testing additions: §28.

## 12. Security architecture (current)

### As built **[BUILT]** (includes the F7 hardening layer)

- Bearer JWT (HS256, `{sub, exp, iat, auth_time, sv}`), 60-min sliding lifetime
  under a **12h absolute cap**, argon2 passwords, min length 12 — full detail
  in §6.3.
- **Strict verification and revocation:** every protected bearer request requires
  the exact, complete, ordered claim contract from §6.3. Password change bumps
  `session_version`, rejecting every outstanding token for that user on the
  next request; D26 logout does the same for all devices, and refresh/logout
  serialize on the locked user row. Incomplete legacy tokens no longer authenticate.
- **Forced password change:** admin-created users are 403-gated to the
  change-password flow (`/change-password`, `/driver/change-password`).
- **Login rate limiting:** Redis Lua reserve/refund — per-account 5/15 min
  (primary control), per-IP 150/5 min, global alert-only 250/5 min (D45),
  **fail-closed** if Redis
  is down. With header trust off, FastAPI buckets by its socket peer, so
  all BFF-relayed logins share one IP bucket — the runbook documents the
  resulting flood-lockout trade-off and the trusted-edge preconditions
  (`LOGIN_RATE_LIMIT_TRUST_CLIENT_IP_HEADER` + relay + CIDR allowlist) that
  must ALL hold before honoring `X-Client-IP`.
- Browser token handling: httpOnly/sameSite=lax/secure-in-prod cookie; JWT never
  readable by client JS; BFF keeps FastAPI off the public internet (§8.2). The
  only public API routes are health, webhooks and the native driver app's exact
  allowlist (§23, D177).
- Role enforcement server-side on every request via dependency guards; frontend
  role checks are UX only. Staff routes are further gated by department
  capability, and every in-transaction staff check rechecks the capability on
  the locked actor (§6.3, D181); refusals are 403 `FORBIDDEN_DEPARTMENT`.
  Raw NIN, identity and car document files, full bank numbers and recorded
  routes stay with the departments holding the reveal or review capability.
- Audit events record the actor's departments at the time
  (`audit_events.actor_departments`, null for non-staff and system actors);
  the full activity log is Super Admin only and filters by department.
- Suspended/disabled users blocked at login and per-request.
- Startup guards: non-local envs must override the default JWT secret; wildcard
  CORS refused outside local/test.
- Audit trail on mutating flows + auth events + admin audit API/UI (§6.4.9).
- **Canonical UUID phone classification (D61, REQ-111; replaces D60):** `app/core/observability.py` protects complete canonical 8-4-4-4-12 hexadecimal UUID whole tokens from phone classification in the shared redactor. Phone matching runs on surrounding spans, so adjacent phones cannot consume a UUID or escape redaction. Word/hyphen extensions and broken/partial UUIDs receive no protection. Structured sensitive-key and serialized credential/phone-field redaction, email and IP redaction remain active; a UUID does not bypass those checks. ORM audit writes, audit reads and logging share this rule. Complete payout-correction actor identities and vehicle-review references retain their original assertions; approval still requires exact current evidence, and invalid, unread and wrong-entity evidence fails closed.
- **Error tracking:** Sentry hooks on FastAPI (`app/core/observability.py`) and
  Next.js (server `instrumentation.ts`, browser `instrumentation-client.ts`) —
  inert without a DSN, `send_default_pii=False`/`sendDefaultPii:false`, tracing
  off. Browser DSN is build-time (`NEXT_PUBLIC_SENTRY_DSN`); servers are
  runtime.

Security architecture beyond F7 (webhooks, uploads, production PWA, later native apps, privacy,
password reset): the relevant Part III sections.

---

# PART III — TARGET ARCHITECTURE

Everything in this part is **[TARGET]** unless tagged otherwise. Shapes are
decided; parameters marked [OPEN] await client answers (§33). Nothing here is
built ad hoc — each numbered area becomes one or more planned build phases (§31),
each of which goes through the plan → adversarial review → reconcile SOP
(independent fresh-context review, findings reconciled by the orchestrator
before implementation).

## 13. Target system overview

```
   Advertiser browser        Admin browser          Driver phone
        │                        │                 ┌───────────────────────┐
        │                        │                 │ Cardvert PWA          │
        │                        │                 │ screen-on pilot       │
        │                        │                 │ standalone install    │
        └───────────┬────────────┘                 └───────────┬───────────┘
                    │ HTTPS (cookie session)                   │ cookie
        ┌───────────▼─────────────────────────────────────────▼──────┐
        │            Next.js BFF (unchanged pattern)                  │
        └───────────┬─────────────────────────────────────────────────┘
                    │ bearer, internal
   ┌────────────────▼────────────────────────────────────────────────────────┐
   │                         FastAPI modular monolith                         │
   │  /api/v1/{admin,advertiser,driver,auth,me,health}   (existing)          │
   │  /api/v1/webhooks/*  ← signature-auth, payment/messaging callbacks §15.4│
   │  services/  ← same business logic serves API, worker, CLI (P4)          │
   │  adapters/  ← payments · disbursement · messaging · storage  (P5)       │
   └───────┬──────────────────────┬──────────────────────────────┬───────────┘
           │                      │ enqueue / cron               │ port calls
   ┌───────▼────────┐   ┌─────────▼─────────┐   ┌────────────────▼────────────────┐
   │ PostgreSQL 16  │   │ Worker (arq) §14  │   │ External services               │
   │ + PostGIS      │◄──┤ TRIP PIPELINE     │   │ • Paystack/Flutterwave [OPEN Q3]│
   │ source of      │   │ (analytics→fraud→ │   │ • WhatsApp/SMS/email providers  │
   │ truth (P2)     │   │  impress.→payout) │   │ • S3-compatible object storage  │
   │ + new domains: │   │ payout release    │   │   (creatives, KYC docs, photos) │
   │ billing, files,│   │ retention purge   │   │ • Map data (Geofabrik, D180)    │
   │ notifications, │   │ notification send │   │ • Sentry (both tiers)           │
   │ audience       │   │ budget/activity   │   └─────────────────────────────────┘
   └────────────────┘   │ sweeps, webhooks  │
                        └─────────┬─────────┘
                          ┌───────▼────────┐
                          │ Redis 7        │  rate limits (F7) + queue transport
                          │ disposable (P2)│  cache only — never a source of truth
                          └────────────────┘
```

What changes vs today: **one new runtime component** (the worker), **one new
endpoint namespace** (`/webhooks`), **four new domain areas in Postgres**
(billing, files, notifications, audience), and **adapters** for external
vendors. Everything else — BFF, contract discipline, services layer, role-prefix
API, PostGIS analytics chain — is preserved as built.

## 14. Background processing substrate

### 14.1 Decision

Add **one worker process** running **[arq](https://arq-docs.helpmanual.io/)**
(async Redis job queue with built-in cron) as a new compose service/container,
executing jobs defined in `app/jobs/*` that call the existing service layer.

### 14.2 Why (and why not the alternatives)

The target product cannot remain request/response-only. First and most
load-bearing: **post-trip computation**. Today analytics → fraud → impressions →
payout are synchronous **admin-triggered POSTs, per trip** (§6.5) — workable for
demos, impossible at pilot scale (hundreds of trips/day would each need three
manual admin actions before any downstream sweep can see them). The worker's
first job is the **trip-processing pipeline**: on trip **seal** (RM3 — end alone
never triggers money), enqueue
compute-analytics → detect-fraud → estimate-impressions → calculate-payout for
that trip, backstopped by a DB-derived sweep for sealed-but-uncomputed trips
(rule 2 below). The existing admin endpoints remain as recompute/override
tools. Every other automated consumer (release sweeps, holds, strikes, budget,
activity) reads facts this pipeline produces — without it they are blind.

Also time-driven or must-not-block-a-request: payout release schedules
(Q22), NDPR retention deletion (Q31), minimum-activity sweeps (Q20), budget
alerts, notification dispatch (Q34), webhook processing (§15.4), and
virus scanning (§19).

| Option | Verdict |
|--------|---------|
| **arq** | **Chosen.** Async-native (matches SQLAlchemy-async codebase — jobs reuse services without sync bridges), Redis-backed (already provisioned), has cron, tiny API surface, no new infra. |
| Celery + Redis | Mature but sync-first (async services would need wrappers), heavy config surface, larger operational footprint than the pilot needs. |
| APScheduler in-process | No isolation — scheduler dies with the web process, doubles on 2 replicas, ties job load to API latency. Rejected. |
| Postgres-only cron (pg_cron / external cron hitting endpoints) | Keeps logic out of the service layer or turns endpoints into job runners; poor retry/observability story. Rejected. |

### 14.3 Rules (binding on every job)

1. **Jobs are idempotent and re-runnable** (P9). A job killed mid-run and retried
   must not double-move money or double-send messages — use DB state transitions
   (`WHERE status = 'pending'` guards) and unique keys.
2. **Scheduled sweeps derive work from Postgres, not Redis** (P2). Cron fires
   "find all ledger entries due for release and release them" — if Redis loses
   the queue, the next sweep catches up. Enqueued one-off jobs are allowed only
   as latency optimizations on top of a sweep that would eventually do the work.
3. **Jobs contain no business logic.** `app/jobs/*` files are thin: fetch due
   work, call `app/services/*`, record the outcome. Same logic must be callable
   from a request or CLI.
4. **Every job run is observable**: structured log line with job name, duration,
   items processed, and errors to Sentry. Long-term job history lives in logs,
   not a DB table (avoid unbounded `job_runs` growth at this scale).
5. **Time comes from the DB clock or an injected `now`** — jobs must be testable
   with frozen time.

**[BUILT — D142/D143 / REQ-259/264; integration awaiting full CI/merge]**
`seal_ended_trips_job` also invokes `_auto_end_inactive_trips`, ending each
eligible active trip in its own transaction after a fixed two hours without a
received batch. The server builds and attests a v2 manifest from batches it
already signed, allowing sequence gaps left by a lost phone. It keeps the
received miles, uses the last server receipt time as `ended_at` (trip start
when no batch exists), and records `trip.auto_ended` atomically. Sealing uses
`seal_reason=auto_ended`, added by `0120_req264_auto_end_seal_reason`, before
enqueueing the ordinary money chain. Only received evidence earns pay; existing
gap/hold rules still apply. Uploads after auto-end return `409 TRIP_ALREADY_ENDED`.
This amends D25 only for this server-attested path; client End still requires
exact signed evidence. Worker `FraudScopeBusy` handling retries one trip or
skips it in the bounded sweep, without treating contention as a processing fault.

### 14.4 What this does NOT change

No WebSockets/SSE (P8). Frontend "liveness" (notification badge, fraud queue
counts) is polling — TanStack Query with modest intervals (§27.2). The no-realtime
constraint (§3) stands in the target state; revisit only post-pilot with a
measured need.

### Relation to current code

Purely additive: new `worker` compose service, `app/jobs/` package, arq
dependency. The substrate and its first consumer, the trip-processing pipeline
(§14.2), are now **[BUILT]** with each §14.3 rule implemented explicitly:
named unique constraints, savepoint convergence, source fingerprints, and
ledger repair make reruns idempotent (rule 1); Postgres alone defines due work,
while Redis stores only a disposable traversal cursor and the trip-end enqueue
remains a latency optimization (rule 2); wrappers delegate business work to
services (rule 3); structured per-run logs, stackful failures, and explicit
Sentry capture cover rule 4; and one DB-clock timestamp is injected through the
three processing stages for rule 5. Its
payout stage dispatches per the governing rule row's model — `payout_v2`
(D2 hourly pay, §16.1 [BUILT] S1) or frozen `payout_v1` history. §24's data
lifecycle is **[BUILT]** (S4): three daily crons — partition premake,
coverage alarm, retention purge — with logic in
`app/services/data_lifecycle.py` per rule 3. Remaining consumers — §15
(webhooks), §16.2/16.3 (release/disbursement), §20 (notifications) — remain
[TARGET]. Redis remains disposable.

## 15. Money in — billing, payments, invoicing

Q1–Q3, Q14, Q24 and Q28 are client-confirmed by D18/D20. The domain is buildable:
Cardvert prepares a custom quotation for every campaign; a package catalogue is
not launch scope. Standard
customers pay in full before production while specifically approved corporate
customers may use recorded credit terms; bank transfer and online checkout are
both supported; invoices are generated in-platform; customer prices are
VAT-inclusive with the included net and VAT itemised. The registered-company TIN/address/invoice
wording and the selected online-payment provider remain external live-use
inputs, not product questions.

### 15.1 Domain boundary

New service module `app/services/billing.py` + models in
`app/models/billing.py`. Nothing outside this module computes what an advertiser
owes. Campaign "cost summary" reporting (built, presentation-side) stays
presentation-side and reads billing facts once they exist — the current reports
must not grow invoicing logic.

### 15.2 Data model (shape)

| Table | Purpose |
|-------|---------|
| `commercial_terms` | Immutable accepted custom-quotation snapshot: quote reference, versioned line items, production scope, payment class (`standard_prepaid` \| `approved_corporate_credit`), due dates/credit approval, accepted-by and accepted-at. External quotes/deals are entered after acceptance rather than silently inferred; a launch package catalogue is not assumed |
| `invoices` | What an org owes for a campaign/period: line items (JSONB), currency, explicit net, VAT rate/amount and gross totals, status `draft → issued → partially_paid → paid → void`, issued/paid timestamps, human-readable invoice number, and the accepted commercial-terms revision. Customer surfaces default to the VAT-inclusive gross while itemising the included net and VAT; totals become immutable when issued |
| `invoice_number_sequences` | Mutable allocation control only, scoped by the full rendered issuer prefix plus calendar year. Migration `0042` seeds each scope above the maximum immutable issued suffix; profiles sharing a rendered prefix share one sequence and issued invoices are never rewritten |
| `invoice_corrections` | Append-only credit/debit notes. Migration `0041` adds a caller-supplied immutable reference unique per invoice and a canonical request fingerprint: same key and payload returns the existing row, while the same key with changed money/type/reason conflicts before any obligation delta |
| `payments` | Money received against an invoice — **N payments per invoice**: amount, method (`manual_transfer` \| `gateway`), provider + provider reference, status, `recorded_by_user_id` for manual entries. Standard production authority requires confirmed allocations covering the full required amount; an approved corporate-credit snapshot may instead authorise production under its recorded terms |
| `payment_checkout_intents` | Durable one-off checkout authority introduced by migration `0096`: one exact issued-invoice balance, currency, advertiser, accepted-terms id, customer billing email and Cardvert reference are committed before Paystack initialization. Pending, initialized, unknown, failed and confirmed states distinguish safe retry from an uncertain provider outcome. Initialization commits `unknown` before external I/O, so provider acceptance followed by local failure cannot mint a second reference. An unresolved checkout and a confirmed checkout awaiting worker application block replacement; after terminal application, a later reversal or debit that creates a real balance may open a new reference |
| `payment_events` | Raw webhook/event log from gateways: provider event id (**unique** — replay protection), payload, processing status |

The accepted-terms snapshot fixes the standard 24-hour production wait. A
separate append-only production-authority event chain records either
`standard_window_elapsed` or `advertiser_expedited_waiver`, the advertiser's
request and waiver acceptance timestamps, the actor and accepted wording
version, and the actual `production_started_at`. The waiver evidence is
immutable and auditable; authorisation and production start are distinct facts. D153 / REQ-288 uses the plain `advertiser-expedited-v2` consent and its exact-wording hash, preserving that trigger and all existing authority checks.

Rules: amounts are `Decimal` (strings on the wire, P6); invoices are immutable
once issued (corrections = credit-note-style new rows); every state change
audited (§6.4.9).

**[BUILT — D139 / REQ-255; integration awaiting full CI/merge]** Receipt
allocation requires an issued invoice; drafts return `409 INVOICE_NOT_ISSUED`.
Recording money cannot mark an unissued invoice Paid. Receipt evidence and
amount/currency/conservation checks remain authoritative.

**[BUILT — Batch F, D42] Invoice layout and issuer facts.** Advertisers
(`/advertiser/billing/{campaign_id}/invoices/{invoice_id}`, D128) and staff
(`/admin/billing/{id}/invoices/{invoice_id}`) open one invoice page rendered
from the existing commercial reads: issuer block (legal name, address, phone,
email, RC number, TIN), invoice number as the serial number, issue date in
Nigeria time, bill-to company and contact, campaign name, duration and payment
arrangement, a line table (S/N, services rendered, quantity, unit price and
amount before VAT), subtotal, VAT at the invoice's rate and **Invoice total
(VAT inclusive)** as the headline, then corrections, the amount after
corrections, the amount paid and the payment status, bank details, and
signature lines for the client and Terrax Media's CEO. Prices are still
entered before VAT, and VAT is still computed once on the net total. Quotation
lines may carry a whole `quantity` and a `unit_amount` (the amount is derived
or must equal their product; lines without them keep their earlier canonical
shape), and `production_scope` may carry `campaign_start_date` /
`campaign_end_date` (ISO dates, both or neither, end not before start) that
the invoice shows as its duration. Migration `0095` adds nullable RC number,
phone, email, bank name, account name and account number to the append-only
issuer profiles; downgrade refuses once any is recorded. A **verified** profile
needs all of them plus the TIN, and is refused while
`INVOICE_ISSUER_EXTERNAL_INPUT_REFERENCE` (the accountant's sign-off, blank in
production) is unset; issuance also rechecks completeness, and the issued
snapshot carries the six new facts. **[BUILT — D141 / REQ-263; integration
awaiting full CI/merge]** Local, test and staging may instead select a synthetic
profile with `cardvert-synthetic-issuer`: realistic Terrax Media Company Ltd
facts and Moniepoint account `0000000000` (bank name per D165). Terrax's real
bank details for the verified profile are Moniepoint 8246017023, Terrax Media
Company Ltd (**[DECIDED — D165 / REQ-327]**). Rehearsal and production never accept that
exception and still require D42/Q28 verified facts. Synthetic and verified
profiles share one number series per prefix; no `TEST-` prefix or Test invoice
label is rendered. The gate evaluator treats a set issuer reference as the Q28
claim only in production. Missing facts show "Not yet recorded"; synthetic
facts never become verified payment instructions. The advertiser page never
shows the issuer's external reference, IDs or hashes (D38c). Staging setup is
documented in `docs/deployment-templates.md`; no deployment is implied.

Campaign commercial authority uses one advisory lock through both authorization
and the caller's production/activation/trip-start mutation. Receipt reversal and
refund settlement take the receipt row first, then every affected campaign lock
in stable order, before choosing their database timestamp. This makes a start
either commit before the reversal cutoff or reject after reversal; it cannot be
authorized from cash that was already reversed in the recorded chronology.
Refund conservation is enforced both per receipt allocation/accepted-terms pair
and across the receipt total. Campaign currency may change before acceptance,
but acceptance and any real currency update serialize on the same campaign lock;
accepted terms and campaign currency must thereafter match exactly.

### 15.3 Provider adapter (P5)

**[BUILT — D85 / REQ-173]:** Unknown checkout recovery verifies the
saved reference and audits the outcome. Not-found permits only redispatch of
that identical reference; ambiguous/duplicate/malformed recovery keeps UNKNOWN
and never allows replacement. Initialization and explicit verification share a
PostgreSQL session lock held by a connection-bound recovery session across
commits and I/O. Caller read transactions end before waiting, and owners use the
same connection for domain writes to avoid pool starvation. Unlock or connection
invalidation releases ownership on failure. Canonical reference/tenant/terms/
amount/currency verification remains binding; webhook confirmation wins over a
later URL save. Provider evidence and live-use gates remain unchanged.

`app/adapters/payments/` defines one interface (`create_checkout`,
`verify_transaction`, `parse_webhook(payload, signature) → event`) with
implementations per provider (Q3 adopts gateway + manual; Paystack vs
Flutterwave remains a provider/account parameter) plus a `manual` no-op used
at pilot. Services import the interface, never a vendor SDK. Provider selection
via Settings.

**Pilot contract (Q2/Q3):** manual bank transfer and online checkout use the
same canonical receipt/allocation contract. Funding derives only from confirmed
allocations. Standard customers must be fully funded before production starts,
and production must also have authority under §15.6's standard-wait or
expedited-waiver rule;
the approved-corporate exception requires an immutable credit approval, limit,
due date and accepted terms and remains bounded by RM12. Live checkout waits for
the client-selected provider account, credentials and budget.

**[BUILT — Batch D plus W2-01C sandbox wiring, disabled without keys]**
`app/adapters/payments/paystack.py` implements the port for Paystack from its
public API documentation: bearer
secret-key auth, `x-paystack-signature` HMAC-SHA512 verification, transaction
initialize/verify and refund create/list. Timeouts, transport errors, 5xx, 429 and
non-final statuses raise `PaystackOutcomeUnknownError` and are never read as paid
or failed; events whose `domain` differs from the key's test/live mode are refused.
`PAYSTACK_SECRET_KEY` is the provider credential: blank keeps the disabled
adapter, `sk_live_` is refused outside production and `sk_test_` in production.
The returned authorization URL must be HTTPS on `checkout.paystack.com`, with
no credentials or non-standard port, before it can be stored and used by the
browser.
Migration `0096` and the advertiser Billing action persist the exact invoice
balance before calling `create_checkout`, commit an uncertain state before the
provider call, reuse an initialized same-balance attempt, and require explicit
verification of an uncertain saved reference instead of submitting again. They
verify the Cardvert reference, amount, currency, key
domain, advertiser and accepted-terms metadata before funding can change. The company
billing email is preferred over the login email for the provider customer
identity. The browser return invokes server verification but is not itself
payment proof; outside local/test it must use the exact `PUBLIC_ORIGIN`, and the
release contract fixes its path to `/advertiser/billing/paystack/return`. If a
manual receipt or correction changes the remaining balance before Paystack cash
arrives, the full verified gateway receipt remains in canonical payment history,
only the remaining obligation is allocated, and the unallocated excess is
audited for Finance. On 2026-09-29, the local advertiser Billing screen
initialized real test-key checkouts for ₦100 and ₦101. The ₦100 checkout
remained unpaid; the ₦101 checkout completed in Paystack Test Mode, was
verified against the same Cardvert reference, and was processed and allocated
exactly once. Refunds are not executed automatically. Public webhook
delivery/replay, transfer evidence and production approval remain
`PKG-03 / W2-01C` gates.

### 15.4 Webhooks — new endpoint namespace

**[BUILT — D84 / REQ-171]:** Caddy caps public webhook bodies at
1,048,576 bytes. Both app payment callback routes check declared length and
count streamed bytes before appending, authentication or persistence; absent
or false length cannot bypass the cap. Adapters authenticate the original bytes.
Public delivery/deployment evidence remains the existing external gate.

`/api/v1/webhooks/{provider}` (POST): the only **machine-caller** endpoints
(the JWT-less surface otherwise remains `/auth/*` and the health checks).
Rules, binding for any future webhook (payments, messaging delivery receipts):

1. Authenticate by **provider signature verification** in the adapter; reject
   unsigned/invalid immediately (401, no envelope leakage of internals).
2. Handler does exactly: verify → insert an event row in the **owning domain's
   event table** (payments → `payment_events`; messaging delivery receipts →
   delivery-status updates on `notifications` keyed by provider message id) —
   idempotent on the provider's event id; duplicate → 200 no-op → enqueue
   processing job → 200. **No business logic in the webhook request path** —
   processing happens in the worker (§14) so provider retries and our
   processing are decoupled.
3. Webhook endpoints are excluded from the role-prefix invariant (§6.2) but
   inherit every other convention (error envelope, request IDs).
4. These endpoints must be reachable from the public internet in production —
   the deploy topology (§25) exposes exactly `/api/v1/webhooks/*` through the
   edge, nothing else of FastAPI. <!-- BFF invariant is about browsers; machine callbacks are a distinct, signature-authed channel -->

**[BUILT — Batch D plus W2-01C sandbox wiring]**
`POST /api/v1/webhooks/paystack` follows these rules: without a key it answers
503. After signature verification, a Cardvert `charge.success` becomes the same
durable `payment_gateway_events` row as `/webhooks/payments` and is enqueued.
Migration `0097` adds a separate durable `payout_provider_events` queue and
processing-attempt history for `transfer.success`, `transfer.failed` and
`transfer.reversed`. The request path only authenticates, de-duplicates,
persists and enqueues. The worker binds payout evidence to the frozen line's
deterministic reference, exact amount and currency before changing finality;
the Paystack event identity is the event kind plus immutable transfer code
(`transfer.success|failed|reversed:TRF_*`), unique per provider, while the
canonical fingerprint binds that identity to Cardvert reference, outcome,
minor-unit amount and currency. A committed event remains sweepable when the
request-path enqueue fails. Transfer submission uncertainty uses the existing
durable claim/query-only recovery: a timeout after provider acceptance can only
look up the same idempotency reference and never resubmit it.
unknown references and mismatches fail visibly, permanent binding failures stop
immediately, and ordering-sensitive unknown references stop after three
attempts. An older success cannot override a recorded failure or reversal. The
generic synchronous admin provider webhook is retired, leaving one signed
queued Paystack callback. Other signed event types are
acknowledged with `accepted=false`. Localhost cannot receive a Paystack webhook,
so public-edge delivery, replay and recovery proof remains a staging gate.

**[BUILT — REQ-213 / D113] Receipt confirmation:** one immutable receipt
progresses `recorded → confirmed → reversed`. Staff confirmation compares the
expected amount/currency, requires an active admin and writes its audit; a
mismatch stays recorded. Allocation counts confirmed cash only. Gateway
confirmation requires a persisted verified provider event, uniquely linked in
the lifecycle record. There is no separate reconciliation table or phase.

### 15.5 Budget enforcement

**[TARGET — D92 / REQ-190, local verification pending]** The owner's fixed
80/95/100 policy applies by default, with no deployment ratios or staff policy
panel. The controller delegates removal of its obsolete external prerequisite.
**"Spend" is a billing computation** (§15.1's
boundary applies: driver payout facts are *cost* in driver naira, not the
advertiser's price — under D2 + Q1 they diverge). Before production starts,
spend is the sum of confirmed, unreversed receipt allocations for accepted
campaign terms. After actual production start it is the effective advertiser
obligation. Payout and earnings rows never enter this computation.

**[VERIFIED EXISTING BILLING — W1B, REQ-037]** All accepted quote lines, including
printing, installation, permits, design and other fixed costs, count once in
this existing billing basis; VAT and quantities are already included in the
accepted gross obligation. Never add those fixed amounts again or reprice an
acceptance.

**[TARGET — D103/D104 / REQ-193, v1.144, local verification pending]**
Accepting a quotation (accepted once) sets the campaign budget to
max(current budget, accepted gross); it never shrinks a budget. Evaluation
requires a positive total budget and compares spend only with it: a stored daily
budget is not enforced and the sweep skips campaigns without a positive total.
While spend is at or below the campaign's accepted gross the state is
`within_budget`; beyond it, 80 % and 95 % alert on `>=` and the pause fires on
spend strictly above 100 %. Resume is allowed at spend `<=` the resume limit.
Funding is capped at the accepted obligation and campaign changes move
driver-liability headroom, not the invoice, so before production nothing can
exceed the agreed total; only debit notes after production can. A
progress-based measure is REQ-196 (needs a client rule plus expansion
re-quoting or a delivery meter). D159/REQ-310 replaces the advertiser display
with a presentation-only campaign-day countdown; campaign reads expose the
campaign's own budget and dates. Billing spend and alerts remain authoritative.

**[BUILT — REQ-213 / D104]:** `services/billing/budget.py` calculates this
rule directly from current locked billing facts. There is no budget-policy
adapter or stored evaluation run. Commercial reads return one `budget_check`
(or null when no positive budget), including booked amount, state, funding
fingerprint and current resume eligibility. Persisted pause/resume transitions
retain causal pause identity, budget and funding fingerprint. Each warning
level is emitted once per budget/resume epoch. Allocation/reversal, worker
checks and pause/resume share campaign/commercial lock order. Resume requires
an active admin, a reason, changed funding/budget facts and a fresh check at
or below budget; it consumes the current causal pause once. No auto-resume or
new budget-tracking rule is introduced. Sweep failures are isolated by savepoint.

### 15.6 Cancellation and refund eligibility (Q24)

**[TARGET — REQ-180 / owner-approved audit D7]:** Advertisers ask Terrax to
cancel through the existing support channel, using `campaign_cancellation` with
their own campaign reference and the reason as its first message. Submission
does not cancel work or set a financial cutoff. The advertiser self-service
cancellation route is removed; the internal financial engine below is preserved.
The new active-admin `POST /admin/campaigns/{campaign_id}/cancel` reuses that same
cutoff/settlement engine with a required reason, staff actor audit and request UUID.
An optional same-campaign/organization cancellation complaint receives an atomic
plain confirmation reply. Fresh locked actor/session authority, immutable replay
identity and existing refund rules remain; individual staff assignment cancellation
is unchanged. Worker B owns D7 decision records/screens.

The refund-eligibility clock starts at the **first confirmed cash allocation
that authorises production**. Standard production waits until the exact
24-hour boundary has elapsed. Before that boundary, production may start only
when the advertiser explicitly requests expedited production and accepts an
immutable, versioned and audited refund waiver. Refund eligibility then ends
when expedited production **actually begins**, not merely when the waiver is
accepted. Without a waiver, a cancellation before production authority may
create an append-only settlement/refund; after the standard boundary or actual
waived production start, no customer refund is due. Corporate-credit work with
no cash allocation has no refund event: its termination is settled under the
accepted credit terms. One idempotent command sets the immutable financial
cutoff and every ingestion, classification, recompute, release and settlement
path honours it (RM13). Provider fees, statutory treatment and any exceptional
admin correction remain explicit settlement lines, never edits to an issued
invoice or receipt.

**[BUILT — W2-03F]** Migration `0059` records one immutable advertiser-owned
cancellation cutoff and append-only settlement snapshot per campaign. The
shared campaign authority serializes cancellation with activation, new work,
tracking, analytics and payout recompute. Nonterminal assignments stop,
reserved liability becomes terminally released. Previously retained post-cutoff
tracking stays available as non-economic evidence; new capture at/after assignment
cancellation lacks authority (C26). Mixed v2 batches retain signed rejection
dispositions and their valid pre-cancellation peers. Payout-v2/v3 and day
correction still clip retained historical inputs to the exact cutoff. The existing W2-01D registry retains unique external refund references;
this command records eligibility/disposition and never claims a provider
transfer that has not been observed.

**[BUILT — REQ-325 / D164] Payments that never arrived:**

- **Reversal kind.** `POST /admin/receipts/{id}/reverse` requires `kind`
  (`refund` | `not_received`). `not_received` also writes an append-only
  `receipt_non_receipts` row in the same transaction (migration `0122`).
- **Later not-received.** `POST /admin/receipts/{id}/not-received` adds that
  row to a receipt already reversed with kind `refund`, for a chargeback after
  the refund was paid.
- **Freeze snapshot.** The revision-1 cancellation snapshot lists the
  `counted_allocations` summed into `refundable_amount`.
- **Refund position.** One shared helper in `billing/queries` gives
  `refund_still_due` = max(0, refundable − counted not-received allocations −
  refunds against received receipts) and `owed_back` (refunds against
  not-received receipts, per cancellation). Both `record_refund_settlement`
  and the admin settlement position read it.
  - A refund against a not-received receipt is refused with
    `REFUND_PAYMENT_NOT_RECEIVED`.
  - A refund above the refund still due is refused with
    `REFUND_EXCEEDS_REFUND_STILL_DUE`.
  - A refund from a receipt the freeze didn't count is refused with
    `REFUND_RECEIPT_NOT_COUNTED`.
  - Refunds from one receipt above its counted amount are refused with
    `REFUND_EXCEEDS_COUNTED_PAYMENT`.
  - An older snapshot without the counted list shows no refund position and
    refuses refunds with `CANCELLATION_SNAPSHOT_INCOMPLETE`.
- **Cancelled campaigns.** After a `cash_refund_due` or `no_settlement`
  cancellation:
  - checkout and manual allocation are refused with
    `CAMPAIGN_CANCELLED_NO_PAYMENT`;
  - a late gateway payment is recorded as `confirmed_unallocated`, with audit
    `billing.gateway_payment_after_cancellation.recorded`;
  - the admin commercial read lists it under `unapplied_receipts`. Staff
    return it outside Cardvert and reverse it as `refund`. It can't be refunded
    inside Cardvert, because a refund settlement needs allocation and window
    authority, as with the N1 overpayment.
  - The commercial read's `accepts_payments` drives the advertiser "To pay"
    list.
- **Locks.** Not-received paths take the receipt row lock, then each
  allocated campaign's advisory lock in sorted order, then that campaign's
  row, terms and cancellation locks.

**[BUILT — W2-03G]** Migration `0060` records assignment/trip-bound recurring
display challenges, concurrent-session evidence and reasoned physical spot
checks. High-earner thresholds, lookback and response windows have no
production defaults; the worker reports missing configuration while retaining
provider-neutral synthetic operation. Fresh display proof satisfies pending
work, exact-deadline misses and failed/overlapping checks feed the existing
MNY-08B `FraudFlag` state machine, and only its dismissal releases a hold.
Queue/result/audit records are evidence of review; phone GPS is never treated
as proof that a branded vehicle moved.

### Relation to current code

Additive domain. Preserve: campaigns, reports, cost summaries as built. The
campaign creation wizard gains one custom-quotation and accepted-terms step
and records externally agreed deals before activation — extend the wizard,
don't fork it.

## 16. Money out — versioned payout, release, disbursement

Q4/Q5 use daily-rate payout_v4 under D39/D43. D80/REQ-161 removes
payout_v1/v2/v3 and evidence protocol v1 under the development-stage policy:
there is no live data to preserve. "Never reprice accepted work" protects live
financial facts; current v4 acceptance snapshots and append-only correction
controls remain mandatory. PostgreSQL/PostGIS is the sole application database.

### 16.1 Daily-rate payout authority **[TARGET ? W3a implementation]**

The obsolete hourly and per-kilometre engines are removed with their current
callers and tests; the historical D-rows and architecture changelog remain the
record of the replaced design. Current work preserves exact signed v2 evidence,
write-once calculations, chronological Africa/Lagos-day allocation, frozen terms,
financial cutoffs, projected audited corrections and trip-local net settlement (D112–D114).

#### Built formula: `payout_v4` (D43 / D111, REQ-212)

Staff enter the day rate, daily target miles, future effective date and required
reason on an audited, append-only revision. There is no publishing switch.
The offer freezes the revision and acceptance copies it to the binding; later
revisions cannot change accepted work. Historical fixed-rule fields remain on
these audit facts, constrained to proportional shortfall, zero minimum, zero
outside-area share and no deduction (migration `0111`).

Only miles inside the frozen target zones count. Each eligible ping interval's
haversine metres are prorated by eligible time, summed exactly per Africa/Lagos
calendar day and rounded down to whole metres. GPS gaps, low accuracy,
teleports, campaign windows, exclusion zones and long stops remain excluded.
The fixed classifier defaults are 200 m stationary radius, 5-minute window,
4-minute legacy fallback grace, 75 m maximum accuracy, 180 km/h teleport limit
and 120-second maximum ping gap. D43's revision overlay fixes the actual daily
stop policy to 300 seconds and **zero** grace: each continuous stay of up to
five minutes counts; a longer stay is excluded whole. Accepted classifier
snapshots stay authoritative; these values are no longer environment settings.

Day pay is `min(day rate, credited miles / expected miles × day rate)`, with
no minimum and one HALF_UP quantization to two decimal places. Each trip earns
`D(before + this) − D(before)` under the existing driver/campaign/Lagos-day
locks and predecessor checks, so daily increments sum exactly to the capped
amount. Calculations are write-once and fingerprint every frozen input.
Corrections remain append-only: correcting one day of a cross-midnight trip
keeps the latest corrected facts for its other days. Liability reservations
and window extensions reserve one day rate per covered day. Driver offers and
trip breakdowns describe this same formula. Parked GPS jitter under five
minutes remains governed by the existing detector, without a new threshold.

**[BUILT — D140 / REQ-256; integration awaiting full CI/merge]**
`DriverEarningsDayRead.overpaid` and the trip breakdown's `overpaid` expose cash
paid above corrected net pay as two-decimal strings. A paid day with an
outstanding deduction shows "₦X paid · ₦Y to be deducted" until recovered, then
the plain net. Headline totals stay net. Work-day allocations date deductions
to the Nigeria day corrected, rather than posting time, and the breakdown
retains counted miles. `DriverEarningsLedgerEntryRead` is separate from the
staff schema: work days, paid date and payment-state fields are included;
staff ledger metadata (actor, reason and request) is excluded. Driver reversal
labels are Deduction, never internal descriptions or staff notes. D146 /
REQ-262 now provides the final recovery settlement described in §16.2–16.3;
the remaining deduction decreases as offsets settle it, then the plain net shows.

### 16.2 Release scheduling (Q22)

**[BUILT — REQ-260/262 follow-up `71ebcd01`; full CI/merge pending]** An internal service-path
guard protects against changed day amounts with zero money delta by returning
`RECOMPUTE_REQUIRES_CORRECTION_ORDER` before writing any trip. The public recompute endpoint already always returns 409; this is not new staff behaviour. The correction
order persists that changed day position even without a differential. The
driver's displayed paid figure includes pay used towards debt: cash paid plus
offsets funded, in both grouped days and the trip breakdown. This display does
not label offset settlement as unpaid merely because no bank transfer exists;
held-pay authority remains unchanged. These are implementation clarifications
of the existing correction and D146/D147 settlement rules, not a new D-row.

Ledger entries post as `pending` (built). The D18 release policy makes an
earning with a current successful assessment and no authoritative active hold
available without a blanket seven-day delay; the payout cadence controls
disbursement batching, not earned-status approval. For automatic payouts the
cadence is fixed daily in Nigeria time (D43e/D111); manual batches are made when staff
choose. A dismissed flag
remains part of the assessment fingerprint, so dismissal first makes the old
assessment stale and release waits for reassessment. A suspected or flagged
earning with an active hold remains `pending` for admin approve/decline, with a
seven-day review SLA and escalation. Reaching the configured deadline never
auto-releases an unresolved earning.

**[BUILT — REQ-213 / D112–D114]:** the DB-derived release sweep keyset-pages
trip candidates and applies the current assessment/hold predicate under the
trip scope and a post-wait database clock. Stable ledger-row locks serialize
`pending → available` with review and detection. Open flags escalate once at
the review deadline; expiry and confirmation never release held pay.

Post-release flags still block new submissions. Confirmation records the
review and audit without creating a reversal, debt or recovery incident.
Staff record an explicit manual negative adjustment with a required reason,
or approve a projected correction. Reversals use positive amounts subtracted
by entry type; existing credits and verified cash history remain immutable.
The manual adjustment records its actual Nigeria work day, requiring a day
choice for a cross-midnight trip. **[BUILT — D146 / REQ-260/262; integration
awaiting full CI/merge]** A manual deduction only corrects that trip's pay,
never a fine. Recomputes preserve the manual deduction rather than rebuilding
the target without it. Owner 27 October: take overpayments from the next
payout; owner 29 October, rule A: trip worth is
`max(recomputed pay − manual deductions, 0)` and debt is
`max(S − W, 0)` under D147, with net settled
`S = cash paid + offsets funded − offsets received` and trip worth `W`.
Payable is `max(released worth − S, 0)`, less reserved and in-flight amounts (floored at zero). Deductions beyond the trip's worth do not create
extra debt; actual cash above that worth is recovered from the next eligible
payout(s), possibly over several runs. Paid cash history remains immutable.
This supersedes D113's earlier no-future-recovery direction.

### 16.3 Disbursement (Q27)

**[BUILT — REQ-266/267; local checks passed, full CI/merge pending]** Staff Money earnings
rows expose the original credit as `ledger_amount` separately from `amount`,
the current selectable payable authority. Reserved rows retain their earnings
value and show zero available to pay; selection and preview totals still use
the existing authority. Blocked-submission alert reads resolve missing driver,
amount/currency and payment-run context from the linked frozen payout line and
earnings record. Recorded alert context takes precedence; other alert kinds
retain their existing projection. These bounded admin-only reads do not mutate
alerts, settlements or reservations, or disclose bank details. Staff can open
the exact payment from its alert. No payment rule or provider action changes.

**[BUILT — D146 / REQ-260/262; integration awaiting full CI/merge]**
`payout_balances` computes trip worth, verified cash, remaining debt and final
offsets under the existing driver/currency money authority. Manual and
automatic payout selection allocate eligible future credits against actual
overpaid-cash debt before creating cash lines. A fully offset credit settles
without a payout batch; otherwise only the remaining cash enters the existing
batch/provider/reconciliation path. Migration `0121_payout_recovery_offsets`
follows `0120_req264_auto_end_seal_reason`, with one linear head. Its append-only
`payout_recovery_offsets` rows link the source trip and funding entry, positive
amount/currency, request identity and a staff actor or automatic run. These
are final noncash settlements, not mutable bank-transfer outcomes; voiding or
retrying a cash batch never recovers the same offset twice. **[BUILT — D147 /
money review F3]** Computed net settlement replaces the rare-over-recovery
alert, automatic exclusion and staff positive-adjustment remedy. If money was
taken back by mistake, it is simply owed to the driver and paid with the next
payout through normal checks. Settled `S = cash paid + offsets funded − offsets received`;
debt `max(S − W, 0)`; payable `max(released worth − S, 0)`, less reserved and in-flight amounts (floored at zero). Final offsets remain
immutable. Owner informed 30 October 2026, no objection. Built on integration
(`6d2fc593`), awaiting full CI and merge.
Driver presentation stays "₦X paid · ₦Y to be deducted" until recovered, then
net; totals remain net and deductions use the day corrected. Provider proof,
held-pay protection, Pause and first-new-bank human controls remain. Built on
`integrate/req252-264` (`98a86547`); full CI and merge pending.

**D67 / REQ-053 (5 Oct 2026; renumbered at merge from D59 on 6 Oct 2026):** Terrax bears Paystack's transfer fee; the
driver receives the exact full earnings amount frozen on the payout line.
Cardvert has no fee calculation, storage, display (including Finance), setting
or fee-setup submission gate. Provider statements/dashboard hold the fee
record. This reverses the 1 Oct deduction direction without changing accepted
terms, pay calculation or D43's proportional short-day rule. W1-P hardening
(REQ-036/040) below is integrated through `21239a6d`; full integrated branch/master CI [38369572447](https://github.com/oluwasolaonigbinde/mobility/actions/runs/38369572447) / [38376171034](https://github.com/oluwasolaonigbinde/mobility/actions/runs/38376171034) PASS. The one-time Wave 1 D41 exception in REQ-053 remains historical; live provider prerequisites stay separate.

- **[BUILT — MNY-10A/W2-02D] Sensitive payee/KYC data (D17):** one
  `app/adapters/crypto/` provider boundary (`encrypt`, `decrypt`, `rotate`) for
  verified bank-account values and later KYC/national identifiers. The pilot
  provider uses authenticated per-record envelope encryption with a required,
  env-supplied typed-Settings KEK and no default. Ciphertext records algorithm
  and key version and authenticates tenant, record and field identity as
  associated data. Migration `0055` and W2-02D reuse that exact mapping for NIN
  with stable tenant/record/field AAD. The application port now delegates KEK
  operations to an adapter-private custody backend: local/test keyrings remain
  available, while a selected production KMS/vault can replace custody without
  changing services or ciphertext. Audited append-only rewrap preserves the
  data ciphertext and converges on the active key version. Plaintext values are
  excluded from list APIs, logs, audit payloads, exports, errors and fallback
  storage. `EXT-KMS-CUSTODY` still gates production adoption; no production
  custodian or provider is implied by the local implementation.
- **[BUILT PROVIDER-NEUTRALLY — MNY-10B/MNY-10C]** Pilot (Q27/D18):
  **automated bank transfers through an approved provider**,
  behind `app/adapters/disbursement/`. RM10's finality contract is binding:
  `draft → reserved → submitted → reconciled/completed | failed | void`;
  reservation is atomic; each line freezes the payee/account/amount and
  instruction fingerprint, carries a unique idempotency key/provider transfer
  reference, and reconciles individually from a signed webhook or verified
  poll before any paid finality. Reasoned manual approval by an active Finance
  staff member (`payouts.approve`, D181) (or, for clean
  `payout_v4` earnings only, Cardvert's automatic approval below) is required before
  provider submission, retries reuse the same idempotency key, and a batch-level
  assertion never marks cash paid. `EXT-DISBURSEMENT-PROVIDER` (provider,
  account, sandbox, signing/webhook credentials and production approval) blocks
  financially effective submission, not provider-neutral development/tests.
  **[BUILT — Batch D plus W2-01C sandbox wiring]**
  `app/adapters/disbursement/paystack.py` implements the port for Paystack
  transfers: one line per submission, a
  deterministic 50-character reference derived from the line idempotency key,
  recipient creation whose returned account, bank, currency and active flag must
  match the frozen destination before any transfer, lookup by reference (404 →
  not found, anything uncertain → unknown), and webhook/poll evidence
  (`transfer.success` → succeeded; `transfer.failed`/`transfer.reversed` → failed)
  with identical event IDs and fingerprints. Plaintext destinations come only
  from an injected resolver bound to the line's frozen payee and bank-account
  versions. The admin route and worker now build that resolver from the
  configured database session factory, decrypt the exact frozen verified
  version only at submission time, and write a system audit without exposing
  bank data. With no Paystack key they still use the disabled adapter. Migrations
  `0097` and `0098` queue signed provider outcomes and preserve the exact event
  kind. A newer `transfer.reversed` event changes the affected line to failed
  and returns its earnings to available while retaining the earlier success
  evidence; an older late success cannot override a reversal. Test-key balance and reference probes, worker startup
  and provider-shaped integration checks pass; no transfer was submitted and
  live use still needs approved settlement, OTP/automation and production
  account authority.
- **Payee abstraction (Q23):** the questionnaire promises the client that fleet
  ownership (vehicle owner ≠ driver) can be added later **without rework**.
  Honouring that: batch line items and bank/BVN details attach to a **payee**
  reference that at pilot is always the driver profile — so a later
  `fleet_owner` payee type extends the enum instead of reworking the money-out
  path. Do not scatter `driver_profile_id` assumptions through disbursement
  code.
- **Submission catch-up fairness:** bounded sweeps order due intents by the
  later of committed intent progress and durable worker-failure audit time.
  Pre-claim authorization failures therefore rotate behind later due work
  without altering financial authority or inventing provider attempts. The
  worker records only an error code/class and emits an operational warning;
  inability to persist that failure remains a visible worker failure. Current
  claims, same-key recovery and every final authorization gate are unchanged.
- **Historical batch authority and lookups:** a new provider submission still
  requires the batch maker, approver and every requester to be active admins.
  A lookup-only claim (expired claim, `query_only` intent or recovery-incident
  lookup) does not, because a lost submission response leaves the line without
  a transfer reference that a webhook or poll could match. The lookup records
  which inactive actors were exempted in its authorization audit; a
  `not_found` result returns the intent to `pending`, where the next submission
  claim applies the full active-authority check again. The deferred
  `FORBIDDEN_ROLE` is raised after the batch and intent consistency checks, so a
  submission may instead be refused with `PAYOUT_BATCH_AUTHORITY_CHANGED` or
  `DISBURSEMENT_PROVIDER_CHANGED`; every such outcome refuses the claim.
  **Exception (Batch C, D40):** an automatic batch's maker and requester are the
  disabled system actor, which never passes the active-admin check; its SUBMIT
  claim instead requires the actor's integrity (email, name, admin role,
  disabled status, password-hash fingerprint) and an unpaused control. Lookups
  keep the exemption above. While automatic
  payouts are blocked, the due-intent query leaves out pending automatic
  intents, so they cannot take every sweep place from manual payments; their
  lookups stay due.
- **Recovery resolution lock order (REQ-157):** pre-read the durable intent's
  requester and take that user's `FOR KEY SHARE` lock before batch, line and
  intent locks. Revalidate the requester association on the locked intent
  before recording any observation. This matches claim's user-before-batch
  order and prevents the audit actor foreign key from creating a reverse lock
  cycle. This lock does not reauthorize a prior provider result: inactive staff
  and the disabled automatic actor retain lookup-only recovery, while new
  submissions retain every current-authority gate. Generation, token, lease,
  frozen instruction, idempotency and immutable audit rules are unchanged.
- **[BUILT — Batch C, D39(c)/D40] Automatic payout approval:**
  `services/automatic_payouts.py` and the `sweep_automatic_payouts` worker cron
  batch clean `payout_v4` trip earnings without a person. Migration `0093` adds
  `payout_batches.approval_mode` (`manual` | `automatic`) and
  `automatic_run_id`, `payout_automatic_runs` (one row per payout period,
  unique period key, exclusions by reason), the single-row pause switch
  `payout_automatic_controls` and `payout_automatic_alerts`, and seeds the
  disabled system actor. D111/REQ-212 fixes one run per Nigeria calendar day,
  without a monetary run limit or environment switches. A run needs an intact
  actor, an unpaused control and an adapter with submission capability; otherwise
  it creates nothing and raises at most one alert per day. Clean means: an available,
  uncorrected `trip_payout` whose `calculated` v4 calculation matches it
  exactly, no review flag of any status, no hold, no open dispute for the
  driver, a current successful assessment, a verified
  payee account version that already has a `succeeded` line (else
  `new_bank_destination`: the first payment to an account one admin added goes
  to a person), no earlier automatic, active or failed line, and — across every
  campaign — the driver's earnings, and the cash paid or being sent on manual or
  automatic lines, for each Nigeria day at or below that day's single bound day
  rate (different rates or same-day hourly pay go to a person). Flagged trips
  and trips with another non-voided entry or an open driver dispute are left out
  in the candidate query. Migration `0099` adds a transactional paired
  `(occurred_at,id)` scan cursor to the control row. Each run locks/scans at most
  200 entries in key order from that cursor, wrapping once; residual exclusions
  advance it without using an admission place. At most 200 entries are included.
  This provides progress through a finite backlog, without a bounded-wrap promise
  for an unlimited tail. The 200-entry processing bound is separate from money;
  there is no monetary run limit.
  Cash ceilings use the saved original per-day allocation when it matches the
  frozen line amount, including cross-midnight earnings. Inconsistent totals
  count the full line on each known day. Manual correction cash without its own
  allocation counts its full frozen amount on every saved day of its same-driver
  v4 trip, including zero-pay days; it does not permanently exclude that driver.
  Genuinely missing/malformed allocations leave the candidate for a person and
  raise an audited/notified Finance daily-limit alert with reason
  `cash_position_unavailable`, deduplicated per driver and payout period.
  Pay calculation and frozen line amounts are never changed. The cron runs every sweep
  interval; the unique period key allows one run per period. Each run
  writes one reserved automatic batch per driver, frozen with the same line
  builder as manual reservation, approved by the actor, and its pending
  intents; the existing sweep (with the blocked-intent exclusion above), final
  gate (plus a no-flag/no-dispute recheck), provider evidence, reconciliation
  and recovery then apply. Human
  approve/submit on an automatic batch is refused (`PAYOUT_BATCH_AUTOMATIC`);
  failed lines use the normal reasoned manual replacement. **[BUILT — D137 /
  REQ-252]** Lock order: payout control row → sorted campaign keys → sorted
  driver fraud keys → trip scopes → fingerprint keys → batch/line/intent,
  flag and ledger rows → driver money rows → payees. There is no global fraud
  gate. Automatic claims take the control row `FOR SHARE` before the campaign,
  driver and trip authority. Dispute creation/reply take the same driver key,
  serializing cross-trip and absent-dispute reads; existing open rows are also
  locked. A reply in flight defers that driver's payout to a later automatic
  run. A committed
  submission claim is the authorization boundary. Pause/resume lock the acting
  admin, then the control row. Each newly inserted alert atomically writes one
  sanitized `system.payout_automatic_alert.created` audit with only its kind;
  retries do not repeat creation audits. Aggregate run audits have only the actor
  as subject; line/batch/alert subjects retain affected drivers. Invalid system
  identity also directly alerts pending automatic intents omitted by the due
  query, filtering previously alerted lines before the bounded scan. Manual
  failure audits remain excluded before the automatic alert scan limit.
  Finance endpoints under `/api/v1/admin/payouts/automatic` (`status`, `pause`,
  `resume`, `release-unsent`, `alerts`, `alerts/{alert_id}/resolve`,
  `reconciliation`) back the admin **Automatic payouts** page. Each alert has
  an owning department (D181): payment kinds and the stuck/paused payout
  health checks are Finance's (`payouts.automatic`); tracking health checks
  are Operations' (`campaigns.operate`); every other kind is Super Admin's
  (`system.tools`). The list returns only the kinds the caller owns, resolving
  requires the owning capability, and the notice goes to the owning
  department. If a payment's preparer or approver no longer holds Finance
  before it is sent, the worker cancels the never-sent lines so the pay can be
  paid again (D183, amending D181(f)); nothing is cancelled once a provider
  call may have happened. Result polling rechecks `payouts.prepare` under
  lock, and webhook reconciliation keeps its system authority. The worker still uses the disabled adapter, so nothing is submitted
  until `W2-01C` wires a provider.
- **Refused and unconfirmed payments (D184, REQ-353) [BUILT]:** a submit the
  provider refuses is recorded as `provider_refused` with the provider's
  message and leaves the instruction `query_only`; when the next lookup
  answers not found, the instruction is cancelled, the line voided and a
  `SUBMISSION_BLOCKED` alert raised, keyed by automatic run (else batch) and
  message. Unknown
  outcomes keep the existing retry under the same reference. The hourly
  `sweep_stuck_payout_lines` job polls up to 100 lines that have been sending
  for an hour, through the same evidence path as the staff poll, with no
  actor and the reason "Checked automatically". A failed transfer's
  `gateway_response` is stored as `failure_reason` on the provider event and
  the reconciliation event, outside the evidence fingerprint, and returned on
  failed payout-line rows only to callers holding `payouts.prepare`. After a
  failure webhook with no reason commits, the worker makes one lookup and
  fills the empty reason; errors write nothing.
- **Paying by hand (D183, REQ-346 round 3) [BUILT]:** the staged staff
  commands (create, reserve, approve, submit, void, retry-failed) and the run
  reads are removed. `POST /admin/payout-batches/pay`
  (`payouts.prepare` at the route, `payouts.prepare` and `payouts.approve`
  rechecked inside) takes `{request_id, ledger_entry_ids, expected_total,
  currency}` and runs the same draft, reservation, approval and queueing
  stages in one transaction, so the RM10 state machine and per-line finality
  are unchanged. The net amount is worked out under the reservation locks and
  a difference from `expected_total` is refused (`PAYOUT_AMOUNT_CHANGED`) with
  nothing saved; an exact replay of `request_id` is answered before any other
  check; an unconnected provider refuses with nothing saved. The recorded
  reason is the fixed "Paid by Finance" (amends D112 for Pay and Retry only).
  `GET /admin/payout-batches/eligible` lists what Pay would accept now, one
  row per driver, split by `payout_operations` into To pay (the automatic run
  leaves it for a lasting reason) and Automatic; the `to_pay` work source is
  computed by that same function. Each pay entry with cash left after money
  owed back becomes its own payout line and bank transfer, so a row reports
  `payment_count` and the Pay and Retry answer reports `driver_count` (distinct
  drivers on the stored lines) beside `line_count`; staff see drivers and
  payments stated apart before and after confirming (REQ-356).
  `POST /admin/payout-batches/lines/{line_id}/retry`
  sends a provider-verified failed line again, once per failure, to the
  driver's current checked account, the same destination included (amends
  v1.92's different-destination rule); holds and the assessment are rechecked
  and the replacement is approved and queued in the same transaction. A late
  success of the original after a retry leaves both transfers standing; the
  existing duplicate-success alert reports it and D146 recovers it. One clause
  (`failed_payment_clause`) feeds the `failed_payments` source, the Overview
  figure, the Problems list and the alert scan. `GET /admin/payout-lines`
  (`staff.read`) returns payment rows without bank details or provider fields.
- Q26/Q27 require verified bank-account capture for the pilot. The concrete
  bank-verification provider may share the approved provider contract or use a
  separate adapter, but it may not bypass the encrypted payee snapshot or
  reconciliation rules.
- **Corrections (D112 / REQ-213):** `draft → executed | stale`. One active
  admin may prepare and approve/apply a projected order, with a required reason,
  complete old/new audit and the existing stale check. Positive deltas have
  their own release time; adjustments are new entries, never edits. Exact
  retries return the applied result. There are no submit/reject/execute phases.
- **Trip-local settlement (D113 / REQ-213):** verified provider success alone
  establishes cash paid. `payout_balances.py` nets non-voided negative entries
  against released trip credits, subtracts actual successful cash and active
  reservations/in-flight lines, and clamps each trip before driver aggregation.
  D146/D147 recover actual overpaid cash from later eligible payouts; deductions only correct the original trip, never impose fines. Partial net lines freeze
  the exact unpaid amount. Replacements cannot exceed that remaining authority.
  All real successes count even when they exceed the original credit; a
  bounded duplicate-cash alert records the exact total and successful line IDs.
- **Race authority:** correction, negative adjustment and provider paths lock
  sorted trip scopes, then all affected batches/lines/intents in one global
  order, then driver/currency rows and ledger rows. Cancel every provably
  uncalled descendant when an ancestor succeeds or pay authority changes;
  claimed/query-only/unknown effects remain for same-key verification. QUERY
  retains frozen binding checks without requiring current pay eligibility;
  each new SUBMIT rechecks current holds, authority and net amount.

**[BUILT — Cardvert product-completion P4] Operator payout views:**
`services/payout_operations.py` provides bounded available-credit discovery,
read-only exact selected-credit totals, named batch summaries, paginated line
detail/history, and campaign-scoped money positions. General discovery never
decrypts bank details; an explicit purpose-audited destination review returns
only a mask to the browser. Draft creation accepts an optional caller UUID and
converges on the existing maker/currency-bound primary key; reservation exact
replays return the same frozen lines and new reservations recheck current
assessment, hold, trip-net and payee authority under existing locks. Queued and
unknown provider effects remain distinct from submitted and verified-paid
lines. Terminal-failure replacement preflights every current trip assessment
before constructing any replacement and compares canonical bank code/account
number under payee/account locks through purpose-audited reads; re-encryption,
identical recapture or a changed display name does not authorize a replacement.
Campaign-scoped economic positions reuse the existing money-balance computation,
while active provider exposure and verified transfer totals are independently
aggregated over payout-line chains, including replacements of already-paid
credits and duplicate successes. These overlapping facts are not added into a
second ledger. D146/D147 allocate final recovery offsets from eligible future credits, using computed net settlement. Cancellation/settlement
records never assert physical removal, lifecycle completion or unverified cash.

## 17. Fraud review & trust workflow (D5)

**[BUILT — Cardvert Phase II operational discovery]:** shared
`services/operator_search.py` supplies literal, allowlisted named `q` matching
and filtered pagination for operator queues. Search remains scoped to safe
names, email and operational references; it does not search sensitive bank or
identity evidence or alter review authority.

Q21 and Q22 are confirmed by D18. Shape fixed by D5 and RM8:
**hold-and-review**. Automatic strike/suspension policy remains outside the
adopted MVP rule unless separately recorded.

Route-replay regrouping never removes an existing unresolved hold. A newer group
member, changed signature or newly insufficient evidence can change current
detection output, but the original flag and its evidence remain available for
governed review. Only the existing review decision can resolve that authority;
detector cleanup cannot silently release earnings.

**[BUILT — MNY-08A]:** every sealed trip now converges on one persisted current
assessment attempt (`pending | clean | flagged | error`). Formula, analytics and
canonical current-flag inputs are fingerprinted; the sweep also compares a
flag-count/update watermark so later detection or review-state changes make an
assessment due again. Only matching `clean`/`flagged` results are
successful-current; `pending`, `error`, stale inputs and evaluation failures
  remain fail-closed. MNY-08B supplies the authoritative hold below; MNY-03A
  still owns release.

**[BUILT — MNY-09A]:** canonical absolute-payload and time-shift-normalized
route hashes now produce explainable cross-trip/account replay evidence without
putting raw coordinates or timestamps in flags. Same-trip retries converge;
same-driver repeats alone do not flag. Each normalized group keeps one latest
cross-account review candidate, including mixed exact/time-shift matches and
member departures. Old/new group transitions use sorted transaction advisory
locks, while counts/latest selection, bounded evidence samples and cleanup stay
database-side. Detector/config/analytics drift makes the assessment due again,
  and evaluation failure remains fail-closed. This detector does not create an
  independent money rule.

**[BUILT — REQ-213 / D114]:** the serialized flag lifecycle is
`open → confirmed | dismissed`. Terminal decisions require coherent reviewer,
time and bounded note evidence; exact retries converge and conflicting outcomes
fail. The non-terminal unique index and shared `hold_active` predicate cover
`open` and `confirmed`; only dismissal removes the hold. A current successful
assessment is still required after review changes. Review, detection and money
share the D137 campaign/driver keys and sorted trip scopes, so grouped replay
reconciliation cannot silently release earnings. Only speed, stationary, gap,
replay, exclusion and failed physical spot checks create pay-changing flags.
Accuracy, future-time and low-data quality counters remain diagnostic and
validation still rejects invalid evidence. The sole review action is resolve;
there is no acknowledge state or automatic financial reversal.

**[BUILT — D137 / REQ-252; integration awaiting full CI/merge]** Scoped
campaign keys replace the system-wide fraud reconciliation gate. Transactions
take payout control first where applicable, sorted campaign keys, sorted
driver keys for driver-wide rules, trip advisory/row scopes, fingerprint keys,
then remaining rows. Campaign writers take exclusive keys; report/disclosure
reads take sorted shared campaign keys plus contributor rows `FOR SHARE`.
Nonwaiting replay try-locks cannot form a blocking cycle. A database lock
timeout maps to `503 TRY_AGAIN_SOON`, retaining rollback and safe retry.
Unrelated campaigns/drivers can proceed concurrently; an open/in-flight
dispute still blocks that driver's automatic payout.

**[BUILT — MNY-08C]:** migration `0025` adds an owner-only, one-per-flag
dispute record and typed, transactionally deduplicated in-app notices for hold
raised, review resolved and staff reply events. Driver projections expose only
allowlisted reason/status/outcome fields; raw detector evidence, matched
identities and internal review notes remain private. Exact create/reply retries
converge, conflicting retries fail, and review resolution writes at most one
notice and audit event under the existing authoritative flag lock. Confirmed
and dismissed outcomes remain visible, staff replies are distinct from review
notes, and disputed flags retain identity/evidence through detector
reconciliation. Corrected driver explanations source eligible seconds and
excluded reasons from the same newest authoritative recompute; malformed newest
provenance does not fall through to stale history. Q34 keeps driver WhatsApp as
a manual operations channel, not the authoritative dispute record.
- Strikes/escalation (auto-suspension after N high-severity flags) is **not**
  part of the adopted Q21 MVP rule. If later approved, start with reviewable
  recommendations; never infer automatic suspension from hold-and-review.
- Estimated-view severity multipliers remain secondary (D5); payout has no
  minimum floor and flagged pay never auto-releases.

**Preserve:** detection engine (`trip_analytics` → `fraud_flags`) as built.
**Extend:** flag model + admin endpoints + release predicate. **Replace:**
nothing.

## 18. Approval workflows

**D182 / REQ-346 round 2 (amends D116):** job start no longer depends on the
installation review happening on or after the campaign's start date. The cron
`sweep_ready_assignment_starts` (`app/jobs/campaign_assignments.py`) calls an
internal entry point that runs the same activation transaction as a staff
start, with the same locks, checks and single liability reservation, and no
staff actor (audited as a system action). A blocked attempt rolls back
completely. `GET /admin/campaign-assignments?attention=jobs_to_start` lists
accepted jobs on started, non-terminal campaigns with an approved installation,
each with its blocker; the `jobs_to_start` work source (Operations) uses the
same predicate. A job offer also requires the driver's login to be active
(409 `DRIVER_LOGIN_NOT_ACTIVE`) and a car not booked for those dates
(`VEHICLE_BOOKED_FOR_THESE_DATES`, the acceptance rule's own predicate);
recommendations leave both out. Staff cancel on an `offered` job withdraws the
offer (`admin.campaign_assignment.withdrawn`). A decision on installation
photos is refused when the campaign is cancelled or ended or the job is not
open (`CAMPAIGN_CANCELLED`, `CAMPAIGN_FINISHED`, `JOB_NOT_OPEN`).

**D116 / REQ-215 (20 October direction):** installation approval invokes the
existing activation service inside the same transaction, under the campaign
production-authority and work-eligibility locks. An eligible job starts and
reserves liability once; a missing prerequisite leaves the photos approved and
returns `activation: {assignment_id, ready: false, blocker_code, message}`.
The ordinary second click and Accepted jobs queue are removed. Staff may use
**Retry start** in the existing campaign drawer after fixing a prerequisite;
that recovery command runs every original check again.

Creative create and update acquire the same campaign terms lock as production
start, refresh the owned campaign, and check the canonical `production_starts`
record. Recorded production, running or terminal status returns
`409 CAMPAIGN_ARTWORK_LOCKED`: “This campaign's artwork is locked. Ask Terrax
to change it.” The commercial projection remains
`production_start: ProductionStartRead | null`, with `started_at`.
Artwork types are `image` (PNG/JPEG/WebP) and `pdf` (`application/pdf`), exterior
or interior. Bonus zones, Scheduled, Ready, non-car values and Deactivated job
status are removed; a stopped job is Cancelled. Append-only past events and
issued report JSON/bytes are retained unchanged. Historical Scheduled budget
pause authority resumes into current Approved, without changing that history.


**[BUILT — Cardvert Phase II review context]:** focused application detail
combines named review context and history without bulk sensitive disclosure.
Approval-purpose NIN, document and bank reads reject superseded evidence;
explicit sensitive review is purpose-audited and short-lived in the UI (including
60-second clearing and unmount). Historical authorized financial/audit reads
retain their existing purpose-specific authority. Final decisions still recheck
the current submission under the existing locks.

Q6, Q15, Q17 and Q18 are client-confirmed. Campaign and creative review,
installation evidence, atomic assignment activation and governed mid-flight
changes are [BUILT] through W2-03E and honour RM12/RM13's funded-liability,
evidence and atomic-activation contracts.

- **Campaign approval [BUILT — W2-03A]:** the campaign status enum and typed
  consumers include `pending_review`, `approved` and `rejected`. Dedicated,
  row-locked actions implement `draft | rejected → pending_review → approved |
  rejected`; generic create/update cannot enter a review or production state,
  and reviewed campaigns are frozen. Each submission stores an immutable
  canonical snapshot plus SHA-256 digest in append-only
  `campaign_review_events`; an admin decision binds the exact submission event,
  requires a reason when rejected, and writes complete audit metadata in the
  same transaction. Advertisers see tenant-scoped history and admins review the
  cross-tenant queue in Operations' Campaigns, To decide (`/admin/campaigns`, D182). Approval deliberately does **not**
  activate: it remains Approved through offers and acceptance. Approved photo
  review invokes the complete activation gate above. There is no parallel
  `is_approved` flag.
- **Creative approval [BUILT — W2-03B]:** migration `0056` extends the status
  authority to `draft | rejected → pending_review → approved | rejected` while
  retaining old status strings only in immutable history. Generic
  advertiser writes cannot enter a review state; pending/approved definitions
  freeze, while a rejected definition becomes draft when corrected and may be
  resubmitted. Each submission binds the exact tenant-owned, scan-clean managed
  file and immutable canonical snapshot/digest. Admin decisions serialize under
  campaign→creative→file locks, recheck file safety on approval, require a
  rejection reason, and bind the one undecided submission in append-only
  `creative_review_events`. Advertiser history and the combined admin approvals
  queue expose the governed flow. Offer and activation consumers require
  `approved` and independently recheck the managed clean identity, so draft,
  rejected, replaced or unsafe assets fail closed. Creative approval alone
  does not activate work; installation review runs the complete gate.
- **Installation evidence gate (D108/D116):** driver or admin uploads five
  clean photos (front, back, left, right and close-up). Staff approve a revision
  for seven days. Approval calls the full activation gate; trip start requires
  current approved photos. There is no daily display photo, challenge or nonce.
- **Atomic assignment activation [BUILT — W2-03D] (Q15/Q24):** the existing
  admin-only service owns the final transition, normally called by photo
  approval. Under the shared commercial
  advisory lock it takes stable campaign, assignment, driver and vehicle row
  locks and re-reads the approved campaign, exact accepted creative/offer and
  payout binding, funded liability reservation, current standard-wait,
  expedited-waiver or approved-credit production authority, current new-work
  authority, approved assignment-bound evidence and vehicle exclusivity. Only
  then does one transaction set `active`/`activated_at`, append the activation
  event and audit, and store a canonical digest-bound snapshot naming every
  authority used. The existing activation-event append-only trigger makes that
  snapshot immutable, so no new table or migration is needed. An exact retry
  on an already-active assignment rechecks current gates and returns the same
  activation without duplicating the event. Trip start requires a valid
  snapshot and still independently rechecks current financial authority and
  current approved photos; receipt reversal uses the same lock chronology and therefore
  either follows a committed activation cutoff or makes new work fail closed.
  W2-03F's built cancellation command now uses this same authority.
- **Governed mid-flight changes [BUILT — W2-03E] (Q9/Q24):** one
  effective-dated campaign-change authority stores immutable before/after
  impact, classification and retry identity, then appends the revision in
  force. Expansions serialize on the shared campaign lock and consume only
  funded headroom after all accepted-assignment and prior-change liability is
  reserved; insufficient funding remains pending rather than overauthorizing.
  Reductions, assignment removals and all date changes require a reasoned admin
  decision. Retroactive dates, changed retries and stale snapshots fail closed;
  accepted bindings and event history are never rewritten. Advertiser and
  admin surfaces expose the same governed request and decision evidence.
  D63/REQ-113 reuses the existing staff labels for advertiser `pending_admin`
  and `pending_funding`, preserving other labels and the unknown-state fallback.
  Staff decisions remain in the canonical campaign hub and retain their existing authority.
  Campaign-change requests acquire the campaign-terms advisory, organization
  FK `FOR KEY SHARE`, then campaign rows in that order. This matches issuance
  ordering and prevents a dashboard disclosure snapshot (organization before
  campaign) from deadlocking with change insertion; D137 report snapshots use
  shared campaign keys and contributor `FOR SHARE` rows rather than a global
  fraud gate, preserving the snapshot freeze.
- **Cancellation cutoff and settlement [BUILT — W2-03F] (Q24):** one
  advertiser-owned exact-retry command records the database-time cutoff under
  the campaign lock, cancels nonterminal assignments, releases reserved
  liability and appends the governing settlement snapshot. Standard cash,
  actual expedited-start and approved-credit outcomes reuse W2-01D's existing
  evidence and unique refund registry. Tracking after the cutoff remains
  durable evidence but all analytics, classification, payout-v2/v3 and
  recompute paths clip economic time to the same boundary. Advertiser UI
  requires an explicit permanent-cancellation confirmation and does not claim
  that a refund was transferred.
- Admin UI: one **approvals queue** section listing pending campaigns,
  creatives, activation evidence and campaign changes (§27).

## 19. Files — storage, creative pipeline, evidence, KYC docs

Q18 and Q26 adopt in-platform creative upload and the pilot KYC checklist.
Q32 adopts client-owned infrastructure but the concrete account/provider
action remains external. The provider-neutral file architecture builds now;
live use waits for storage/KMS/scanner choices and required legal wording.

### 19.1 Storage adapter **[BUILT — W2-02A]**

`app/adapters/storage/` — S3-compatible interface (`put/get/delete/presign`),
backed by MinIO in local compose and the client account's selected object store
in staging/production (Q32; S3, GCS-compatible, or R2). **No files on
container filesystems, no files in Postgres.**

Migration `0052` and `app/adapters/storage/` implement this boundary without
selecting a production provider. Local Compose provisions a private MinIO
bucket, app-origin CORS and a one-day `unconfirmed/` lifecycle rule. Upload
intents bind tenant, uploader, retry identity and declared metadata; the API
returns only the condition-bound POST fields, never a bucket or managed key.
Confirmation streams and hashes the server object, then copies it to a
deterministic private managed key while retaining the temporary source under
the existing unconfirmed lifecycle. Retry validates and adopts the destination
if copying succeeded before a lost reply or database rollback. Protected KYC
and vehicle intents, confirmation (including exact retry), and vehicle evidence
binding require current collection authority. Missing configuration, storage
outage, object loss and metadata mismatch fail closed. `EXT-STORAGE-PROVIDER`
remains the production-adoption gate.

### 19.2 Upload flow (one pattern for all file kinds)

**[BUILT — D87 / REQ-177]:** Apply person/vehicle and driver renewal
forms retain independent in-memory progress for each exact File/access/purpose/
request identity: intent, successful storage upload, confirmed ID and scan stage.
Retry resumes unfinished work and reuses clean siblings; an already-running
same-identity upload is coalesced. Confirm-response loss reconfirms the same
intent, and scan-poll failure polls the confirmed file rather than reopening an
intent. Replacement/context changes fence old results. Renewals add owner,
submission, vehicle and unmount fencing; logout clears private progress. No
browser-persistent sensitive state or backend authority is added; only exact
owned clean files may be submitted. Local failure/retry tests pass; specialist
review and full batch CI remain pending.

1. Client asks its server action → backend `POST .../uploads` for a **presigned
   POST** (not PUT: only POST policy conditions enforce
   `content-length-range` and content-type server-side; presigned PUTs cannot
   cap size), short TTL. Browser uploads **directly to object storage** —
   file bytes never transit FastAPI or the BFF. The bucket needs a CORS policy
   for the app origins, and a **lifecycle rule that deletes unconfirmed
   objects** (uploaded but never confirmed in step 2) after ~24h.
   Production Caddy derives the exact HTTP(S) origin from the configured public
   storage endpoint for `connect-src`; it never emits endpoint paths, wildcard
   sources or arbitrary configuration text. Unrecognized endpoint syntax adds
   no origin. The release contract still validates the endpoint and requires
   HTTPS outside explicitly local rehearsals; storage CORS remains exact-origin.
   <!-- This is a sanctioned exception to "browser only talks to the BFF": presigned object-storage URLs are scoped, expiring, and carry no session. -->
2. Client confirms completion → backend verifies object existence, size, and
   checksum (rejecting anything outside the declared caps), creates a
   `stored_files` row (storage key, mime, size, checksum, uploader,
   scan status); the domain link is created only after step 3 clears it.
3. **[BUILT — W2-02B]** A worker job validates the server-observed MIME and size, then performs a
   **mandatory malware scan**. Files remain quarantined and cannot be reviewed,
   approved, or served until the scan clears. The scanner/provider is an
   external deployment choice; admin review is never a substitute for this
   fail-closed gate (RM18).
4. **[BUILT — W2-02B/W2-02C]** Serving: **time-limited signed GET URLs** issued
   by the backend; nothing in the bucket is public. New creatives store only a
   `stored_file_id`; no durable or public object URL crosses the creative
   contract. Historical external-URL creatives remain readable and explicitly
   marked legacy, but fail closed as offer/activation authority.

Migration `0053` adds the fail-closed scan projection without creating a
second file authority. The worker streams private managed bytes once through
the scanner while independently recounting size and magic-sniffing only the
allowed PDF/JPEG/PNG/WebP/MP4 formats. Clean, infected, rejected and retryable
error states are explicit; only exact clean rows can be served. The local
adapter speaks clamd INSTREAM to Compose ClamAV, while production remains
unconfigured behind `EXT-MALWARE-SCANNER`. Advertiser campaign-preview and
active-admin creative/security/incident reads are role-purpose scoped,
tenant-safe, at most 60 seconds and audited with actor, subject, purpose,
reason and request ID.

**[TARGET — REQ-180 Batch 2, verification pending]** A driver may request a signed
preview of the exact frozen artwork on their unexpired offered or accepted/active
job. Accepted/active work does not inherit the old offer deadline; frozen/current
campaign ends still apply. Terminal campaigns/jobs deny. Current active user,
session and assigned profile are rechecked under the campaign authority locks;
current creative approval, nested frozen file/content identity, tenant, purpose,
clean scan and object metadata must all match. The response contains only URL
and TTL, at most 60 seconds and the remaining authority lifetime, rechecked after
storage/signing waits. Cancellation/revocation prevents new issuance; existing
URLs expire naturally. No generic advertiser-file access is granted to drivers.

Migration `0054` adds a nullable, unique, restrictive `stored_file_id` link to
preserve historical URL rows without making them valid new-write authority.
Advertiser create/update locks campaign then stored file, requires the same
organization, `purpose=creative` and `scan_status=clean`, derives MIME/checksum,
and rejects direct `ready` claims. Identical same-file create retries converge
without duplicate creative audit; changed reuse conflicts. The campaign wizard
hashes locally, obtains its condition-bound POST through a same-origin BFF,
uploads bytes directly to private storage, confirms, polls scan state with
actionable failure/retry copy, and sends only the cleared stored-file ID to the
server action. Offer construction independently rechecks the managed clean
binding so a legacy `ready` row cannot bypass the built W2-03B review gate.

Migration `0055` extends this same authority rather than creating a KYC upload
silo. Creative files remain organization-scoped; driver-KYC and vehicle-
evidence files are subject-user-scoped under mutually exclusive database
checks and purpose-specific API authorization. The versioned driver-KYC record
links the required clean licence/photo files, versioned agreement acceptance,
a same-driver verified bank-account version and D17-encrypted NIN. Vehicle evidence links the required
clean registration/insurance/photo files to a driver-owned vehicle. Driver
reads mask NIN; active-admin reveal and at-most-60-second KYC document reads
require a declared purpose and append redacted audit evidence. These records
are pending-review foundations only: W3-04B/C retain approval and work-
eligibility authority.

Migration `0057` adds `installation_evidence` to that same subject-user file
scope. Driver or configured active-admin uploads still use the one private
storage/scanner flow. Evidence photos become immutable assignment revisions;
admin review rechecks the exact clean image set, and installation-purpose reads
require an audited `installation_review` reason. REQ-208 and D108 keep front, back, left, right and close-up installation photos,
uploaded by the driver or an active admin; approval lasts seven days. D108/D109
remove daily display proofs, nonce/high-earner/concurrent-session challenges and
the weekly verified-hours floor. Spot checks record passed/failed plus a note;
failure holds pay through the existing fraud authority (D114).


**[BUILT locally — D58 / REQ-105] Driver-application and vehicle staff review:** the person/bank and vehicle document rows use direct View submission as the acknowledgment. Every click uses the existing purpose-scoped, individually audited read: NIN/bank map to `person_payee_approval`; person files use `kyc_review` with `person_payee_approval:<submission_id>` reason; vehicle files use `kyc_review` with `vehicle_approval:<submission_id>` reason. The UI describes the respective purposes as Driver application review and Vehicle review. Keep Show NIN as its distinct reveal, at-most-60-second hiding, pagehide/hidden-visibility clearing and record-bound state resets. There is no separate need checkbox or purpose selection on these rows. Both consumers use the same direct-read lifecycle; the obsolete confirmation path is removed. Vehicle approval/expiry/rejection and eligibility rules are unchanged. No backend/API acknowledgment field or access rule is removed. Local focused verification is recorded in `issues/testing/client-polish-2026-10-04.md`; Person/bank and the owner-approved vehicle extension have passed focused verification, consolidated minimal-change review and the bounded implemented privacy/security review. Owner authorization covers the resulting local commit; it does not authorize merge or live use.

### 19.3 Consumers of the same pattern

**[BUILT locally — D69/REQ-137; owner merge/combined CI pending]** Active signed-in driver
accounts renew rejected/expired current person/bank or owned vehicle documents
from Profile. Capture uses the same private upload, scan, encryption, immutable
revision and audited review services. Staff review current renewals under the
driver hub Documents section, including staff-created profiles. No public
application capability is restored. Current bank and document approval governs
work eligibility; account activation remains separate. Drivers see review
reasons, submitted document names and recorded approval-expiry dates. Exact
licence/identity expiry dates and renewal periods remain unset where absent;
the UI never invents them or treats a vehicle approval date as a licence date.
Local verification: `issues/testing/w2c-renewals-phone-2026-10-07.md`.

| File kind | Linked to | Reviewer |
|-----------|-----------|----------|
| Creative assets (D7/Q18) | `campaign_creatives` | Admin approval (§18) |
| Installation evidence photos (Q17) | `campaign_assignments` | Admin activation gate (§18) |
| Driver identity/KYC documents (Q26 — licence, NIN, driver photo) | versioned driver-KYC record linked to `driver_profiles` | Admin person/payee approval; does not by itself grant work eligibility |
| Vehicle onboarding evidence (Q26 — registration, insurance, vehicle photos) | versioned vehicle-evidence record linked to `vehicles` | Admin vehicle approval; active driver KYC/payee + one approved vehicle grant work eligibility |
| Driver agreement/privacy consent (Q26/D77) | immutable `driver_kyc_submissions` version/time, mirrored onto `driver_applications` (`0102`) | In-app I agree required; staff review displays version/date; signed-file path removed |

One `stored_files` table + per-domain link columns/tables; one adapter; one
upload flow. Do not build per-feature upload paths.

National identifiers and bank values are not file-storage payloads and do not
get a second encryption design here. They reuse D17's crypto port and
ciphertext schema from §16.3. W2-02D adds the provider-neutral custody seam and
audited rewrap path while preserving that schema; production KMS/vault
selection and adoption remain gated by `EXT-KMS-CUSTODY`.

### 19.4 File/KYC lifecycle and incident boundary **[BUILT — W2-02E]**

Rejected and expired driver-KYC and vehicle-evidence versions are eligible for
retention purge only after the optional, positive `FILE_KYC_RETENTION_DAYS`
setting is approved and configured. There is no production default. An
active-admin endpoint is dry-run-first; the daily worker uses the same bounded
service and remains visibly disabled while the policy is absent. Pending and
approved evidence is never selected.

Execution serializes under one PostgreSQL advisory session lock across commit
boundaries. Active-admin authority precedes the work-eligibility lock, then
profile/vehicle/submission/document/file locks. Document writers lock the
submission before the file too. Only rejected/expired payloads outside the
configured horizon can retire. Migration 0087 retains each submission's identity,
version, terminal status, trusted-snapshot provenance and immutable review links;
it clears all NIN encryption fields or vehicle snapshot fields and detaches the
documents in a transaction containing the redacted purge authorization and durable
object-deletion receipts. That transaction commits before any provider deletion.
Database guards prevent partial retirement, later payload restoration or document
attachment, and refuse rollback of the migration when retired identities exist.

Shared KYC, vehicle, creative, installation, display-proof and report files remain.
Provider failure cannot resurrect a retired payload: pending receipts retain the
private object identity and retry idempotently through the deletion worker. KYC
cleanup removes and verifies all exact-key versions and delete markers before
recording provider completion. A legacy KYC deletion receipt without a retired owner waits for the current-policy
retention sweep. Review history remains queryable; purged payload reads expose
null values and a purge timestamp, and reveal, rewrap and submission retries
return `KYC_PAYLOAD_PURGED`. Submission/file/run audit metadata contains no NIN,
filename, ciphertext or checksum. The operations runbook keeps legal retention,
production storage, scanner and key-custody evidence externally gated.

## 20. Notifications

Q34 is client-confirmed by D18: launch = in-app + **automated email for advertisers** +
ops-run WhatsApp for drivers; automated WhatsApp/SMS is post-MVP. D24 makes
advertiser transactional email default-on with one audited organization-wide
opt-out while in-app remains mandatory. Email is a first-class transactional
channel adapter; its concrete provider/account remains an external parameter.

### 20.1 Outbox pattern — in-app core and provider-neutral email dispatch [BUILT], live provider [GATED]

- `notifications` table: recipient user, type/template key, payload (JSONB),
  channel (currently `in_app | transactional_email`; later adapters do not
  reuse in-app rows), status (`pending → sent | failed` — an
  in-app row becomes `sent` when inserted), attempts, `created_at/sent_at/read_at`, a nullable
  **`dedupe_key`** unique within recipient + channel, and a canonical SHA-256
  fingerprint so exact retries converge while changed-fact key reuse fails, and a
  **`provider_message_id`** (nullable, unique when present) records the SMTP
  submission identity.
- Recipient, type/template, channel, payload, dedupe identity/fingerprint and
  creation time are immutable at both ORM and database boundaries. Only named
  delivery-attempt/status timestamps and in-app read state may change.
- **Created transactionally** with the business mutation that triggers them
  (same DB transaction — a payout release that commits also commits its
  notification row; no lost or phantom sends).
- A worker job (§14) dispatches pending provider rows through channel adapters
  (`app/adapters/messaging/`; in-app "dispatch" is a no-op,
  the row itself is the notification).
- In-app UI: notification list + unread badge, **polled** (P8) via TanStack
  Query (§27.2), with recipient-scoped read/read-all and sanitized allowlisted
  rendering shared by admin, advertiser and driver shells. The panel is
  an unread inbox (D54): read items are excluded before counting and pagination;
  successful read/read-all commands refetch the feed and badge. Stored rows
  remain intact, and notices arriving after read-all remain unread. The panel
  retains its accessible close button and existing mutation retry/error states.
  Web surfaces stay
  poll-only (no WebSockets/SSE); mobile-app
  push (FCM) is a post-pilot native-client channel adapter (§23, D18) and does
  not change the schema.
- Transactional-email dispatch uses a short database claim, a stable
  notification-ID idempotency key and exponential retry timing. An active
  claim excludes a concurrent worker; an expired claim is recoverable after a
  crash. The worker rechecks active advertiser membership, organization state
  and the current organization email preference before it contacts the
  adapter. Missing or partial provider configuration never falls back to a
  live transport.
- D117/REQ-216 removes signed email delivery receipts and their endpoint, keys,
  DTOs, table, trigger function and delivered projection. Notification outcomes
  are pending internally, then sent or failed; existing delivered rows become
  sent without rewriting immutable event payloads. Successful SMTP submission
  records sent, not proof of delivery. Retry limits are fixed at five attempts,
  60-second exponential base and a 120-second claim. Expired fifth claims stop
  without another SMTP attempt. Unexpected failures retain the uncertain claim
  and sanitized audit; ARQ retries after the lease. The existing five-minute
  dispatcher only enqueues due pending rows with stable IDs, recovering a lost
  Redis hint; it never calls SMTP or computes retries. Queue execution alone
  sends mail. SMTP provider/credentials and verified sender remain site inputs.

### 20.2 Rules

**[BUILT locally W2-D, D71/REQ-139]** Feed and mark-read projections resolve only
allowlisted campaign-event references through current business rows. Multiple
references must agree. Active advertiser membership/organization/campaign scope,
own driver assignment and active admin authority govern both campaign names and
internal Open links; malformed, absent or inaccessible context stays generic.
Panel content uses sentence case and the body font; small labels retain capitals.
No payload URL/display text is trusted and persisted notices remain immutable.

- Services **never call a messaging provider inline** — they insert notification
  rows. Only the worker talks to providers.
- Templates are code (typed builders per notification type), not a CMS — at
  this scale a template table is over-engineering (P10).
- Advertiser transactional-email preference is one row per advertiser
  organization, defaults on, is visible consistently to active members and is
  writable only through existing organization-management authority. Effective
  changes are audited with actor and before/after state; in-app cannot be
  disabled. W2-04B consults this preference before email delivery.
- Built business triggers use stable source-event keys for assignment offered/
  accepted, campaign approval and rejection, creative approval and rejection,
  in-platform quotation readiness, confirmed funding, budget warning/urgent/pause/resume,
  cancellation, evidence challenge/verification, fraud outcomes and payout
  release. Review payloads carry identifiers only; rejection reasons stay on
  the review event and are read in the product. Advertiser events create mandatory in-app rows plus the existing
  preference-governed email row; driver events create in-app rows and, only
  when current verified-phone consent permits it, a separate audited manual
  contact task. Budget warning, urgent and pause notices also create in-app rows for
  every active staff login with a department (v1.97, D181).
  **Staff notice routing (D181):** every other staff notice belongs to the
  department that owns the event (`notifications.staff_department`):
  complaints to Customer Service, inactivity flags to Operations, automatic
  payout notices and alerts as in §16.3. It goes to that department's active
  members, or to the active Super Admins when it has none. The department is
  rechecked whenever a notice is listed, counted or marked read; staff notices
  written before D181 carry no department and are visible to Super Admin only,
  except budget warnings, which stay visible to all staff. No business service contacts a provider inline.

**[TARGET — REQ-180 batch 1 verification]** Confirmation and transactional-email
creation record typed outbox hints. API and worker sessions await bounded arq
enqueue only after the outer commit; rolled-back savepoint IDs are filtered out.
Immediate file/email jobs reuse the same scanner quarantine, due-time backoff,
delivery claim and recipient checks as sweeps. Sweeps remain durable catch-up.
Review outcomes add recipient-owned current-decision messages; invited applicants
retain the existing separate application code until D8 is built. Staff badge and
own-driver job summaries consolidate existing read authority; page-scoped grouped
counts extend organization/campaign/source lists. D89 accepts trimmed bank
transfer references of 1–512 characters without entropy syntax, storing only the
hash; exact-version admin verification and first-manual-payout authority remain.

### 20.3 Pilot phone verification and WhatsApp consent

**[BUILT locally — D70/REQ-138; owner merge/combined CI pending]** Automated WhatsApp/SMS
delivery remains post-MVP. Verification uses a reverse check:

1. The signed-in driver requests a rate-limited, attempt-limited, short-lived
   challenge. Only the driver response shows its code; storage holds only a
   keyed hash. The driver sends it by WhatsApp or SMS to the configured Terrax
   number. Missing configuration disables the feature and hides the button.
2. Customer Service records the received code and sender number on the driver
   page. No staff screen or response contains the code. The server serializes
   User authority before profile, phone version and challenge; it checks the sender against
   the saved phone, expiry, unused state and bounded attempts. Failed attempts
   are durably counted. Codes and sender values never enter audits or logs.
3. A successful staff action marks only the current phone version verified
   and records its actor/time. Replacement, expiry, exhaustion and replay fail
   closed. D117 keeps the support-number setting and fixed expiry/attempt limits; no external phone-operator setting or gate remains. Production consent/notices and legal approval remain unresolved under EXT-LEGAL-PRIVACY.
4. WhatsApp opt-in is a separate versioned consent record (purpose, notice
   version, `granted_at`, `withdrawn_at`). Normal manual-contact tasks require a
   currently verified phone and active consent matching the task's exact purpose
   and phone version at creation, exact retry, listing, and completion. Contact
   mutations lock User authority before profile → phone → consent → task against
   withdrawal and phone replacement. Fresh manual completion locks actor and
   driver Users in UUID order, then requires an active DRIVER whose canonical
   saved phone matches the verified version. Completed exact retries return
   their historical receipt before rechecking changed driver state. Withdrawn or mismatched OPEN tasks remain in history but
   leave actionable work and cannot be completed. Completed evidence and exact
   completion retries remain available. Privacy/security incident
   escalation follows its separate authorised runbook rather than pretending
   consent exists. Local verification: `issues/testing/w2c-renewals-phone-2026-10-07.md`.

### 20.4 In-app complaints and the Customer Service inbox [BUILT]

D39(d) moves complaints into the product and gives them to Customer Service,
a staff department since D181 (it was a section of "Waiting for you" under
D38(e)). Code home:
`models/complaint.py`, `services/complaints.py`, `api/v1/complaints.py`, and
migration `0094` (`complaints` plus the append-only `complaint_messages`, which
records the status each message left behind).

- **Ownership.** A driver complaint belongs to the driver profile. An
  advertiser complaint belongs to the advertiser organization: every active
  member has the same advertiser access and can raise, read and follow up; the person who
  raised it is recorded. Revoked membership or an inactive organization loses
  access. Staff holding `complaints.handle` (Customer Service, Super Admin)
  handle complaints; every staff department may read them (D181).
  **Cancellation requests (D183):** a `campaign_cancellation` complaint on a
  campaign that can still be cancelled is Operations' record (work source
  `cancellation_requests`). Customer Service may reply but both resolve paths
  refuse with `COMPLAINT_WITH_OPERATIONS`. Operations cancels the campaign,
  which answers and resolves every open request for it (the cancel body no
  longer carries `complaint_id`), or calls
  `POST /admin/complaints/{id}/keep-running` (`campaigns.operate`), which
  resolves it with a fixed reply. A full conversation is resolved without the
  reply. After the campaign is cancelled or finished an unanswered request is
  Customer Service's again.
- **[BUILT — REQ-254; owner, 27–29 October 2026]** The three roles are
  advertiser, admin and driver; there is no read-only viewer role. The second
  demo advertiser login is `advertiser2@demo.mobility.local`. Existing
  one-login company provisioning and company isolation remain unchanged.
- **References.** A complaint may point at one of the complainant's own records:
  an advertiser's campaign; or a driver's campaign (one with an assignment they
  took), trip or pay entry (trip pay or pay adjustment). An unknown ID and
  another party's ID return the same 404 `COMPLAINT_REFERENCE_NOT_FOUND`, and
  nothing is written. A complaint outside the caller's scope returns 404
  `COMPLAINT_NOT_FOUND`, checked before any other validation.
- **Categories.** A neutral, labelled default list validated in code (pay,
  trips, campaign or job, billing, account, something else, with a
  party-specific subset). The database stores a bounded string, so changing
  the list is a code change. **[TARGET — REQ-180 / audit D7]:** the dedicated
  `campaign_cancellation` category is advertiser-only and requires an owned
  campaign reference. It reuses first-message reasons, tenant permissions,
  per-raiser request identity and existing summary/detail projections; raising
  it changes no campaign, assignment or economic state. The remaining default
  list has not been confirmed by the client. No
  response-time target is shown or enforced.
- **Lifecycle.** Raising a complaint, or a follow-up from the complainant,
  leaves it `open`; a follow-up reopens an answered or resolved complaint.
  A staff reply sets `answered`, or `resolved` when the reply resolves it.
  Staff can also set `open` or `resolved` and the assignee directly (PATCH; a
  request that changes nothing writes nothing). Follow-ups, replies and PATCH
  lock the complaint row. Every mutation audits once in the same transaction.
  An exact retry converges by client request ID (for PATCH, because nothing
  changes); changed reuse of a client request ID returns 409. The limit of 100
  messages per complaint is a technical bound, not a client value.
- **Notifications (§20.2).** New complaints and follow-ups create in-app rows for
  Customer Service's active members, or the active Super Admins when it has
  none (D181). Staff replies and resolution notify
  advertisers in the app plus the existing preference-governed transactional
  email (static templates, no message text), and drivers in the app only.
  **Exception to §20.2:** driver complaint replies create **no** manual contact
  task. Whether drivers should get email or WhatsApp is an open client
  question. Payloads carry identifiers only.
- **Privacy.** Complainants see "you", "your team" or "Terrax Media" and plain
  reference labels. They never see user IDs, staff names, reference IDs or
  hashes. Times read "(Nigeria time, WAT)". Complaint text never enters audit
  metadata, notification payloads, email or logs. It is kept as the
  customer-service record and counted in the DSR inventory
  (`customer_service_complaints`: complaints raised plus messages written by
  the subject). Any erasure of complaint text is a manual staff decision until
  the client answers how erasure requests treat it.
- **Surfaces.** Driver `/driver/help` (Help link in the driver header),
  advertiser `/advertiser/help` (nav "Help"), and the staff Inbox
  `/admin/customer-service` (Complaints, Trip disputes, Driver contact; D183;
  and Enquiries, D185), which the `complaints` work source counts. Notices for a cancellation
  request go to Operations and open the campaign.

## 21. Matching & assignment evolution

**[BUILT — REQ-261; owner, 27–29 October 2026; integration awaiting full
CI/merge]** `GET /api/v1/driver/current-job` returns
`409 MULTIPLE_ACTIVE_ASSIGNMENTS` when two jobs are live. Home, Track, Help and
Jobs show "Two jobs are live on your account. Please contact support so we can
fix it." Support remains available. This repairs a former 500; the one-live-job
policy and assignment authority are unchanged.

**[CONFIRMED — D88 / REQ-179 / Q19]:** The pilot is car-only; motorcycles
are deferred until the owner or client raises them again. This owner decision
supersedes D43(h)'s pilot motorcycle permission. Existing car-only Apply and
matching behavior implements the direction. D116 removes non-car values from
current schemas/forms; all other eligibility, documentation and approval
requirements remain unchanged.

**[BUILT — Cardvert Phase II operator readiness]:** paginated named campaign,
driver, vehicle and creative selectors preserve immutable selected IDs. The
activation advisory reuses `billing.assignment_liability_readiness`, extracting
the same frozen-window, current-authorization and headroom calculation as final
reservation. A funded assignment need not already have a reservation to be
advisory-ready. The projection performs no reservation, audit or business
writes; final activation remains the sole locked activation/reservation command.

Q7, Q8 and Q16 are client-confirmed by D18. Competitor-separation remains a tunable business
policy; it does not block the recommendation/offer/assignment architecture.

- **Preserve:** admin-driven assignment through
  `app/services/campaign_assignments.py`; recommendation reads never assign.
- **Built (W3-03A; car-only pilot D88):** `matching_v1` is a **recommender inside the existing
  service**, not an auto-assigner. It ranks current-assignment-ready active
  driver-owned cars by normalized city, lower vehicle/driver non-terminal load,
  computed-only activity and stable UUID ties for the admin to confirm. The
  advisory response is not persisted. Explicit selection carries a typed
  fingerprint; campaign, driver, vehicle and every existing load/activity
  contributor lock in deterministic order before the service recomputes it and
  creates through the existing assignment command. Parent locks serialize new
  FK-backed contributors. Context-free manual assignment remains compatible;
  this is not person/payee/KYC or activation eligibility. Admin final approval
  remains mandatory.
- **Built (W3-03B):** admin creation selects one campaign-owned ready creative
  and explicit expiry, then freezes the complete payout-v3, campaign-window,
  service-area, zone and creative evidence behind a canonical hash. Driver
  accept/decline and DB-time expiry converge under a campaign→assignment lock
  order; acceptance creates its payout binding only from the displayed frozen
  snapshot. Expiry sweeps and lazy reads are idempotent, decision/event evidence
  is append-only, and legacy hashless rows remain identifiable without invented
  facts. A transaction owner commits only a newly materialized DB-time expiry
  before returning its typed conflict; unrelated application errors retain normal
  rollback. List services are pure reads and exclude any overdue offer that a
  bounded route sweep has not yet materialized, so no response presents it as
  currently offered. Final activation is admin-only, revalidates every built campaign,
  funding, liability, hold, driver and vehicle gate under retained locks, and
  fails closed until Package 4 supplies authoritative creative approval and
  installation evidence. The same ordering serializes cancel/deactivate with
  trip start, and assignment create/cancel require active-admin authority inside
  the service transaction.
- **Constraint checks live in the service layer** so they hold no matter who
  creates the assignment (admin UI, recommender, future API): one-campaign-per-
  vehicle (Q16, confirmed pilot rule) and competitor-category separation
  (needs a campaign category field — added when the policy lands, [OPEN]) are
  validation rules in `create_assignment`, not UI logic.
- D18 confirms only one active campaign/brand placement per vehicle for the
  pilot. The product and documentation do not promise later overlapping or
  multiple-brand compatibility; any such future change requires a new client
  decision and explicit compatibility rules.
- **Activity (D109/REQ-211):** the unconfigured verified-hours floor is
  removed. Seven days without verified activity opens one staff inactivity
  notice; activity closes the flag. It never cancels a job, changes money or
  releases a hold. The original detection time and staff audit remain.

## 22. Advertiser disclosure and report privacy (D107/D115)

D115 / REQ-214 removes the pilot retargeting product: sources and links,
audience segments/cells, approvals/exports, the ad-platform adapter, worker
producer/cursor and advertiser/staff screens. Reports have no recommendations
or ROI mode. Git retains the removed implementation; a future audience product
requires a new client decision.

`DISCLOSURE_ROUTE_INVENTORY`, `require_governed_advertiser_output` and
`record_disclosure` retain their names and behavior. Every retained advertiser
result/map/report read checks the current active company membership and records
the governed output. Only audience and retired zone-insight route entries are
removed. Lane B adds its separately approved live-position registration here.

D107 keeps the three-distinct-car floor on governed outputs, with the minimum
map resolution retained. Report areas and reported days keep their own car
floor; combining campaigns cannot make a suppressed slice disclose. Missing or
inconsistent authority stays unavailable. No driver identity, raw trip route or
precise location appears in advertiser reports. Raw-ping readers remain the
analytics/fraud/pay chain and the existing heatmap aggregation reader; the
narrow audited staff flagged-trip route read remains separate and private.

D56 development access has no legal display switches. Current company isolation,
aggregation and query recording stay; legal/privacy and overlap/differencing
restoration before real users remain controller-owned external release gates.
No audience account, activation or export is a pilot build dependency.

D71 issued files retain their exact stored bytes and checksums. Ready-file
access checks current company/staff authority and all frozen snapshot/source
hash bindings, plus the stored file's company, purpose, size, MIME and checksum.
It never reruns a retired method, renderer, recommendation or ROI calculation.
New reports use the existing report-only area derivation, with no audience
segment/cell tables, and the recommendation-free export schema v5/renderer v2.

## 23. Identity evolution & production-PWA readiness

**[BUILT — D177 / REQ-343: standalone Android driver app. All 5 stages
(tracking core; jobs and installation photos; earnings, trip breakdown, holds
and disputes; help, notifications and profile; apply, onboarding and account
setup) are merged, the last in `4a6f237d`; the permanent signing key is held
by Expo (D179 / REQ-348); the owner's real-phone check and a pilot-device check
remain]** Pilot drivers use a standalone Android app (`driver-app/`,
Expo/React Native) that covers the whole driver journey and keeps tracking with
the screen off during an active trip. D177 supersedes D18's and D3's screen-on
pilot and after-pilot native timing. The web driver app at `/driver` stays and
is unchanged. The app uses the same backend trip, evidence and seal contract
(D25, D142, D143): no API, schema, migration or money rule changes.

- **Shared code, never copied.** The app imports the website's framework-free
  modules from `frontend/src/lib` directly: `trips/trip-evidence.ts` with its
  vectors, `trips/trip-protocol.ts` (request and acknowledgement shapes, error
  codes, approved messages), `trips/tracking-presentation.ts`, the Home and
  Track loaders (`driver/campaign-journey-loader.ts`,
  `driver/daily-earnings-loader.ts`), `driver/daily-earnings.ts`, `format.ts`,
  `api/public-action-message.ts`, `api/errors.ts`, `trips/fix-point.ts` (fix to
  point and miles), `trips/tracker-messages.ts`, `auth/sign-in-rules.ts`,
  `auth/password-rules.ts` and the generated `api/schema.d.ts`. Stage 2 adds the
  Jobs page rules and wording (`driver/assignments.ts`,
  `assignments/installation-views.ts`), the artwork type and size checks
  (`files/artwork-download.ts`) and the installation-photo upload steps
  (`files/installation-photo-upload.ts`), split out of the website's Jobs page,
  artwork route and upload helper. Stage 3 adds the money pages' rules
  (`driver/earnings-views.ts`: every amount, date, status label and line the
  Earnings page, trip earnings page and Profile history derive from the API,
  and the dispute form's validation and wording) and the trip page's reads
  (`driver/trip-earnings-loader.ts`), split out of those website pages, with
  one shared fixture set (`driver/earnings-parity-fixtures.ts`) that a website
  Vitest test and an app Jest test both render and check string for string.
  Stage 4 adds the complaint labels and dates (`complaints/labels.ts`), the
  complaint read states (`complaints/complaint-read.ts`), the complaint forms'
  validation, bodies and wording (`complaints/complaint-rules.ts`), the Help
  page's pay line (`complaints/driver-help.ts`) and the notification bell's
  paging and list rules (`notifications/notification-feed.ts`), split out of
  the website's complaint actions and reads, Help page and notification centre.
  Stage 5 adds the application and new-link form rules and wording
  (`apply/application-rules.ts`, split out of the website's apply actions),
  the application link's state check (`apply/continuation.ts`) and the account
  set-up form's rules and wording (`auth/account-setup-rules.ts`, split out of
  the website's account set-up actions and link).
  `frontend/src/lib/driver-app-shared.test.ts` lists them and
  fails if one starts loading Next, React or server-only code.
- **Public route.** The edge passes one exact list of method + path pairs
  straight to the API (`@native_api` in `Caddyfile`), with the same
  forwarding-header stripping as every other route and `X-Client-IP` set from
  the socket peer. The whole "METHOD path" string is matched at once, against
  the path as received, so a method never pairs with another line's path, and a
  path with dot segments, doubled slashes, a trailing slash, other letter case
  or a malformed id matches nothing and goes to the website. Ids must be UUIDs.
  Query strings are allowed. Request bodies are capped at 64 KiB, except trip
  End at 2 MiB (a 12-hour trip's manifest is about 600 KB); a larger body gets
  `413`. Every call is small JSON: photos and documents go to object storage,
  not through the API. Every pair is in this one table, the `Caddyfile` and
  `tests/native_driver_edge.py`, which change together. Admin,
  operations, advertiser, feedback, `analytics-summary`, `kyc/submissions` and
  WhatsApp-consent routes are never added.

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
| POST | `/api/v1/auth/driver-onboarding-access/request` | 5 | 64 KiB |
| POST | `/api/v1/auth/driver-onboarding/continue` | 5 | 64 KiB |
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

- **Drivers only, enforced by the API.** The edge removes the header
  `X-Cardvert-Native-Client` from every incoming request and sets it only on
  this route. When the API sees it, login refuses a non-driver account with
  `403 DRIVER_APP_ONLY` "This app is for Cardvert drivers.": only after the
  password is proven, with no session issued, and an `auth.login.failed` audit
  event (reason `driver_app_only`). Because the password was right, the
  attempt is refunded like a successful sign-in, so it never counts towards
  the website's per-account limit; a wrong password still counts. `get_current_user` refuses a non-driver bearer with the same `403`
  on every authenticated route, whichever client the token was issued to.
  Pre-account routes are unaffected. No response schema changed, so the §9
  baselines did not move.
- **Trusted addresses.** The edge has the fixed address `10.255.254.20` on the
  private application network. The API believes `X-Client-IP` for login limits
  only from the frontend (`10.255.254.10/32`) and the edge
  (`10.255.254.20/32`); release preflight accepts exactly that pair and those
  two fixed addresses. Registration limits believe it only from the edge
  (`DRIVER_REGISTRATION_RATE_LIMIT_TRUST_CLIENT_IP_HEADER=true`,
  `DRIVER_REGISTRATION_RATE_LIMIT_TRUSTED_PROXY_CIDRS=10.255.254.20/32`,
  stage 5); the frontend stays untrusted there, so the website's
  registrations keep today's shared bucket. Release preflight accepts exactly
  those values.
- **Session rules.** The existing login and `/auth/refresh` (60-minute tokens,
  12-hour cap); no refresh tokens and no per-device sessions. The token lives
  only in Android Keystore-backed secure storage and the password is never
  stored. One serialized refresh routine, shared by the screens and the
  background task, refreshes when under 20 minutes remain and at most once per
  5 minutes. A failed network call keeps the token; a `401` revocation or the
  cap clears it, and the trip keeps recording until the same driver signs in
  again. `must_change_password` locks the app to Change password. Sign-out is
  blocked during a trip or with unsent points; a confirmed logout signs the
  website out too. Password reset is by pasting the emailed link.
- **Encrypted on-phone queue.** Location points and signed receipts are stored
  in app-private SQLite with their payloads encrypted with AES-GCM under a
  per-driver 256-bit key held in secure storage. One queue owner serializes
  foreground and background writes. Capture runs only between Start and End,
  about every 5 seconds, and uploads every 15 seconds or 20 points in batches
  of at most 40. Android reports an unknown accuracy as 0; the app sends it as
  null, which payout eligibility treats as a poor fix, so such a fix can only
  pay less, never more. Local data is deleted only after the server reports the
  trip sealed or finally adjudicated. Points a phone holds back because another
  device owns the trip are deleted at once; the phone keeps only a note that the
  trip is not complete there. Backups and cleartext traffic are off; logs carry
  no coordinates or tokens.
- **Stage 2: jobs and installation photos.** The Jobs tab is native: the
  website's current, offer and past jobs with the same reads, states, wording,
  accept, decline and stop (confirmed), and links from Home open it instead of
  the website. Artwork: the app asks the API for the short-lived link, then
  fetches it itself with no bearer, https only, no credentials in the link, no
  redirects (`redirect: "error"`, and a redirected or 3xx reply is refused), a
  15-second limit, PNG, JPEG, WebP or PDF only, and a 25 MB cap counted while
  the body streams, whatever `Content-Length` says. Images show in the app; a
  PDF opens in the phone's own viewer. Installation photos come from the camera
  or the gallery (`expo-image-picker`, camera permission only; no microphone,
  media-library or video permission). Before any upload the app refuses a photo
  that is not JPEG, PNG or WebP or is over 20 MB. The upload is the website's
  presigned flow unchanged: create (exact type, size and SHA-256), a multipart
  POST straight to storage carrying no bearer, confirm, wait for the scan, then
  send the file ids; the server still refuses another driver's file. Photo and
  artwork copies live only in the app's cache and are deleted after upload,
  removal, replacement, leaving the screen, sign-out or an account switch. No
  route, schema or money rule changed.
- **Stage 3: earnings, trip breakdown, holds and disputes.** The Earnings tab
  is native: the website's this-week, total and on-hold figures from the
  server, each day with its status, a Help link on a held day and its trips;
  a trip opens its earnings page inside the tab (Back returns to the list):
  what it earned, any deduction still to come, each trip check with its
  status, updates and dispute, the miles counted per Lagos day, the time that
  didn't count and the trip's pay entries. Pay is never shown without the
  trip's current holds. A driver disputes an open check with the website's
  rules: one message of 1 to 2,000 characters, trimmed; a second dispute, a
  signed-out session and any other error get the website's words; a lost
  reply says "Could not reach the server." and a reload shows whether it was
  saved. Profile shows the website's "Your history": job, paid-trip and car
  counts from each list's server total (one-row pages, never a page length)
  and lifetime earnings. As on Home, `/me` is read first, so amounts stay
  hidden while offline. Every figure comes from the website's own modules;
  the shared fixtures cover unavailable, pending, held, cleared, released,
  paid, reversed and voided entries, negative amounts, Lagos dates across
  midnight, server totals with a paginated ledger, and dispute submit, lost
  reply, reload and reply. No route, schema or money rule changed.
- **Stage 4: help, notifications and profile.** The header's Help link opens
  the native Help page inside the portal (no tab is lit, as on the website):
  the accepted job's day rate line (never an invented value), Phone setup
  (linking to the native Phone check), the driver's messages and requests with
  their status and which ones Terrax Media replied to, and the form to raise
  one: what it is about, an optional job from the server's reference options,
  and a message of 1 to 2,000 characters, trimmed, with the website's
  validation and wording. A raised request opens its conversation; a
  conversation shows who said what and when, the resolved note and the reply
  form, and is read again after a reply. Each message carries one
  idempotency key, kept across retries of the same send and renewed after a
  success. Notification and help links (`/driver/help`, `/driver/help/{id}`)
  open these screens. The header's bell is the website's notification centre:
  the unread count is read when the app comes on screen and then every 45
  seconds, only while the app is open in the foreground, online and signed in
  (one reader for the whole portal; no push); the list is read only while its
  panel is open, a page of 20 at a time, unread notices only and each once;
  Mark read and Mark all read read the count and list again; a failure keeps
  its own alert with Retry; offline or signed out, everything loaded is
  dropped and nothing is sent. The largest stage 4 body is a complaint
  message (at most 2,000 characters, so well under 64 KiB even fully escaped);
  the caps are unchanged. Profile is now the website's whole driver Profile,
  native, and the interim website link is gone: the account and its status,
  "Your history" (hidden, with "No driver profile yet", when the driver has
  no profile), "Your details" (licence number and city, saved with
  `PATCH /driver/profile` and the website's validation) with Change password
  as a native screen, "Your documents" with each renewal the server allows,
  the phone number with its change and reverse verification, and "Your
  cars". Offline, the profile is hidden ("Current profile hidden while
  offline") and read again once back, and Home's today's earnings are hidden
  the same way. A renewal sends only what the reviewer asked for: the
  replacement files, the NIN, the bank details picked from the server's bank
  list, and the driver agreement when it must be accepted again. Files come
  from the camera or the phone's files (PDF, JPEG, PNG or WebP), are refused
  before upload when over the purpose's limit (`driver_kyc` 10 MB,
  `vehicle_evidence` 20 MB) or of another type, and go through stage 2's
  presigned flow: the bearer to the API only, the bytes straight to storage,
  then the scan. The NIN and bank details live only in the form, are never
  stored or logged, and are cleared after a send and when the driver leaves
  Profile; camera copies are deleted after upload, on leaving (after any
  running send) and on sign-out or account switch, and a file picked from the
  phone is read in place, never copied (a file whose size isn't reported is
  copied into the app's cache and deleted like a camera photo). A phone code is shown only while the
  app is in the foreground on Profile. No route, schema or money rule changed.
- **Stage 5: apply and onboarding.** Sign in's "Start an application" opens
  the native Apply page, the website's `/apply` journey: "Your contact
  details" (name, email, optional phone, city) with the website's validation
  and wording, "Email me a link" for a new application link, and the three
  steps. The link from the email is pasted into the app ("Paste the link from
  your email") and read by the shared link parser: https, this website, exactly
  `/apply`, one `application_access_token`. Only its token is kept, in the Apply
  screen's memory; it goes only in the request bodies of the pre-account calls
  (no bearer is ever sent on them) and is never stored, logged, cached or put
  in a navigation parameter. A newer link replaces the one in use and the older
  answer is ignored; the link is forgotten when it expires and when the
  applicant leaves Apply. The link then shows the application's state as the
  website does: the details or car form, the requested change, in review, or
  "This application link isn't available" with a new-link form. "Your
  details" takes the NIN, the bank picked from the server's list and its
  10-digit account number (the account name is checked with the token and
  confirmed with "This is me", or typed only when the check is unavailable),
  the driving licence and a photo, and the driver agreement; "Your car"
  chooses one of the applicant's cars or a different one and sends its details
  with the registration papers, insurance certificate and a photo. Files are
  picked and uploaded as in stage 4, with the application token in place of
  the bearer (create, storage POST, confirm, scan status), and the server
  refuses another application's file. The NIN, bank details and token are
  cleared after a send and on leaving; camera copies are deleted after upload,
  on leaving (after any running send) and on sign-in or account switch. The
  driver agreement now opens inside the app, over the form, on Apply and on
  Profile, so the app no longer links to any website page except the website
  driver app itself. A real-stack round trip (apply, emailed link read as the
  app reads a pasted one, continue, bank check, uploads with real MinIO and
  ClamAV, details, staff approval, car step, car uploads and car) runs on the
  native route in the backend tests. No route, schema or money rule changed.
  Account setup is the website's `/driver-account-setup`: "Paste the link
  from your email" reads the approval email's link through the same parser
  (exactly `/driver-account-setup`, one `token` in the fragment), then the
  website's set-password form, validation, wording and states (incomplete
  link with "Return to application information", "This link has expired or has
  already been used.", temporarily unavailable, done), and then sign in, as on
  the website. The token is kept only in the screen's memory, sent only in the
  body of `driver-account-setup/complete` with no bearer, and forgotten once it
  has worked or been refused as spent, when a newer link replaces it and when
  the screen closes. Apply's note for approved applicants opens it. The rules
  and wording are shared from `frontend/src/lib/auth/account-setup-rules.ts`.
  **App Links** cover only `/apply` and `/driver-account-setup` on the
  configured website (never `/reset-password`, which staff and advertiser
  emails share). The app's intent filter is emitted only when
  `CARDVERT_ANDROID_APP_LINK_SHA256_FINGERPRINT` is set, which only the
  release build does (D179), and the website's `/.well-known/assetlinks.json`
  (served by the frontend through the edge's ordinary website route) answers
  `404` unless `ANDROID_APP_LINK_SHA256_FINGERPRINT` and
  `ANDROID_APP_LINK_PACKAGE` are set; they name the permanent key and
  `com.terraxmedia.cardvert.driver`. The test APK has no App Links, so there
  pasting is the way in. An opened link goes through the same parser as a pasted one,
  only its token is handed to the screen in memory, the launch link is read
  once, and a link opened while a driver is signed in is dropped. The edge
  gains stage 5's 11 pre-account pairs (67 in all; the bank list was already
  there from stage 4), each checked against `app/api/v1/auth.py` and the
  website's call; every body is small JSON under the 64 KiB cap. Registration
  limits now believe `X-Client-IP` from the edge only (next bullet's trusted
  addresses), so applicants on the native route are limited by their own
  address while website applicants keep the frontend's shared bucket.
- **One phone per trip (owner, 29 Nov 2026).** A trip belongs to the phone
  that started it. Any other phone signed in to the app as that driver only
  shows that the trip is being recorded on another device: it records nothing,
  sends no points, End or reconcile for it, and cannot end it. There is no
  takeover. The server decides what counts, by its existing rules. The web
  driver app's own behaviour is unchanged.
- **Not yet proven.** A locked-phone trip of at least 50 minutes on a real
  device, OEM battery-saver behaviour, separate rate-limit buckets for two
  clients through the deployed edge, and App Links opening on a real phone
  with the release APK. Push, restart after reboot, a Play Store listing and an
  iPhone build are outside this request.

**[BUILT — D142 / REQ-259; integration awaiting full CI/merge]** An owned
`GET /api/v1/driver/trips/{id}/evidence` read exposes signed batch descriptors
for device-change continuation and exact End reconciliation, retaining miles
already received. A reused sequence with different batch authority returns
`409 TRIP_EVIDENCE_BATCH_SEQUENCE_TAKEN`; the queue reconciles server evidence
before assigning the next sequence rather than discarding received work.
Gaps over 15 minutes still hold pay for review. End remains available after
location permission withdrawal. File names wrap on phones and staff bank-check
actions show confirmation; verification/provider authority is unchanged.
D143's server-attested two-hour auto-end and post-end upload rejection are in §14.3.

**[TARGET — D94 / REQ-192, local verification pending]** Applicant access emails
generate a 24-hour continuation link at delivery time. A fragment carries the
existing capability to Apply; body-only continuation rechecks hashed access and
the shared current person/payee approval predicate, returning details/car and
expiry without consuming or extending the token. Query step hints have no
authority. Observability redacts full continuation URLs and raw capabilities.

- **Agreement and bank capture (D77/D78, REQ-158/159) [BUILT - locally verified; delivery exception D79]:** Apply presents plain version-1 agreement points and the immutable full text at `/apply/agreement/1`; required acceptance records server time/version on immutable KYC evidence and its locked application. Signed agreement file fields/document kinds are retired by `0102`; staff-created drivers supply missing consent in signed-in renewal and fresh approval requires it. Existing consent follows renewal, exact committed retries compare immutable evidence before current-version/provider/receipt checks. Legal text is internally draft until REQ-032 and current live-use gates remain.
  Apply and Profile share `components/driver/bank-picker.tsx` and the read-only backend bank catalog. `adapters/banks.py` reuses the Paystack JSON client for cursor-paginated Nigerian banks and account resolution; public catalog responses are cached, provider credentials remain server-only. Longer provider bank codes are preserved. Applicant account checks are capability-scoped and rate-limited, with signed 15-minute receipts bound to driver, bank/account digests, outcome and resolved-name digest. Resolved names require explicit confirmation. Only unconfigured/transport/5xx/provider-429 unavailability permits typed-name capture; invalid input/response, capability/local limiter failures refuse it. The POST-shaped lookup keeps private details in the request body, mutates no database authority and is registered as audit-exempt; capture and staff review supply the durable audit evidence. Capture retains encrypted bank versions and audited staff verification; name checks never create payout verification, recipients or transfer authority. D40b is unchanged. Fake transport is the delivery provider; no live provider call.


- **Owner correction C29–C33 [BUILT]:** onboarding upload retries bind exact
  file/access identity and reject stale async completion. Current approval
  convergence runs for both person/payee and vehicle decision orders and exact
  retries while application locking and D28's separate activation boundary hold.
  Campaign attachment failures recover on the existing campaign through a
  creative-only URL. The ordinary local demo provides explicitly synthetic
  frozen Start authority consumed by production checks, replacing R59-only
  inserts; no provider objects, real payment or physical evidence is claimed.
  Unexpected email-item failures have durable sanitized audit evidence and fair
  ordering; expired uncertain claims retain stable-key crash recovery beyond
  the normal handled-failure cap. Notification audits retain recipient subjects.

- **Owner correction C24–C28 [BUILT]:** encrypted queue metadata freezes the
  exact End manifest/legacy watermark before submission. An End phase and
  capture generation fence asynchronous preparation and GPS callbacks; recovery
  flushes the current trip, retries the frozen request and retains the writer
  until authority is reconciled. Signed rejected/dropped sample dispositions
  remain encrypted and visible across reload without resending settled batches.
  Optional invalid headings become null before enqueue; the BFF accepts [0,360).
  Backend capture authority independently reconstructs permanent cancellation
  cutoffs, including late uploads; deactivation/reactivation history remains
  distinct. This remains a screen-on PWA with external physical-device gates.

- **F7 is built** (§12): sliding session, `sv` revocation, forced password
  change, rate limiting. Everything below builds on it.
- **Driver self-registration (Q13 confirmed) [BUILT — W3-04A]:** public
  `POST /api/v1/auth/register-driver` gated by feature flag, creating an
  `invited/pending`-state user + driver profile that enters the existing admin
  onboarding queue (KYC docs per Q26 through §19). A dedicated pending-only
  application stores an allowlisted contact snapshot and only the digest of a
  high-entropy application reference. D162/REQ-315 removed the anonymous
  status-by-reference route, so the reference is no longer a read credential.
  New, duplicate and concurrent same-email requests expose the same pending
  response shape. A separate atomic Redis
  per-IP and normalized-email limiter fails closed, and only the first blocked
  transition per bucket/window is audited. Distinct IP/identity pairs do not
  share a global availability switch. The generated credential is unreachable and no session, work,
  KYC, payee, vehicle, tracking or earnings authority is granted. The queue's
  sanitized service boundary revalidates an active admin. Operator-led
  onboarding remains available; W3-04B/C and their Package 4 secure-evidence
  dependencies still own approval and work eligibility.
- **Guided application (D45) [BUILT]:** `/apply` presents Apply → Your details
  → Your car. The car chooser uses the existing application access capability
  in the body of `POST /api/v1/auth/driver-onboarding/vehicles`, returning only
  that applicant's vehicle IDs, plates and review statuses. Invalid access
  gets the same generic onboarding error. Access codes are not carried in URLs
  or browser storage. Staff/applicant vehicle projections prefer a submission
  awaiting review. Existing onboarding/upload/live-use gates remain in force;
  D69 adds active-account document renewal through Profile; D70 adds reverse phone verification (§19.3, §20.3).
- **Set-up link on approval (D182, REQ-346 round 2; amends D28) [BUILT]:**
  the approval decision that completes the application issues the set-up
  authority itself, inside the approval's reconciliation, bound to the locked
  application's own invited driver, with a deterministic client-request
  identity so a replayed decision converges and never replaces a newer link.
  It shares one lock order with the staff resend, which stays as Operations'
  "send a new link" (`drivers.manage`). Driver list rows carry
  `account_setup {state, sent_at, expires_at}`. Only an approved driver can be
  suspended; restore is a locked transition from `suspended` that rechecks
  eligibility and is refused for a rejected application
  (`DRIVER_RESTORE_NOT_ALLOWED`). No path sets a profile `active` except the
  eligibility reconciliation. Staff add a driver with `POST /admin/drivers`
  (`drivers.manage`), which runs the same registration as `/apply` (invited
  login, pending profile and application, continuation link); `POST
  /admin/users` creates staff logins only, `POST /admin/drivers/{user_id}/profile`
  is removed and a role change to driver is refused (supersedes D62). The two
  application-scoped decision routes are removed for the driver-scoped ones.
- **Approved-applicant activation (D28/ONB-009) [BUILT — migration `0089`]:** approval of the
  current person/payee and vehicle evidence does not itself activate the user.
  After both decisions pass, an active Cardvert admin uses the idempotent
  `POST /api/v1/admin/driver-applications/{application_id}/account-setup`
  command. It locks and rechecks the approved application, invited driver user,
  current approved person/payee evidence and at least one current reviewed
  vehicle, then supersedes any earlier unused setup authority. Migration `0089`
  stores only the short-lived single-use token digest, its frozen evidence and
  session versions, issuer, expiry and client-request identity; concurrent
  exact initiation retries converge to that one authority. Provider-neutral
  outbox delivery resolves the configured public setup action only at dispatch.
  The public `POST /api/v1/auth/driver-account-setup/complete` command lets the
  driver choose the password and serializes the setup authority, application
  and user. It rejects invalid, rejected, expired, superseded, evidence-stale or
  replayed attempts, then atomically consumes the authority, invalidates prior
  onboarding-access capabilities, changes `invited → active` and rotates
  `session_version`. Pending/invited drivers cannot bypass this boundary through
  password reset; only active drivers share the existing non-enumerating reset
  flow. Onboarding-access renewal remains a generic rate-limited `202` for known
  and unknown identities and sends only to the exact stored pending applicant.
  No admin assigns a password. `EXT-EMAIL-PROVIDER` and configured public email
  delivery remain required before any live-delivery claim.
- **Advertiser membership at sign-in (D29/AUT-007) [BUILT — migration `0090`]:**
  every advertiser login resolves to at most one active advertiser-organization
  membership. The partial unique index `uq_organization_memberships_user_active`
  (active status only, whatever the company's status) is the race authority;
  admin company creation maps a violation to `409 ADVERTISER_COMPANY_EXISTS`
  and rolls back the new company. The organization and disclosure
  consumers no longer choose the newest row and fail closed if more than one
  exists. Migration `0090` refuses to upgrade while any login holds several
  active memberships rather than choosing one; operators disable all but one
  first. Moving an advertiser to a new company requires disabling the old
  membership first (operator runbook). Multi-company agency access remains
  unsupported; Cardvert platform admins are unaffected.
- **Applicant review actor authority (D29/ONB-005) [BUILT — no product
  change]:** one active Cardvert admin may verify the bank account and approve
  the same driver's person/payee and vehicle evidence; there is no maker-checker
  separation. The existing immutable `verified_by_user_id` and
  `decided_by_user_id` records plus append-only audit events retain the exact
  actor for each action independently.
- **Cross-driver applicant uniqueness (D30) [TARGET]:** a new driver
  application must fail closed, with the same non-revealing public response,
  when its NIN, normalized phone or payout bank account already belongs to an
  existing driver. Current application creation checks only normalized email,
  accepts an optional unnormalized phone and does not receive NIN or bank
  details until later person/payee steps. Encrypted NIN and bank versions have
  no cross-driver deterministic uniqueness authority, and the verified-phone
  fingerprint is not consulted by application creation. A follow-on onboarding
  slice therefore needs privacy-preserving comparison keys, database race
  authority and a transaction boundary spanning application and later
  person/payee capture; public errors and alerts must not disclose which
  identity matched.
- **Derived approval end date (D182, REQ-346 round 2; amends D31) [BUILT]:**
  `valid_until` is optional on a car approval. When it is omitted the end date
  is the last moment of the Africa/Lagos day of the earliest document expiry
  the reviewer recorded; with none recorded the approval is refused
  (`VEHICLE_DOCUMENT_EXPIRY_REQUIRED`). The staff screen sends document expiry
  dates only. An entered date is honoured only when it does not outlast a
  recorded document expiry (`DOCUMENT_EXPIRY_INVALID`, the existing D76 rule).
- **Vehicle approval validity (D31) [BUILT — no product change]:** after the
  required document reads, the active admin enters an explicit future
  `valid_until` for vehicle approval. It has no automatic 12-month cap; since
  D76 it cannot outlast a recorded document expiry, and since D182 it is
  derived from those expiry dates when the reviewer enters none. The immutable
  decision retains that date and `decided_by_user_id`; the expiry sweep records
  a separate append-only expired decision and removes work eligibility, and a
  fresh approval is required before the vehicle can qualify again. Current
  source already implements this authority.
- **Pilot driver client (Q10/D18):** a production-hardened installable PWA with
  explicit Start/End and screen-on enforcement. It stays behind the Next.js
  BFF-cookie boundary, reuses F7's capped sliding session, and inherits the
  built D15/D16 durable queue and trip-seal protocol. **[BUILT] R14-A
  contract:** ADR 014 (`docs/adr/014-production-pwa-capability-contract.md`)
  freezes the `r14-a-v1` capability contract, candidate device matrix,
  fail-closed Start/capture/End gates and `active|degraded|stopped`
  vocabulary. D151 / REQ-290 removes the raw support view; `/driver/capabilities`
  always shows Phone check and copies only plain labelled readiness results;
  probe evidence is capability-only (`activeTrip`/held-lock state gate any
  runtime claim). D23 separates this executable build contract from still-unrun
  real-world validation: R14-A closes only when its automated capability,
  denial/revocation and contract evidence passes, while representative
  Android/iPhone execution remains explicitly incomplete and gates W4/real GPS.
  **[BUILT — W4-01A foundation]:** the production Cardvert shell now validates
  renewal/revocation/logout through the same-origin BFF, acquires the Web Locks
  writer before Start, reconciles an uncertain Start under that lock, and
  pauses capture on visibility, wake, location, session, storage or writer
  loss. Location-bearing queue and dead-letter records use driver-bound
  non-extractable AES-GCM keys and an in-place, serialized v1 migration; queue
  mutations serialize within the owning tab so sequence and watermark counts
  cannot overwrite. Terminal rejections remain encrypted local diagnostic
  evidence and force `client_complete=false`. The service worker caches no
  authenticated navigation or API response and deletes only Cardvert-owned
  caches. W4-01B's automated screen-on Start/End build proof is recorded below;
  physical Android/iPhone, real-route/battery, staging and live-GPS validation
  remains explicitly unrun under D23.
  **[BUILT — W4-01B screen-on sync]:** End serializes behind the active drain,
  cuts remaining evidence, rechecks current storage/identity/writer/runtime
  guarantees and derives the D15 watermark from durable counters and dead
  letters before the server call. Only a complete accepted, duplicate or
  dropped acknowledgement removes a stable batch; malformed/lost responses
  keep the same key and payload. Cancelled or ambiguous End reconciles current
  server authority under the held writer so a committed lost response cannot
  restart capture. Legacy ownership verification is tri-state: only exact
  `404/TRIP_NOT_FOUND` proves non-ownership; auth, profile, provider, protocol
  and other failures keep migration in `binding` and the queue unavailable.
  **[BUILT — D25 v2 evidence authority]:** Start negotiates protocol v2; every
  cut batch stores its canonical hash and server-signed receipt in the same
  encrypted driver-scoped queue. End commits the exact ordered manifest, and
  an interrupted ended trip drains only those precommitted descriptors before
  the explicit reconcile call. Counts and grace cannot substitute for content.
  This completes automated/synthetic build behavior only; the D23 physical
  device, route, battery, measured SLO, staging and pilot gates remain unrun.
  W4 must prove standalone
  Android and iOS browser/device behaviour: permission grant/denial/revocation,
  visibility/background degradation, reload, offline/retry, IndexedDB and Web
  Locks failure, seal recovery, accuracy/completeness/sync latency, battery and
  the complete driver journey. Tracking pauses/fails closed whenever storage,
  single-writer ownership, permission or screen-visible guarantees cannot be
  upheld; health is visible as `active | degraded | stopped`.
  **[BUILT — W4-01C/D governed journey and release rehearsal]:** the driver
  shell composes onboarding, vehicle, assignment and foreground tracking with
  canonical campaign history, daily-rate earnings, public hold reasons,
  owner-scoped dispute/reply state and sanitized in-app notices. Failed or
  revoked authority never becomes a successful empty/history/balance view;
  offline navigation exposes only a non-cacheable unavailable shell and cannot
  submit privileged mutations. A reproducible local production-build rehearsal
  covers Chromium and an iPhone-sized WebKit profile, including reload,
  session revocation, wrong-role routing, manifest/icon truth and static-only
  CacheStorage. Playwright WebKit's network-offline toggle is not treated as
  WebKit offline proof; physical Android/iPhone install/update, native
  signing/store listing/push, live providers, route/battery/SLO, approved
  staging and pilot evidence remain external Phase 2/live gates under D18/D23.
- **Native driver app (D177, superseding D18's after-pilot timing):** the
  Android app described at the top of this section is in the pilot and
  consumes the identical ping/auth/seal contract. Push (FCM), attestation,
  restart after reboot, store review and an iPhone build remain outside the
  pilot.
- **Advertiser/admin remain BFF-cookie web clients.** Keep the backend domain
  APIs free of UI assumptions. The only public bearer surface is the native
  driver allowlist above (D177); do not widen it for the PWA or for any other
  role.

## 24. Data lifecycle — retention, volume, partitioning

### 24.1 Volume reality check

Pings arrive ~1/second while tracking (geolocation watch, §8.6). Pilot math:
50 vehicles × ~4 tracked h/day ≈ **0.7M pings/day ≈ 21M rows/month**. At the
proposed 12-month retention that is a ~250M-row steady state — too big for a
single unpartitioned table to purge with `DELETE`s, but entirely fine for
Postgres with partitioning. At 10× (500 vehicles) it is ~2.5B rows/year —
still Postgres territory with partitions + retention, not a new datastore.

### 24.2 Design **[BUILT]** (S4, 2026-08-03)

1. **Retention job** **[BUILT]** (§14): `purge_expired_ping_partitions` (arq
   cron, daily, advisory-locked) drops fully-expired `location_pings`
   partitions past ⚙ `PING_RETENTION_MONTHS` (default 12, Q31 param) and
   purges `location_ping_batches` rows only when **zero pings remain** for
   the batch (`NOT EXISTS`, plus a received_at guard so recent zero-ping
   batches keep serving idempotent replays) — never by time window, because
   `location_pings.batch_id` is `ON DELETE CASCADE` and a straddling batch
   must keep its newer pings. The lock is **session-scoped**
   (`pg_try_advisory_lock` on a dedicated AUTOCOMMIT connection held for the
   whole run) because `DETACH … CONCURRENTLY` cannot run in a transaction
   block; a concurrent run is a logged no-op. *Amendment (S4):* the original
   "null `trip_sessions` coordinate columns" step is deleted — `trip_sessions`
   has **no coordinate/geometry columns** (only `location_pings.geom` exists;
   §7.1's and §22.2.1's contrary claims were stale). `started_at`/`ended_at`
   are timestamps, not location data, and stay. Aggregates (`trip_analytics`,
   `impression_estimates`, heatmap-feeding data) and MNY-09A's deterministic
   route-replay hashes are retained with their owning trip today. The hashes
   contain no raw coordinates/timestamps but remain pseudonymous derived
   location-linkage data, may outlive raw pings, and must be included explicitly
   in RM15's retention schedule and tested DSR runbook before real-driver GPS.
2. **Monthly range partitioning** **[BUILT]** of `location_pings` by
   **`recorded_at`** (*amendment: the previously-named `captured_at` column
   never existed*) so purge = `DROP PARTITION` (instant, no bloat).
   Migration `0014` converts by **rename-and-attach**: the pre-existing
   table becomes the bounded partition `location_pings_legacy` covering
   `[first month, next month boundary)` — no row rewritten, ids preserved
   (payout input fingerprints embed ping ids). The parent recreates the 0007
   schema exactly with composite PK `(id, recorded_at)`; all bounds are UTC
   month boundaries. The ORM model carries the composite PK but deliberately
   NOT `postgresql_partition_by` (metadata.create_all test schemas must stay
   insertable; autogenerate cannot diff partitioning). `alembic/env.py`
   filters runtime partitions (`location_pings_pYYYY_MM`, `…_legacy`) from
   autogenerate. **No default partition exists** — it would forbid
   `DETACH CONCURRENTLY` and tax every ATTACH; instead the daily
   `premake_ping_partitions` cron idempotently keeps coverage through now +
   ⚙ `PARTITION_PREMAKE_MONTHS` (default 4; the migration premakes with a
   frozen constant 4), and the coverage alarm is two independent detectors:
   the worker's daily `check_ping_partition_coverage` (raises through Sentry
   when no partition covers now + 1 month) and the API's
   `GET /api/v1/health/partitions` (503 `degraded` on the same condition —
   catches a dead worker; deliberately not part of `/ready`). The
   live-aggregation heatmap is unchanged and partition-safe (its
   `recorded_at` filters prune); if it degrades, the sanctioned fix remains
   **precomputed heatmap cells materialised by a worker job**, not caching
   hacks.
3. **Privacy operating model [BUILT W3-00A; live approval OPEN]:** trip-scoped
   tracking remains the built posture (tracking only between explicit
   start/end — Q10-area). `docs/privacy-register.json` and
   `docs/privacy-operating-model.md` now record DPIA/ROPA purposes and data
   classes, organizational roles, candidate bases, retention dispositions,
   recipients, processors/regions, notice/withdrawal and breach
   responsibilities. Every legal basis, named privacy owner, approved wording,
   final retention/DSR decision, provider and region remains explicitly
   MISSING and `live_use_authorized=false`; the synthetic tabletop authorizes
   no real data use. W3-00B still owns the end-to-end DSR/retention execution,
   and `EXT-LEGAL-PRIVACY` still gates real GPS, KYC and advertiser/Module-G
   live use.
4. **Purge evidence** **[BUILT]** — *amendment (S4): a dedicated
   `data_purge_audit` table supersedes the earlier "an audit event records
   the purge run" sketch* (the compliance artifact must not couple to the
   operational audit trail's shape/retention). Append-only lifecycle-EVENT
   rows (`purge_started` → [`detach_finalized`] → `dropped` →
   `batches_purged`), never updated; a partial unique index allows exactly
   one `dropped` row per partition; the `dropped` row commits **in the same
   transaction as `DROP TABLE`**, so evidence and destruction are atomic and
   `purge_started` (with row count, range, retention config, run id) always
   precedes destruction. Interrupted runs recover under evidence gating: a
   pending detach is FINALIZEd only with a matching `purge_started` row AND
   current retention-expiry (otherwise refused — logged, Sentry-alerted, and
   all destruction including the batch purge is skipped for that run);
   detached orphans require one unambiguous, complete set of purge bounds and
   nonnegative started counts. Current retention eligibility is rechecked before
   DROP, and the receipt preserves those bounds. Conflicting, missing or stale
   authority blocks all destruction; existing `dropped` evidence for the name
   fails closed. Calendar subtraction clamps short destination months while
   preserving the UTC time of day.
5. **Backups respect retention [BUILT W3-00B]:** database backups (§25.2)
   resurrect purged pings unless they expire. `scripts/db_backup.sh` now
   enforces both a newest-14 cap and a configurable hard age bound of 1–35
   days, so cadence cannot silently extend local retention. Approved encrypted
   off-host copies must use the same or a shorter age bound.
6. **Data-subject rights (NDPR) [BUILT W3-00B; live approval OPEN]:** there is
   no self-service or automated DSR portal at pilot scale. A named active admin
   executes the manual control-plane runbook. Migration `0062` records one
   immutable access/rectification/erasure case plus one immutable assessment
   for each of database, private object storage, device queue, operational
   logs, backups and processors. The service inventories subject-linked data
   classes, verifies managed objects through the provider-neutral storage port,
   rejects missing/mismatched/unavailable storage, fingerprints retries and
   refuses completion until all six locations have evidence. Database/object
   erasure cannot be claimed while records remain. Retained facts require an
   exact configured exception reference; production configuration remains
   blank while Q31/`EXT-LEGAL-PRIVACY` is open. The build therefore preserves
   append-only money/audit facts without inventing the legal decision whether
   later unlinking or pseudonymisation is permitted.
   Correction C14 / migration `0086` adds append-only audit subject resolutions:
   actor and typed target UUIDs have no users FK, so attribution survives source
   retention. ORM audit insertion records these in the same transaction; the
   migration backfills under source-table writer locks without changing audit
   events. Missing historical targets and absent recorded actors remain explicit
   resolution outcomes, not invented identities. Inventory counts each event
   once across actor and target links; campaign attribution uses the exact
   assignment and measurement attribution uses the frozen proof bindings.
   Attribution rows are join evidence, not a second count of the same event.
   Exact assessment retry preserves its accepted system snapshot while current
   erasure/absence checks remain active; changed operator-supplied counts conflict.

## 25. Deployment & infrastructure target

Q29/Q30 and the client-ownership direction in Q32 are confirmed by D18:
Cardvert/Terrax Media, Abuja, 10 vehicles, 5 paying advertisers, three months,
client-owned cloud/domain. The actual account/domain/provider/budget/access
remain `EXT-RELEASE-ENV`. Posture: containerised and cloud-portable — nothing
below assumes a specific vendor.

**[TEMPLATE — W1B locally verified, D44/D68/REQ-049/117, not applied]** Hetzner replaces
Render/AWS and MapTiler replaces Mapbox. `deploy/hetzner/` and
`docs/deployment-templates.md` reuse the standalone Compose/Caddy release
topology and existing S3 adapter, with blank secrets and no chosen region.
Application bank/NIN key custody remains in the key ring; no KMS is claimed.
D180 self-hosts a Nigeria-only street map: the build-time MapLibre style is
`<PUBLIC_ORIGIN>/map/style.json`, served by the edge from the read-only
`MAP_DATA_DIR` mount at `/srv/map` together with fonts, sprites and one PMTiles
archive (OpenMapTiles schema, zoom 0-14) that `deploy/hetzner/build-nigeria-map.sh`
builds monthly with Planetiler from the Geofabrik extract. The CSP names no map
host, and the release contract accepts only `PUBLIC_ORIGIN + "/map/style.json"`
exactly. Outside Nigeria the map is blank.
Compose gains private ClamAV with persistent signatures, outbound update
access and health dependencies, and explicit configurable WEB_CONCURRENCY
(default two). Release and recovery allow 900 seconds for scanner/application
health before readiness and public edge startup; an unhealthy scanner still
fails the operation. The host needs at least 8 GB RAM, with ClamAV capped at
4 GB. These owner review corrections are tracked in REQ-117;
W1B request/decision/version identifiers were renumbered at merge against
owner-selected master `4cf1df66` under the 6 October Wave 1 D41 exception. The 13 historical Batch F gaps are individually dispositioned
in deployment-templates; provider compatibility, operational evidence, legal
retention and residency remain open. No deployment or external gate is closed.

### 25.1 Environments

| Env | Purpose | Shape |
|-----|---------|-------|
| **Local** | dev | compose as today (§10.1) + `worker` + MinIO when §14/§19 land |
| **Staging** [BUILT topology / not deployed] | client review, e2e against prod-like stack | provider-neutral Compose + Caddy artifacts; demo seed prohibited; no provider/account selected |
| **Production** | pilot launch | see below |

### 25.2 Production topology (pilot-sized)

- **Private Postgres with PostGIS.** The provider-neutral release model includes
  a private pinned PostGIS container so it can be rehearsed deterministically;
  `EXT-RELEASE-ENV` decides whether the approved account keeps that shape or
  maps the private `db` endpoint to managed PostGIS for backups, PITR and
  failover. Everything else runs as containers on **one or two VMs** (or the
  cloud's equivalent container service): `frontend`, `api`, `worker`, `redis`,
  edge proxy. No application or data service publishes a host port.
- **Edge exposure:** the reverse proxy routes the public domain to `frontend`
  (all browser traffic) and exposes exactly three parts of the API to the
  internet: `/api/v1/webhooks/*`, the health endpoints (`/health`,
  `/api/v1/health*` — so external uptime monitors can reach them, §26), and
  the native driver app's exact method + path allowlist (§23, D177), which is
  bearer-only, driver-only and body-capped. Every browser surface, including
  the web driver app, still talks through the frontend/BFF. FastAPI is
  otherwise internal-only (§8.2). The edge has a fixed private address so the
  API can trust its `X-Client-IP` for login limits. TLS terminates at the
  proxy.
- **Data-plane transport authority (D27, R12/R14 bounded delivery):** application
  startup outside local/test accepts bundled or managed PostgreSQL/Redis only
  through explicit authenticated host authorities and mandatory TLS
  (`postgresql+asyncpg` with strict `ssl`, and `rediss`). It reveals no URL or
  topology in readiness. R14's bundled adapter requires externally supplied
  CA, certificate and private-key paths, validates the chains, `db`/`redis`
  SANs, key pairs and private-key modes, enforces PostgreSQL `hostnossl`
  rejection and Redis's TLS-only port, and uses verified TLS in service
  healthchecks and the release smoke probe. Managed URLs remain
  provider-neutral configuration authority but fail the bundled preflight with
  `MANAGED_DATA_RELEASE_ADAPTER_REQUIRED`; a later release/recovery adapter must
  own managed backup, restore and platform evidence. No host, provider,
  certificate or credential is selected here.
- **Object storage:** provider bucket (§19), private, presigned access only.
- **Secrets:** injected env from the platform's secret store; never in images
  or the repo ([BUILT] posture: `.env` gitignored, `.env.example` documents).
- **Backups [BUILT, W4-03A preparation]:** writer-quiesced PostGIS dump plus
  versioned private-object snapshot, exact revision/config/database marker and
  authenticated manifest, completion marker and embedded release state are
  encrypted into an atomically completed bundle. Restore verification occurs
  against an isolated database and object prefix, requires the snapshot
  revision in the target image's migration graph, and preserves encoded URL
  credentials;
  it never switches traffic (`scripts/backup_release.sh`,
  `scripts/verify_restore.sh`). Off-host scheduling remains an
  `EXT-RELEASE-ENV` action.
- Deploys are immutable image-digest rollouts built away from the release host.
  A private state machine records preflight, backup, forward migration,
  compatibility and traffic stages. Recovery uses the exact previous images
  only when compatibility with the forward-migrated database is proven; no
  automated Alembic downgrade or populated-data replacement is implied
  (`scripts/release.sh`, `scripts/recover_release.sh`).
- **Signed forward-schema operator scope (C34/C37):** ordinary public readiness
  always requires the image's exact schema and a live worker. A capable exact
  predecessor can receive a dedicated HMAC-signed qualification authority for
  at most 30 minutes while traffic and writers remain stopped. The operator
  probe checks the authorized exact forward revision, PostGIS, broker, private
  storage, scanner, signing keys and API liveness; it explicitly reports the
  quiesced worker instead of inventing a heartbeat. Version 3 compatibility
  receipts require these probe results and the predecessor report-model canary.
  Accepted recovery authority binds that receipt, target/predecessor identities
  and both schema identities. Its private Compose overlay changes only the
  predecessor API container's operator health check; recovery requires the live
  worker too. Public HTTP readiness remains fail-closed on the forward schema.
  A legacy receipt or image without this capability cannot authorize recovery.
  Rehearsals derive both actual image heads after checking exact revision labels;
  they never retrofit current application or packaging code into a predecessor.
- **Explicitly not now:** Kubernetes, autoscaling, multi-region, IaC frameworks.
  One pilot city does not need them (P1/P10); revisit at multi-city scale.

### 25.3 Scaling path (when measured need arrives)

API and frontend are stateless → add replicas behind the proxy. Worker scales by
process count (arq supports multiple workers; jobs are idempotent by rule).
Postgres scales up (managed tiers), then read replicas for reporting. The
monolith split point, if ever, is the analytics/impression computation — it is
already service-isolated behind `formula_version`ed interfaces.

## 26. Observability target

- **Structured JSON logs [BUILT, W4-03A preparation]** at edge, API and worker
  with edge-issued `request_id`, service and exact release revision. Log and
  error-tracking scrubbers redact credentials, KYC/bank values, precise
  location, private URLs and keyed fraud evidence; exception bodies/local
  variables are not exported. Job-run lines remain the worker authority
  (§14.3.4).
- **Sentry** on backend, worker and browser [BUILT hooks — inert without a DSN]
  with release tags and the same privacy scrub boundary.
- **Uptime checks** on `/health` (root), `/api/v1/health/ready`, and the
  frontend, from any external monitor.
- **Postgres**: slow-query logging on; the heatmap latency trigger (§24.2.2) is
  watched via these logs — no APM product at pilot scale.
- **Explicitly not now:** Prometheus/Grafana, OpenTelemetry tracing, log
  aggregation infra (P10). The trigger to revisit: >1 VM of app containers or
  the first incident that logs + Sentry couldn't diagnose.

## 27. Frontend evolution

The BFF pattern, typed-client discipline, design system, and per-surface
colocation (§8) are **preserved unchanged** — every new surface below follows
them.

### 27.1 New surfaces (mapped to their backend sections)

Cardvert Phase II adds bounded operator discovery and focused detail to the
existing review, offer/readiness, measurement, late-data and contact surfaces.
Late uploads are admitted automatically only before any overlapping trip has
calculated pay for any affected Nigeria day. Full trip-day intervals and incoming
days share the calculator locks, including zero-pay days. Later batches receive
a signed dropped acknowledgement (`PAY_ALREADY_CALCULATED`), one audit and no
coordinates, trip fingerprint change, money recomputation or report issuance.
Stable-key retries preserve the original disposition; sealed late evidence never
changes the signed End manifest. There is no admin late-data review queue. Contact displays named driver/history context and
reuses current-consent completion; D35 consent invalidation remains authoritative.
These consumers do not add a second issuance, money or lifecycle engine.

| Surface | Where | Backend |
|---------|-------|---------|
| Campaign decisions (Operations) and the Reviews queue for artwork and installation photos (Compliance), D182 | `app/admin/campaigns/`, `app/admin/compliance/` | §18 |
| Trip review (Compliance, D182) | `app/admin/compliance/trips/` | §17 |
| Driver payouts and advertiser payments (Finance, D183) | `app/admin/finance/` | §16 |
| Campaign Money tab (staff) + invoice view (advertiser) | `app/admin/campaigns/[campaignId]/money/`, `app/advertiser/billing/` | §15 |
| Inbox and Companies (Customer Service, D183) | `app/admin/customer-service/`, `app/admin/companies/` | §20.4 |
| Audit-trail viewer | `app/admin/administration/activity/` (Super Admin) | [BUILT] (F7; moved by D181) |
| Notification bell + list (all three surfaces) | `components/` + per-surface | §20 |
| Creative upload in the campaign wizard | extend `app/advertiser/campaigns/new/` | §19 |
| Driver: flagged-trip detail + dispute, onboarding docs, vehicle profile/evidence, payout history | `app/driver/*` (extend) | §17/§19/§16/§21 |

### 27.2 TanStack Query — sanctioned adoption

Already a dependency, deliberately unused. It enters **only** for polling
surfaces (notification badge, fraud queue counts, live-ish dashboards) as a
client-side layer over data fetched through server actions/route handlers —
never as a bypass of the BFF (§8.2). One shared provider + conventions
established in its first PR; ad-hoc `useEffect` polling is not acceptable.

### 27.3 Public marketing and retained frontend conventions

**[BUILT provider-neutrally — D52 / REQ-070]:** The public `/` marketing page
uses an embedded campaign enquiry form. Advertiser buttons reach
`#campaign-enquiry`; driver buttons reach `/apply`; existing-account links say
Sign in and reach `/login`. Both actions appear in the responsive header.
The obsolete `/landing` redirect and theme compatibility handling are removed.
The server action uses the typed BFF to `POST /api/v1/campaign-enquiries`.
The router bounds streamed JSON at 8 KiB before parsing; the schema bounds and
validates company, contact name, email, optional phone and campaign brief.
  **[TARGET — D93 / REQ-191, local verification pending]** The service durably
  saves accepted enquiries before returning success, independent of email.
  Active admins have paginated/searchable New enquiries and exact detail reads.
  Under D130, the row-locked create-advertiser command creates only the company;
  retries return that same company. People is the explicit first-login invite path.
  Public submission creates no user, organization or membership and sends no
  automatic reply. Contact details are used only to answer the enquiry; form
  content is not logged by this path. Conversion does not infer a login identity
  from the contact email. Report schedules are operator authority.
Separate atomic Redis IP/global counters expire and fail closed; the existing
allowlisted login client-IP relay boundary applies. Defaults: disabled, five
  attempts per IP and 100 globally per hour. Enablement requires the database
  and limiter, with no email dependency. Success means durable saved enquiry;
  public retries can submit another enquiry and do not claim exactly-once delivery.
  The form retains failed entries and exposes the official email as
an alternative. Existing authenticated notification outbox behavior is unchanged.

Single dark theme; no client-side API client; zod duplication
(browser UX + server authority); decimal-strings parsed only at display
boundary (`src/lib/format.ts`).

### 27.4 Immutable campaign reports (D71/D115/D118)

REQ-217 replaces the two-step measurement/issuance workflow with one
`campaign_reports` row: queued, ready or failed. It freezes an allowlisted snapshot
once, then the existing ARQ/outbox pattern prepares CSV and PDF. One automatic
report is due at each seven-day campaign boundary and one at the canonical final
end (including a recorded cancellation cutoff). Staff Re-run creates a new version
for the latest due window. UUID request replay returns the same row. Expected
preparation failures are audited per campaign and do not block other companies;
SQL recovery re-enqueues due/expired jobs independently of discovery.

Advertisers choose inclusive Nigeria calendar dates and one or all of their own
campaigns. Dates become a half-open interval from 00:00 WAT through 00:00 WAT the
day after the end. Terminal trips qualify by `start <= ended_at < end`; totals,
CSV, PDF and the shared daily series use that same requested terminal-trip
interval even if a valid trip ends after the
campaign end; campaign-date clipping describes overlap and deployment metadata.
Each campaign, day and area independently requires three distinct cars; pooling never unlocks a
small slice. Empty days are zero, withheld/unprocessed results are null. Missing
or partially retained GPS makes area results unavailable rather than a false zero.
The existing owned `/daily-metrics` read defaults to seven WAT days through partial
today, with explicit zeros. Period pagination happens before daily expansion.

Reports include campaign dates/status, three-car areas, cars deployed/driven,
verified distance/driving days/trips/time, labelled estimated views and creative
previews. The PDF uses separate measured/estimate sections, two daily charts and
scanned artwork previews/PDF file tiles. CSV contains the same result sections,
chart data and preview links; CSV cannot embed graphical charts. No money, budget,
CTR, ROI, driver identities or coordinates enter the current report snapshot.
Company/user/membership checks apply to requests, lists and downloads. Browser
caches and uncertain request IDs are scoped to the current user and company.
Artwork references use the existing public origin and a file-specific report
download redirect, rechecking current company ownership and virus clearance.
Without a public origin, exports label the reference as an app path. PDF artwork
uses a file tile and guarded reference; images have an embedded thumbnail. The
existing text-only PDF writer could not provide these images/charts/layout, so
ReportLab reuses the existing DejaVu font. Its only new resolved dependencies are
ReportLab, Pillow and charset-normalizer.
Preview work is bounded before decoding (64 artworks, 32 MiB source bytes,
40 million aggregate pixels); snapshot/artifact limits remain 8 MiB.

`campaign-report-d118-v1` is the current frozen snapshot/renderer format. One
publisher holds a token/120-second lease (three attempts). Private object keys bind
organization, report ID, content hash and format. A retry verifies/adopts the same
bytes, including after an uncertain write; no cleanup races a late write. Both
objects must match MIME, size and actual SHA-256 before one transaction exposes
the pair. Database time is rechecked after locking, storage verification and
audit flush; expired/replaced publishers cannot settle success or failure.
Ready rows/artifacts are
immutable in ORM and PostgreSQL, and old versions remain downloadable.

D71 retains historical ready `report_issuances`, `measurement_runs`, frozen hashes,
proof bindings and original private files. Downloads validate current scope and
original hashes without recalculating a retired method or rerunning a renderer.
The obsolete publication intent/write/schedule tables, mutation APIs and forms
are removed by migration 0116. Read-only historical formula reproduction and
exposure-score readers remain for frozen evidence; synthetic area-coverage math
is retained pending the controller's scope decision. They create no report workflow.

S10 fixes the existing default estimate factors in code. Historical pinned pay
source facts are retained; removed profile selectors cannot create alternate
scenarios or reprice pay. S11 fixes analytics defaults without changing numbers.
S23 projects Finished from `end_at <= now`; current stored completed states and
assignment `completed_at` are removed. Historical decision events remain. Ended
campaigns cannot be extended, resumed or newly cancelled; finished assignments
cannot be deactivated/cancelled. Existing eligibility locks serialize driver/car
activation; only jobs in an open campaign window count against exclusivity.
Financial and trip-start gates retain their canonical end checks.

Local focused checks and money/privacy/security reviews pass; the consolidated
receipt records the final delivery verdict. This amendment is not merge,
deployment or live-privacy approval. Controller-owned full CI and method/privacy/
provider launch evidence remain separate, including inherited type diagnostics.

### 27.5 Task-based admin portal (D48) **[TARGET]**

**[BUILT — REQ-346 round 1, D181]** The staff
portal is a department-aware shell (`frontend/src/components/staff/`): a
green menu rail with the workspace switcher, search, notices and account
menu, a drawer below `lg`. Menus come from one workspace definition
(`frontend/src/lib/staff/workspaces.ts`) and the signed-in user's departments
from `GET /me`; one department shows no switcher, none shows a plain "no
workspace" state. `/admin` is the Super Admin Overview, read from
`GET /api/v1/admin/overview-summary` (`overview.read`): active campaigns, cars
that drove today of cars on jobs, received and paid to drivers this
Africa/Lagos month, owed by advertisers, owed to drivers with the part on
hold, waiting work per department, a closed "needs attention" list, and the
campaign and driver pipelines. Every figure is nullable and shown as
"Unavailable" when it cannot be read; the only target is D117's seven-day
review. Workspace homes `/admin/operations`, `/admin/compliance`,
`/admin/finance` and `/admin/customer-service` list that department's waiting
work and link to the existing pages. Administration (`/admin/administration`,
Super Admin) has Staff (list, member, add, change departments with password,
suspend), Activity (filter by department, person, action and date) and System
(system health alerts, trip recalculation). `/admin/settings` and the old app
shell are removed. The existing record pages are not gated by workspace: any
staff login may open them to read, and an action the user does not own shows
the server's "This belongs to <department>" refusal.

Waiting work comes from one server registry, `app/services/work_sources.py`:
each source (for example `people`, `bank_checks`, `budget_paused`,
`payment_alerts`, `system_alerts`) has one owning department and one
predicate that serves its count, its oldest waiting time and its list, so a
menu count, the Overview's department figure and the list behind it agree.
`GET /api/v1/admin/badge-summary` returns only the caller's departments'
sources (Super Admin: all). Round 3 replaces the remaining Finance and Customer
Service pages (D181(h)).

**[BUILT — REQ-346 round 2, D182]** Compliance has one menu item, Reviews
(`/admin/compliance`): one queue over the `people`, `cars`, `artwork`,
`photos` and `trips` sources, with a review screen per item (evidence beside
the decision, one Approve, "Ask for changes", one Show that makes the logged
file reads). A review item is one stage: the person with their bank details,
or one car. Operations has Today (`/admin/operations`, figures from
`GET /admin/operations-summary`, computed by the Overview's own functions),
Campaigns, Drivers and Cars. The driver, campaign and car lists live at shared
addresses and take server filters (`GET /admin/drivers?stage=…&review=…`,
campaign readiness and `assignable`, job `attention=jobs_to_start |
inactive_car | car_approval_expired`, `GET /admin/trips?attention=not_reporting`),
so every count and the list behind it use one predicate from
`work_sources.py`. Sources: `people` replaces `applications`; `jobs_to_start`
(Operations) and `changes_funding` (Finance) are added; `paused` is removed.
The driver and campaign pages are shared by all departments and show the
viewer's own main action. `GET /admin/activity?record_type=driver|campaign|
company&record_id=` (`staff.read`, `app/services/record_activity.py`) returns a
record's own actions as typed fields from a code allowlist, bound to the
record through a verified relationship; it carries no staff-written text, raw
metadata, reveals or file reads, and the full log stays `audit.read_all`.
GPS-rate and GPS-telemetry alerts belong to Super Admin; Operations keeps
`stale_trips`, whose row carries the live count its list shows.

**[BUILT — REQ-346 round 3, D183]** Finance has Dashboard (`/admin/finance`,
figures from `GET /admin/finance-summary`, the Overview's own functions),
Advertiser payments (`/admin/finance/payments`: Quotations, Invoices,
Received, Refunds) and Driver payouts (`/admin/finance/payouts`: To pay, Paid,
Problems, Corrections, Bank checks, with the automatic switch in the header).
Customer Service has Inbox (`/admin/customer-service`) and Companies
(`/admin/companies`); staff screens and routes say Companies, not Advertisers.
**[BUILT — REQ-354, D185]** Enquiries are the Inbox's fourth tab
(`?tab=enquiries`, counted by the `enquiries` source on the Inbox), each
readable in full in one disclosure with Add as company and Close enquiry as
named buttons. Companies is one directory with a search field and no tabs or
login filter; a "Needs an invite" block above it reads
`GET /admin/advertiser-organizations?login=needs_invite` (first 25, name
order) on the first unsearched page, and the `invites` source opens
`/admin/companies`. The company page shows one status in words, named action
buttons (a More menu only for three or more others), and hides Campaigns,
Money, Messages and Activity while the login is none, invited or expired and
the record shows no campaign, money owed or open conversation. Staff are
offered an invite only for an active company whose login is none or expired
(`record-actions.ts`). Every dialog has a corner Close (`components/ui/dialog-close.tsx`);
form controls are 16px on phones app-wide, and
staff phone type and spacing are set in the staff styles only. The campaign page's Money tab carries every
advertiser money action, each behind its capability, with one main next step;
the company page (`/admin/companies/{organizationId}`, read from
`GET /admin/advertiser-organizations/{organization_id}`) has Overview,
Campaigns, Money, Messages and Activity. New reads, all `staff.read`:
`GET /admin/money-queues?queue=to_invoice|to_fund|refunds_due`,
`GET /admin/invoices`, `GET /admin/receipts`, `GET /admin/payout-lines`.
Sources: `to_pay`, `failed_payments`, `to_invoice`, `to_fund`, `refunds_due`
(Finance), `cancellation_requests` (Operations) and `invites` (Customer
Service) are added and `batches` is removed, 27 in all; each source row also
carries `oldest_at`. The invoice is issued automatically inside the
transaction that accepts the terms, in a savepoint, so acceptance never fails
because of it; `POST /admin/campaigns/{campaign_id}/invoice`
(`invoices.manage`) issues it in one step for a campaign left in `to_invoice`
(issuer details missing at acceptance) and replaces the draft and issue
routes (§15). Recording funding (`POST /admin/campaigns/{id}/financial-authority`)
then applies the changes waiting for it, oldest first, each revalidated under
the terms lock and rejected through its own savepoint when stale, and returns
`applied_change_ids` and `rejected_change_ids`; Operations may reject a
`pending_funding` change. A cancelled job's reservation counts in full until
every trip on it has its ledger posting or a definitive zero-pay outcome,
then as the sum of each trip's net earnings floored at zero and capped at the
reserved amount (`billing/authority.py`). A prepaid cancellation with cash held and no full-funding time is `cash_refund_due` for the cash held (the Q24 window has not started), with no funding time and no eligibility end; the refund path accepts that case, and `0126_automatic_invoice` relaxes the cancellation and refund-settlement checks to allow exactly that pair of nulls. Enquiries gain `closed_at`
(migration `0125_campaign_enquiry_closed`):
`POST /admin/campaign-enquiries/{id}/close` (`advertisers.manage`) closes one
with a reason, and conversion creates the company and its invited login and
sends the link in one step, the two being exclusive under the row lock. The
Money page of REQ-257, the payment-run screens, `/admin/billing`,
`/admin/advertisers`, `/admin/enquiries`, `/admin/support` and the separate
dispute and contact pages are removed with no redirects.

Staff add a driver on `/admin/drivers/new` with one short form that starts an
application for that person through `POST /admin/drivers` (D182, superseding
D62's fixed-role login form and existing-profile form). The driver finishes
through `/apply`, which also stays the public self-registration. D51 removed
the shared `/admin/users/new` page.

D55 / REQ-077–086 follow-up: staff queue reads filter before SQL count/order/page;
navigation badges request one row with the full filtered total, while home previews
request the oldest five per source. Request-local React cache shares source reads
between the streamed sidebar and the workspace homes. The trip review
(`/admin/compliance/trips/{flagId}`, D182) is a single page;
recorded route coordinates remain an audited drawer-only, noncached read.

D182 (REQ-346 round 2) removes the staff Resume of an operational pause
(`POST /admin/campaigns/{id}/resume`, its service and the `paused` work source):
no writer ever recorded an operational pause, so the command could never
succeed. Budget pauses and Finance's restart (§16, D181(c)) are unchanged; the
demo seed now writes real budget pause transitions.


The owner-approved L2-1 design uses eight flat menu entries and a server-action
search across bounded existing queries plus the approved company directory.
Named results open one driver, campaign or advertiser hub. Hub checklists link
to sections; selected job photos, invoices and results open one side drawer,
retaining the underlying section and pagination. D51 removes obsolete admin route pages and redirects; current callers use
canonical hub and task-list routes. Staff states use the admin role map;
advertiser and driver maps retain their distinct meanings.

L2-1a is in progress: shell/search, glossary, driver/campaign lists and hubs,
moved Pay terms/Money/Results. Owner review corrections remove the obsolete
redirect pages and bound driver-hub fan-out (D51, REQ-067). The company-list GET moved
into this batch under D47; REQ-061 adds phone matching to the existing driver
query with literal escaping. Complete financial totals and the campaign area
read still await the additional authorization in REQ-062. Paginated calculation
rows do not establish complete financial totals, and a calculation date must
not be labelled as the trip date. Approval/activation/financial authority and
audited sensitive access remain with existing backend commands.

L2-1b is started under REQ-064 and owns the company hub, remaining approved reads,
work lists and actual Work queue items (D50, REQ-065), the placeholder register and the full three-click walkthrough. The owner will perform that browser acceptance
under REQ-067; agents supply a rebuilt local stack and seeded login source.
D46/D47 permit registered seed-backed external-input previews in existing
synthetic modes only, with replacement checked before launch; no new runtime
placeholder gate or real-use substitution is approved. Phone recording remains
L2-2. The owner permits B work while A acceptance remains incomplete. No stage is promoted to [BUILT] before its criterion verification and
independent final review pass.

D53/REQ-069 approves the staff suspicious-trip route above and list-only held-pay
projection. Held pay uses existing active-hold states and the trip's pending
ledger credits minus reversals, floored at zero; currencies cannot be combined.
Multiple flags must not multiply one trip's held money. Review command DTOs and
financial decision/release authority remain unchanged.


**[BUILT locally — D58 / REQ-105] Driver-application and vehicle staff review:** the person/bank and vehicle document rows use direct View submission as the acknowledgment. Every click uses the existing purpose-scoped, individually audited read: NIN/bank map to `person_payee_approval`; person files use `kyc_review` with `person_payee_approval:<submission_id>` reason; vehicle files use `kyc_review` with `vehicle_approval:<submission_id>` reason. The UI describes the respective purposes as Driver application review and Vehicle review. Keep Show NIN as its distinct reveal, at-most-60-second hiding, pagehide/hidden-visibility clearing and record-bound state resets. There is no separate need checkbox or purpose selection on these rows. Both consumers use the same direct-read lifecycle; the obsolete confirmation path is removed. Vehicle approval/expiry/rejection and eligibility rules are unchanged. No backend/API acknowledgment field or access rule is removed. Local focused verification is recorded in `issues/testing/client-polish-2026-10-04.md`; Person/bank and the owner-approved vehicle extension have passed focused verification, consolidated minimal-change review and the bounded implemented privacy/security review. Owner authorization covers the resulting local commit; it does not authorize merge or live use.

### 27.8 Brand and simpler portal screens (D95–D99, REQ-181–186) **[TARGET — Phase 1 in progress]**

D154 / REQ-288/289 removes staff-visible hashes, raw trip/check/run IDs and calculation JSON. Names, dates and plates retain trip context; pay corrections show per-trip current/correct/change amounts and links. Stored data, review controls and financial authority are unchanged.
One white/brand-green palette applies to signed-in screens; advertiser/driver
headers pair the official Terrax mark with Cardvert. Admin is palette-only.
Advertiser Home has Running campaigns, Cars on the road, Campaign budget and
Campaign performance (D159 / REQ-310), a new-campaign action and visual running-campaign
cards. D159 supersedes D100/D103’s earlier per-campaign-only Booked display. Each card shows its artwork
and its target-area count from the campaign list read (`preview_file_id`,
`target_zone_count`), so Home makes no per-campaign artwork or area reads
(REQ-208).
Authorised artwork uses the existing audited advertiser download authority
through a bounded same-origin image response; missing/inaccessible images use
a local illustration. Area graphics on campaign pages draw authorised GeoJSON
without tile sources.
The advertiser left side list becomes a native modal left drawer on phones.
Account reuses company details, current sign-in, password and sign-out controls.
Campaign sub-pages are tabs; overview leads with status/one next step and budget
progress, with quotation/history behind Details and changes behind Manage.
Retargeting moves to each campaign, with campaign-local reads/link mutations;
Audience controls are removed by D115. Invoices gets a campaign landing.

D152 / REQ-288/289 removes driver-pay amounts and narration from advertiser change previews and history. REQ-295 removes liability fields and impact_preview from advertiser responses and liability amounts from preview hashes; advertiser reports omit costs, cost-summary is deleted, and commercial reads omit the driver-pay cap. Staff/internal reads and apply-time funding rechecks remain unchanged.
D95 displays only complete recorded total-basis billing evaluations matching
current campaign budget/currency, with as-at time. Home aggregates running
campaigns only, without currency mixing or payout-derived spending. Missing,
blocked, daily or mismatched evaluations remain unavailable; a live spending
projection can follow Worker A's Phase 2 contract. Driver visuals use frozen
job dates/rate/currency and target/exclusion names; a matching read supplies
Home context without changing Start/photo/trip authority. A local vehicle
illustration is explicitly approved for Phase 1; real driver artwork is Phase 2.

D97 Phase 1 removes the advertiser permanent-cancel screen/action and prepares
the reason form against category `campaign_cancellation`, own campaign reference,
first message and idempotency identity. It sends no unsupported request and
claims no success. Worker A Batch 2 supplies category create/list/detail support
and removes the old endpoint; Phase 2 connects it with Cancellation request
labels and the confirmation that work continues until Terrax confirms. D7 is
incomplete until then. Existing cutoff, earnings, refund and staff authority stay.
No provider calls, backend edits, deployment or merge are authorised in Phase 1.

### 27.7 Driver presentation (D65, REQ-127) **[TARGET — local verification]**

Home embeds the existing tracker for direct Start after current journey and
photo proof reads; one missing step replaces Start. Jobs shows frozen terms
without the calculation rule. Help alone explains pay. Track retains durable
capture and uncertain Start/End recovery, with elapsed time and recorded miles
for the current visit; live payable earnings remain unclaimed until checked.
Phone setup is a dismissible per-driver first-run prompt and Help entry.

The existing driver ledger read adds persisted Lagos work-day allocations,
successful reconciliation time and conservative scheduled-payment facts.
Complete paginated history is required before displaying exact decimal daily
totals; partial or unallocated history is unavailable. Paid requires succeeded
line evidence covering the trip's net earned amount. Actual cash and manual
negatives determine the remaining trip position; unsupported paid evidence
stays Being checked. Paying tonight requires today's approved automatic run,
active line, existing clean eligibility checks and an unpaused ready daily
runtime. No automatic negative recovery or cross-trip offset exists. Local demo historical trips use frozen instructions,
valid submission transitions and fake-provider reconciliation. D66/REQ-128–132
replaces the active seed trip with an idle ready driver. Seed route evidence
supports full/near-full frozen daily pay; separate work-day batches reconcile
the following Lagos day. Historical approval provenance remains explicit;
independent Finance payout scenarios use another demo driver. Home hides zero
Today amounts and selects the latest payment by its persisted timestamp.
Driver micro-labels use sans, numeric mono remains, and dated past-job status
does not also receive a duplicate badge.

### 27.6 Consolidated portal clarity (D64, REQ-120–REQ-125) **[TARGET — local verification]**

Shared URL-driven tabs and filters use `nav` links with `aria-current`, readable
sentence case, explicit focus and selected states, and scrolling/wrapping at
phone widths. Shared steps contain their labels; named file inputs retain File
identity, reset/removal and per-file upload states. Existing BFF and access
boundaries remain authoritative.

Driver Home prioritises current work/readiness and current money; Profile owns
personal details and lifetime totals. Jobs show complete terms before acceptance,
compact history and distinct installation/display photo tasks. Plain Start
blockers identify unmet phone/evidence requirements without weakening tracking,
offline recovery or uncertain Start/End reconciliation. Admin trip decisions
explain hold release versus reversal of released earnings; neither implies an
immediate bank transfer. Advertiser billing labels totals and funding separately;
retargeting describes area/time planning without implying identified viewers or
automatic ad delivery.

Public advertiser CTAs read "Request a Quote" and sign-in says "Welcome to
Cardvert". The enquiry retains its contact-use/no-account notice while removing
the separate identity/bank warning (D64); fields, retention, rate limiting and
provider authority remain. Onboarding uses plain uniform code errors and the
same approval and upload gates. Demo seeds use Abuja geography on fresh test
databases; credentials and existing demo/preview records are preserved.
Focused checks, desktop/mobile and six-theme evidence, consolidated and named
money/privacy/security review precede acceptance; D41 full CI remains required
before an owner-authorized merge. No launch-package state changes.

### 27.9 Portal integration and budget remaining (D159, REQ-310) **[IMPLEMENTED — verification pending]**

The advertiser portal consumes role-scoped campaign, daily-metrics, live-position,
enquiry, continuation and artwork contracts through the existing server BFF.
No demo-specific screen branches are permitted. D159 replaces the D103/REQ-253
advertiser display with Budget remaining, calculated evenly by inclusive Nigeria
campaign days. Home adds remaining and total amounts separately per currency.
Cancelled, budget-paused and invalid totals show a dash. This display does not
reconstruct or alter spend: D104 billing and budget alerts are unchanged.

Admin gains two operations: D97 staff cancellation and audit D4's create
advertiser from a saved enquiry. Staff cancellation requires a reason;
effect confirmation and stable retry identity invoke the existing financial
cutoff engine. A linked cancellation request must match campaign/organization;
the fixed reply is atomic and does not resolve the thread. Advertiser requests
never themselves change the campaign. The campaign page reads the campaign's
own requests (REQ-194); an open or answered cancellation request shows
"Cancellation requested" with its thread instead of a second form, and a failed
read shows no form. Admin layout and side panels remain, with bounded audit
corrections. Apply continuation clears the email fragment before
telemetry/requests and keeps its capability only in mounted client memory,
reusing protected upload forms. Its `state` (REQ-195) must match its step: an
in-review step shows a waiting message with no form, and a changes-needed step
shows the reviewer's `changes_reason` as given above the form.

One delivery contract/state matrix and criterion evidence cover these normal
API paths. Money/eligibility and privacy/security reviews supplement the final
consolidated PASS. Offline source work is not execution evidence; integration,
serial runtime checks and cleanup follow Docker handover. The orchestrator's
clean non-demo end-to-end re-audit is an additional pre-push gate. No push,
deployment, provider call or launch-queue promotion is authorized.

## 28. Testing strategy — target

Current gates (§11) stay. Additions, each landing **with** the feature that
needs it:

1. **Backend CI job** [BUILT] (F7) — pytest + ruff with postgis+redis services;
   postgres-gated tests actually run in CI.
2. **Worker/job tests:** every job gets (a) an idempotency test — run twice,
   assert single effect; (b) a frozen-time test of its due-work query. Jobs are
   testable because they're thin wrappers over services (§14.3.3).
3. **Webhook tests:** signature verification (valid/invalid/replayed event id),
   and the enqueue-only contract of the request path.
4. **Money invariants:** property-style tests on payout v2 (cap never exceeded,
   held entries never released, ledger sums = calculation sums) — the payout
   engine is the highest-stakes code in the product.
5. **Contract discipline extends unchanged** to every new endpoint (§9) —
   webhooks and uploads included.
6. **e2e per new admin surface** against the seeded stack, following the F7
   seed-namespace rules (§11).

---

# PART IV — RULES FOR BUILDERS

## 29. Code organisation & dependency rules

### 29.1 Backend tree — current + target additions

```
app/
├── api/v1/            # routers only. [TARGET] + webhooks.py
├── core/              # config, security, errors, middleware
├── db/                # engine/session/base
├── models/            # SQLAlchemy models for billing, files and notifications
├── schemas/           # Pydantic
├── services/          # ALL business logic, including billing, notifications and files
├── adapters/          # [TARGET] vendor code behind interfaces:
│   ├── payments/      #   paystack.py / flutterwave.py / manual.py  (§15)
│   ├── disbursement/  #   (§16.3)
│   ├── messaging/     #   whatsapp/sms/email provider(s)  (§20)
│   └── storage/       #   s3.py (+ minio local)  (§19)
├── jobs/              # [TARGET] arq task defs — thin wrappers over services (§14)
└── seeds/             # demo seed CLI
```

### 29.2 Dependency rules (import direction)

```
api/ ──────► services/ ──────► models/, schemas/, core/, db/
jobs/ ─────► services/                (never api/)
services/ ─► adapters/ (interfaces)   (never api/, never jobs/)
adapters/ ─► vendor SDKs, core/       (never services/, never models/)
```

- Nothing imports `api/` except `main.py`.
- `services/` never import each other's routers, never touch HTTP concepts
  (no status codes — raise `AppError`).
- `adapters/` are stateless translators; retries/orchestration live in
  services or jobs.
- Frontend: `components/ → lib/`; generated `schema.d.ts` is never edited;
  `server-only` modules stay server-only (§8.2).

### 29.3 Naming conventions

- Tables: snake_case plural; link tables `x_y`; event/log tables suffixed
  `_events`/`_entries`. Enums: Python `StrEnum` + DB check constraint (§7.1).
- Endpoints: role prefix + plural resource + verb-free paths; lifecycle
  transitions as sub-resources (`.../{id}/approve`), matching the existing
  assignment endpoints.
- Migrations: sequential `00NN_description.py`, frozen once shipped (§7.2).
- Frontend routes mirror the role IA (`app/{role}/{section}/...`); server
  actions in colocated `actions.ts`; shared domain logic in `src/lib/{domain}/`.
- Formula versions: `{domain}_v{n}` (§6.4.8). Settings keys:
  SCREAMING_SNAKE in `.env`, typed in `Settings`.

## 30. Feature placement map

### 20 October client feedback — Lane B [TARGET, verification pending]

D120–129 / REQ-220–229 approve the supplied background-additions look for
advertiser/driver portals and minimal white admin styling through shared tokens
and components. Admin operations/drawers remain unchanged. Actual campaign maps
reuse MapLibre/activeMapStyle; decorative skyline is never a basemap. Account
absorbs Company; Billing is the sole invoice list/detail entry point. Campaign
date timeline and Day X of Y use Nigeria calendar dates and current extended
campaign dates, not money consumption or a new lifecycle engine.

D129 refines screenshot hierarchy and honest withheld/failed figures, short Home
cards, whole hero vans, consistent Running/Finished words and the existing admin
mark. Frozen driver WKT target/exclusion shapes may be rendered with the shared
read-only map above area chips, with no new read or mutable campaign substitution.
Shared map configuration sets the installed MapLibre worker URL before either
map family mounts. Measured Next 16.4 webpack emits a worker with its relative
shared-module import but omits that sibling. The approved prebuild/predev fallback
copies both installed files to ignored public/maplibre/<package-version>/;
missing files fail builds. CI/Docker/Playwright use npm run build; runtime images
copy public. No CDN or per-component listener fix. Production proof covers zone
editor, live and driver polygons/dots, worker loading, CSP and scrolled shell.

New campaign-engagement API/schema/service/model modules hold one random-code
website link per creative and aggregate `(link, Nigeria date, count)` scan rows.
Owned advertiser commands retain existing membership/write authority; the public
redirect revalidates the stored public https destination, accepts no destination
parameter, rate-limits in Redis using link/global counters (no IP/UA), and
atomically increments successful GET scans. QR is encoded locally; URL origins
come from existing configured app origin, never request headers. Responses are
no-store/no-referrer; route-specific access/telemetry logging must not retain scan
IP/UA. The QR-only named Caddy logger discards scan proxy-error records and
scoped headers preserve no-referrer/no-store; other paths' error handling/logging
remain unchanged. A frontend outage retains the edge's plain 502/empty body.
No server fetch of destinations and no new artwork approval engine.
Post-print artwork replacement uses existing support and server production locks.

New delayed-position read reuses campaign ownership and existing trip/ping/zone
tables, adding no location persistence. Return anonymous coordinates only for
current active campaign/assignment/trip, stopped or moving (D138 / REQ-258,
amending D124), latest delayed point per
vehicle in a bounded 15–30-minute window, both recorded/received ≥15 minutes old,
inside target geometry and outside exclusions. Select latest before area filtering
to avoid substituting an older inside point. No stable marker ID, timestamps,
heading, identity, per-car selector or trail; randomized order and no-store.
Use "on the road", including No cars on the road right now. Privacy review
remains required; this is reduced disclosure, not legal anonymity.
**[BUILT — D144/D145 / REQ-265; full CI and merge pending]** Hide a car's dot once
the delayed (15-minute-old) position has stayed within 200 m for 30 minutes,
and show it again when it moves. Only pings with reported accuracy ≤75 m
count as movement; stops under 30 minutes never disappear. The audit policy
name becomes `delayed_in_area_live_dots_v3`. Known limitation: ending and
restarting a trip while parked restarts the clock. Trip tracking, received
evidence and pay are unaffected.
This replaces D138's always-visible live-trip rule: the REQ-258/264 privacy
review found a parked car at home could keep uploading and remain visible
indefinitely. Existing delay/freshness, target/exclusion, ownership and
no-identity/no-trail rules remain. Built on integrate/req252-264 (`7b048586`); full CI and merge pending.
Performance cards reuse governed estimates/results; no CTR/visits/ROI. Existing
coverage history remains. Lane A owns report/lifecycle/removal changes (v1.148);
final integration and migration chaining precede Lane B final reviews.

| Feature | Section | Code home | May touch | Must not touch | Blocked by |
| --- | --- | --- | --- | --- | --- |
| Artwork links, QR scans and delayed live dots | §8/§12/§19/§22/§27 | `campaign_engagement` API/schema/service/model modules, frontend BFF/routes/components | owned creative links, daily aggregate scans, read-only delayed in-area coordinates | report method, artwork approval, payout, raw identifiers in advertiser output | [TARGET] D121–124; specialist and final verification; real-use gates retained |

The pre-flight table for any new work. **If your feature isn't here, add it
(amendment rule, §1).**

| Feature | Section | Code home | May touch | Must not touch | Blocked by |
|---------|---------|-----------|-----------|----------------|------------|
| Canonical UUID phone classification | §12 | `app/core/observability.py`, existing audit and review evidence checks | Complete canonical UUID whole tokens in every context (D61, replaces D60) | sensitive-key and real-phone redaction, authorization, payout commands, current-record and denial rules | [BUILT] owner-approved REQ-111; privacy/security and money reviews, focused regressions and full CI required |
| Expiring frontend dependency audit exception | §10.3 | `scripts/check_frontend_audit.mjs`, frontend audit step in `.github/workflows/ci.yml` | D168's exact picomatch advisory exception on the observed lint, test and Sentry build-plugin paths until 2026-12-18T00:00:00Z | other high/critical findings, other dependency paths, lint rules, coverage and provider gates | [BUILT] owner-approved REQ-332 (replacing expired D59/REQ-107); automatic expiry, independent review and full CI evidence |
| Staff departments and capabilities | §6.3/§12/§27.5 | `app/core/staff_access.py`, `staff(...)` in `api/v1/dependencies.py`, `services/work_sources.py`, `services/staff_overview.py`, `services/users.py`, `services/notifications.py`; `frontend/src/lib/staff/`, `frontend/src/components/staff/` | the capability table with `tests/staff_capability_matrix.py`; department notices; work sources | a staff route or in-transaction check without a capability; reveals outside their departments; the automatic accounts' identity authority | D181 / REQ-346: round 1 built and under review; rounds 2–3 pending |
| Task-based admin search and entity hubs | §27.5 | frontend/src/app/admin/{drivers,campaigns,advertisers}/, hub drawers and src/lib/status/; existing server actions; admin organization directory | approved read projections, frontend navigation and wording | payment/activation authority, audited access, memberships, system actor, live-use gates | [TARGET] L2-1a/b; REQ-062 for additional pay-summary/area reads |
| Public Terrax/Cardvert front door | §27 | `frontend/src/app/page.tsx`, `frontend/src/components/marketing/`, namespaced landing styles/assets; `api/v1/campaign_enquiries.py`, `services/campaign_enquiries.py`, `core/campaign_enquiry_rate_limit.py` | marketing copy, `/apply`, `/login`, bounded saved staff enquiry (D93) | auth/role authority; public advertiser signup; product-theme tokens; live-provider claims | [BUILT] provider-neutral D52/D93; REQ-208 keeps enquiries and Apply always on with rate limits; driver approval and live-use gates remain |
| Any auth change | §6.3/§12/§23 | `core/security.py`, `services/auth.py` | users | — | — (F7 landed; extend, don't fork) |
| Rate limiting | §12 F7 | `core/rate_limit.py` + Redis | — | — | [BUILT] for login; new buckets extend the same module |
| Payout engine v2 history + `payout_v3` target | §16.1 | `services/payouts.py` + `services/payout_eligibility.py` + `jobs/` (trip pipeline, §14.2) | payout_rules, payout_calculations, ledger | v1/v2 history rows | v2 [BUILT] S1; v3 D18/MNY-06B |
| Payout recompute-day true-up | §16.1 | `services/payouts.py` + `api/v1/payouts.py` | ledger (append-only adjustment/reversal) | calculation edits, v1 days | [BUILT] S1 |
| Trip-worth overpayment recovery | §16.2–16.3 | `services/payout_balances.py`, `services/disbursements.py`, `services/automatic_payouts.py`, payout correction/presentation modules | `payout_recovery_offsets`, ledger, frozen cash batch lines; migration `0121` | fines, rewriting paid cash, treating bank retries as mutable offsets | [BUILT — D146 / REQ-260/262] on integrate/req252-264 (`98a86547`); full CI and merge pending |
| Driver trip earnings breakdown | §16.1 | `api/v1/payouts.py` + driver PWA `(portal)/earnings/trips/` | — | trip_analytics as driver-facing verified time | [BUILT] S1 |
| Trip evidence manifest, seal protocol + post-seal quarantine | §14.2/§35 RM3 | `services/trip_evidence.py`, `services/trips.py`, `services/trip_processing.py`, `api/v1/trips.py` | trip_sessions evidence fields, trip_evidence_manifest_entries, signed live/quarantine receipts | payout recompute (apply never recomputes money) | [BUILT] D15 lifecycle; D25 exact v2 authority (`0074`) |
| Durable client ping queue | §35 RM4/RM5 | `frontend/src/lib/trips/ping-queue.ts`, `trip-evidence.ts` + `(portal)/track/trip-tracker.tsx` | encrypted IndexedDB batch/receipt records | server contract beyond synchronized §9 baselines | [BUILT] D15 queue; D25 v2 descriptors/receipts |
| Release scheduling | §16.2 | `jobs/` + `services/payouts.py` | ledger statuses | ledger edits (append-only) | Q22 confirmed; RM8 before release |
| Automated disbursement | §16.3 | `adapters/disbursement/`, `services/disbursements.py`, `services/paystack_disbursements.py`, worker | payout batches/intents, queued provider events (`0097`), transfer-kind and terminal retry evidence (`0098`) | direct vendor calls from services; plaintext bank data outside the exact frozen resolver | [BUILT, sandbox-wired] Q27/RM10/RM11; `EXT-DISBURSEMENT-PROVIDER` and `EXT-SETTLEMENT-BANK` still gate live submission |
| Automatic payout approval (D39(c)) | §16.3 | `services/automatic_payouts.py`, `jobs/automatic_payouts.py`, `api/v1/automatic_payouts.py` + admin Automatic payouts page and Finance queue item | payout_batches approval mode, automatic runs/controls/alerts (`0093`), existing submission intents | reasoned manual approval; pay calculation; provider adapters or the worker's adapter choice | [BUILT] fixed daily cadence under Pause, no run limit (D111); live submission retains external provider gates |
| Operator payout selection, recovery and money position | §16.3/§15 | `services/payout_operations.py`, `services/disbursements.py`, `services/payout_balances.py`, `services/payout_adjustments.py` + admin payout/billing UI | existing payout and settlement projections; draft retry identity | bank plaintext in lists; batch-level cash finality; campaign/assignment completion | [BUILT provider-neutrally] P4; live provider gate unchanged |
| Named operator discovery and focused review | §17/§18/§21 | `services/operator_search.py`, existing application/assignment services + admin queues/detail | bounded safe search; current evidence; shared zero-write liability readiness | sensitive bulk search/disclosure; advisory activation or reservation | [BUILT provider-neutrally] Phase II; final locked commands unchanged |
| Measurement, late-data and manual contact consumers | §22/§27 | existing measurement/trip/contact services + admin measurement/late-data/contact UI | scoped run discovery; quarantine decisions; current-consent contact history | second issuance/money engine; stale-consent completion; inferred report finality | Phase II additive consumers; final UI evidence and external gates tracked in progress |
| Fraud review workflow | §17 | `services/` + `api/v1/` fraud modules | fraud_flags lifecycle | detection engine internals | Q21 confirmed; RM8 |
| Campaign/creative approval | §18 | `services/campaigns.py` + campaign/creative APIs and combined role surfaces [BUILT W2-03A/B] | campaign/creative status and append-only review evidence | parallel approval flags; scheduling/activation from review actions | Campaign and creative review [BUILT]; activation still requires W2-03C/D + Q6/Q18/RM13 |
| File upload (any kind) | §19 | `adapters/storage/`, `services/files.py` | stored_files (new) | container FS, DB blobs | Q18/Q26 + provider |
| Notifications | §20 | `services/notifications.py`, `jobs/`, `adapters/messaging/` | notifications (new) | inline provider calls | Q34 confirmed; provider is parameter |
| In-app complaints and Customer Service inbox | §20.4 | `services/complaints.py`, `api/v1/complaints.py` + driver/advertiser Help and admin Customer Service pages | complaints, complaint_messages (append-only), notifications | new staff roles; message text in audit/notification payloads/email; manual contact tasks for drivers | [BUILT] D39(d); categories, response time, driver channel, company-wide visibility and erasure are open client questions |
| Billing / accepted terms / invoices / payments | §15 | `services/billing.py`, `adapters/payments/` | commercial_terms, invoices, payments (new) | report/cost-summary logic | Q1–Q3, Q14, Q28 confirmed; external provider/company facts for live use |
| Invoice layout and issuer facts (D42) | §15.2 | `services/billing.py` + `lib/billing/invoice-document.tsx` + advertiser/admin invoice pages | invoice_issuer_profiles contact/bank columns (`0095`); quotation line quantity and campaign dates | VAT computation, numbering, issued-invoice immutability | Accountant sign-off for real invoices (REQ-042); bank details supplied by D165 |
| Deployment templates (Render, AWS) | §25 | `deploy/render/`, `deploy/aws/`, `docs/deployment-templates.md` | — | applying them, accounts, provider calls | REQ-028 accounts, REQ-033 domain, the listed go-live gaps |
| Payment checkout and Paystack webhooks | §15.3/§15.4 | `services/billing.py`, `api/v1/billing.py`, `api/v1/webhooks.py`, payment adapter and worker | checkout intents (`0096`), payment events and queued payout-provider events (`0097`), overpayment/reversal evidence (`0098`) | browser-return proof; business logic in webhook handler | [BUILT, local sandbox checkout proven] public webhook/recovery proof and production approval remain `EXT-PAYMENT-PROVIDER` |
| Budget enforcement | §15.5 | `jobs/` + `services/billing.py` + campaign status | campaign status | hard deletes | policy confirmation (Q9-adjacent, via decisions-log) |
| Matching/recommender | §21 | `services/campaign_assignments.py` | — | UI-layer constraint checks | Q7/Q16 confirmed |
| Activity-floor sweep | §21 | `jobs/` | notifications | — | Q20 confirmed; worker |
| Exposure score (campaign/route metric) | §22.4 | `services/route_analytics.py`/`services/impressions.py` (`exposure_v1`, P6-versioned) | impression_estimates or a derived column | rescoring frozen formula versions | W3 (D11) |
| CSV/PDF report export | §27 report surfaces + §16.3 payout report | `services/report_issuances.py`, worker sweep, advertiser/admin issuance APIs + advertiser report download panel | `report_issuances`, `report_artifacts`, generated `stored_files` (`0071`) | inline generation; mutable latest sources; generic-file bypass; partial pair publication; audience or financial report content | [BUILT W4-02B] D11/Q12/D20; live method/privacy gates remain open |
| Retention purge | §24 | `services/data_lifecycle.py` + `jobs/data_lifecycle.py` | location_pings partitions (drop), location_ping_batches (zero-ping delete), data_purge_audit (append) | aggregates, trip_sessions | [BUILT] S4 (Q31 param ⚙ PING_RETENTION_MONTHS) |
| Ping partitioning | §24.2 | migration `0014` + premake/coverage jobs + `/health/partitions` | location_pings | frozen migrations, default partitions | [BUILT] S4 |
| Purge evidence (data_purge_audit) | §24.2.4 | `models/data_purge.py` + `services/data_lifecycle.py` | data_purge_audit (append-only) | updates to existing rows | [BUILT] S4 |
| Data-subject requests (NDPR) | §24.2.6 | `services/data_subject_requests.py`, `services/data_subject_inventory.py`, `api/v1/privacy_dsr.py`, `jobs/data_lifecycle.py` + ops runbook | data_subject_requests, per-location assessments, governed object deletion work | money/audit deletion; unverified completion or external-erasure claims | [BUILT] provider-neutral DSR inventory/completion authority; legal retention and external-processor facts remain gated |
| Campaign fixed-cost budget and hosting templates | §15.5/§25 | `services/billing.py`, `adapters/budget/`, Compose/Caddy, `deploy/hetzner/`, frontend map config | focused budget regression proof, release topology validator and provider templates | accepted price/evaluation rewrites, payout domain, external accounts or residency selection | [LOCALLY VERIFIED W1B] REQ-037/049/117; live provider and legal gates remain |
| Per-campaign custom quotation / accepted external deal record | §15 | `services/billing.py` | commercial_terms, invoices | launch package catalogue; report logic | Q1/Q14 confirmed |
| Advertiser company profile | §6/§15/§27 | advertiser organization service + advertiser/admin pages | advertiser_organizations | invoice-company identity, tenant ownership | D11 proposal Module B |
| Campaign cancellation / refunds and production authority | §15 | `services/billing.py` + campaign status | commercial terms, production-authority events, invoices, payments | mutable waivers; production before authority; ledger edits | Q24/D20 |
| Driver bank account / BVN capture | §16.3 | `driver_profiles` + KYC flow (§19.3) | driver_profiles | plaintext storage of BVN — treat as sensitive PII (P7) | Q26, Q27 |
| Password reset (advertiser/admin/active driver) | §23 | `services/account_recovery.py`, auth API + `/forgot-password` and `/reset-password` | users, password_reset_tokens | invited/pending driver activation; role enumeration | [BUILT] provider-neutral authority; live delivery needs `EXT-EMAIL-PROVIDER` (§20) |
| WhatsApp opt-in / phone verification | §20 | `services/notifications.py` | users/driver_profiles phone fields | — | Q34 |
| Driver self-registration | §23 | `services/driver_onboarding.py`, `api/v1/auth.py` + `/apply` | users, driver applications, approval-gated onboarding records | enumeration; credential/work authority before approval | [BUILT W3-04A/B/C] Q13; legal/privacy artifacts remain a live-use gate |
| Approved driver account setup | §23 | `services/driver_account_setup.py`, admin/auth APIs + `/driver-account-setup` | driver_account_setup_tokens, driver_application_access_tokens, invited driver user | plaintext setup tokens; admin-assigned passwords; activation before current approval | [BUILT `0089`] D28/ONB-009; live delivery needs `EXT-EMAIL-PROVIDER` |
| Driver vehicle profile / evidence review | §19/§21/§23 | `services/driver_onboarding.py`, vehicle/KYC/evidence services + driver/admin APIs | vehicles, versioned vehicle evidence, stored_files | self-approval, mutable approved evidence, assignment bypass | [BUILT W3-04B/C] Q26 + proposal Module C; physical/legal evidence remains external |
| Production driver PWA | §23 | existing Next.js driver surface + trip queue/seal/auth | IndexedDB/Web Locks, PWA manifest/service worker | public bearer API; native-only assumptions | D18: W4 pilot client; stays alongside the Android app (D177) |
| Driver mobile app (Android) | §23 | `driver-app/` (Expo/React Native) importing shared `frontend/src/lib` modules; `Caddyfile` `@native_api`; driver-only check in `api/v1/dependencies.py` and `services/auth.py` | encrypted on-phone SQLite queue and Keystore-backed token; no new server tables | driver API contract breaks; copied web code; widening the edge allowlist beyond the §23 table; refresh tokens | D177 / REQ-343: in the pilot, stages 1 to 5 of 5 built |
| New admin/advertiser/driver page | §27 | `frontend/src/app/{role}/` | — | BFF invariant, raw hex | backend feature |
| Polling/live UI | §27.2 | TanStack Query layer | — | WebSockets/SSE | — |

### Feedback button for test versions (REQ-336 / D172 / D173) [BUILT]

`app/{models,schemas,services,api/v1}/project_feedback.py` (table `project_feedback_items`, migration 0123) back a root-layout `FeedbackWidget` and a standalone `/feedback` review page outside the portal shells. Submit is public with optional session identity and reuses the enquiry Redis limiter with its own bucket. Review routes are public with no password or token (D173). Routes are always registered and answer 404 unless `FEEDBACK_ENABLED` is set; production refuses the flag.

## 31. Roadmap — gaps & sequencing

The gap between Part II and Part III at roadmap granularity. **Execution order
and authorization live exclusively in `docs/progress.md`; this section is
context and cannot authorize a wave, package or checklist item.** Waves after F7 assume the
blocking answers have landed.

| Wave | Contents | Depends on |
|------|----------|------------|
| **F7 (done, 2026-07-20)** [BUILT] | Auth hardening (sliding session, `sv`, forced change, rate limiting), backend CI, audit API/UI, rich seed, backups/restore, Sentry hooks. Staging deploy deliberately deferred — research only (`docs/staging-options.md`), awaiting an explicit project-owner go-ahead | — |
| **W0 — review remediation (§35)** *(new, 6 Aug 2026, D13)* | **PKG-01 built-code defects complete.** Cap-day allocation RM1, stationary farming RM2, trip seal + client queue RM3/RM4/RM5, admin correction authority RM6 and integrity mapping RM7 are closed. The specification rows each owning slice must honour (RM8–RM18) remain. Production-PWA and provider-neutral release/recovery foundations are built; physical-device and live-staging validation remain deferred under D23. | D22 supplies the versioned stationary policy; no build prerequisite remains for W0 |
| **W1 — money correctness** | Worker substrate + trip-processing pipeline (§14) **[BUILT]** → immutable payout v2 history plus D18/D22 `payout_v3` base/premium zone and stationary rules (§16.1) **[BUILT]** → fraud review + authoritative holds (§17/RM8) → clean-immediate and flagged-seven-day-SLA release (§16.2) → automated provider submission/reconciliation (§16.3/RM10/RM11). Plus pre-pilot data-infra chores: retention/partitioning and audit backfill | Q4/Q5/Q21/Q22/Q27 confirmed; only the named later live/provider inputs remain gates |
| **W2 — the commercial layer** | Accepted per-campaign custom-quotation terms, VAT-inclusive/itemised billing/invoices/payments, the standard 24-hour production wait and audited expedited-waiver path (§15) → file storage (§19) → approval workflows (§18) → notification channel adapters + triggers (§20) | Product choices confirmed by D18/D20; company/provider/legal artifacts gate live use |
| **W3 — reports and driver operations** | Chosen-period, charted one/all-campaign CSV/PDF reports with Nigeria-day data and clearly labelled estimates (D118), existing governed coverage history, matching and seven-day inactivity handling, and driver self-registration | D115 removes pilot retargeting, audience, export/activation and ROI. Live estimate methodology, legal/privacy and restoration approvals remain external gates. |
| **W4 — production PWA + pilot readiness (D18)** | Harden the installable screen-on driver PWA on real Android/iOS devices (§23) → basic CSV/PDF export where still missing → client-owned pilot deployment (§25) → automated disbursement readiness → onboarding/training with Somto's operations team → Abuja pilot acceptance and post-pilot roadmap. D177 adds the standalone Android driver app with screen-off tracking (§23, REQ-343, five staged changes) | W1–W3; client cloud/domain, provider, permit, legal/privacy and other external launch gates |
| **Phase 2 (post-pilot)** | Push, store review and an iPhone build for the driver app (D177 moved the Android app with background GPS and secure storage into the pilot); edge-AI counting; multi-city optimisation; expanded recurring billing. D115 removes ad-platform activation from the pilot; any later activation requires a separately approved scope and lawful contract. Automated payouts are pilot scope, not Phase 2 | Pilot results and separate approval |

Sequencing rationale: W1 first because D2/D4/D5 change **how money is
computed** — every week built on `payout_v1` deepens the rework; W2 second
because it's what sales/ops need to run real campaigns; W3 third because it
extends reach rather than correctness; W4 integrates the production PWA and
pilot deployment around contracts the earlier waves have proven. RM17 starts
synthetic staging and real-device PWA checks earlier so W4 is hardening, not
first discovery. The worker (§14) leads W1 because every later wave consumes
it.

## 32. Risks, assumptions & client dependencies

| # | Risk / assumption | Mitigation / owner |
|---|-------------------|--------------------|
| R1 | **Hourly pay invites time-farming**, and D18 now pays valid base time outside the premium zone. App-open time alone is never payable: campaign window, exclusions, movement/stationary policy, signal quality and fraud controls still apply. | D22's acceptance-frozen rolling detector is built in `payout_v3`; tune only through a later effective revision after real-route evidence. |
| R2 | **Resolved authority risk:** Somto's Q1–Q34 list is the direct client answer and D20 is the later approved implementation clarification; together they supersede older conflicting defaults/proposal wording. | Affected slices cite D18/D20 and preserve immutable historic formula/data rows. |
| R3 | Redis queue-loss tolerance remains deliberate because Postgres re-derives work; D27/R12 supersede the former fail-open authentication limiter, which now returns a retryable 503 when its Redis authority is unavailable. | §6.3, §12, §14.3.2. |
| R4 | **Prototype promised "live" surfaces**; MVP is polling. Client expectations managed via demo framing. | §14.4; OJ handles comms. |
| R5 | **Single-operator bus factor** (OJ + agents). This doc + SOP + memory files are the mitigation. | Keep doc current (amendment rule). |
| R6 | **NDPR compliance depends on client deliverables** (policy, consent wording, DPO contact — Q31). Retention tech (§24) is ours; the words are theirs. | Flag at every review until landed. |
| R7 | **Vendor accounts remain unprovided** (client cloud/domain, money-in, automated disbursement, messaging, ad platforms, storage/scanning, tiles). | Adapters (P5) keep them swappable; the external register gates only the affected live action. |
| R8 | **Volume math (§24.1) is estimated**, not measured (ping rate assumed ~1/s tracked). Validate against real pilot telemetry in month 1; retune partitioning trigger. | First staging review. |
| R9 | **Resolved (D12, 4 Aug 2026).** Hourly model confirmed: earnings = hourly rate × verified payable hours; proposal Module E's "mileage-based" phrasing is superseded requirement-era wording (mileage/zones/quality are verification + analytics inputs, not rate components). | Closed — decisions-log D12. Residual: OJ aligns the client-facing proposal wording at its next revision (comms, not code). |
| A1 | **Confirmed pilot:** Abuja, 10 vehicles, 5 paying advertisers, three months; success includes Campaign Performance Analysis, offline-to-online targeting and at least 60% target-area coverage. True ROI is included only when advertiser conversion/revenue inputs and an approved reproducible method are present. | Size W4 to these facts; D19/`EXT-PILOT-PERMITS` gates permit evidence and D20/`EXT-REPORT-METHOD` governs the optional ROI path. |
| A2 | Advertiser/admin remain web-only. Pilot drivers use a standalone Android app with screen-off tracking (D177); the web driver app at `/driver` stays for now. There are no iPhone drivers. | D177/Q10, superseding D18's timing; the owner's real-phone check (§23) before real drivers install. |

## 33. Questionnaire routing and remaining external inputs

**Status authority moved again (D18–D20, 14 Aug 2026):** Somto supplied the
direct client answer to all Q1–Q34 and the client then approved the three-point
implementation clarification. These are the newest authority and override
prior adopted defaults and conflicting proposal wording. Part 2 of
`docs/decisions-log.md` records the confirmed interpretation. The table below
is a routing map, not a list of unanswered product questions. Remaining work is
external execution evidence: provider accounts/credentials, registered-company
facts, legal/privacy artifacts, stationary-policy parameters, cloud/domain
action and pilot permit evidence. Historical client-facing artefact:
`docs/Mobility_Working_Decisions_and_Open_Items.docx` (superseded by the
questionnaire). Answers still flow client → `decisions-log.md` (new Part 1
row + Part 2 status flip) → this doc (amendment rule).

The table below remains the routing map from each Q to the section it feeds:

| Q | Topic | Feeds section |
|---|-------|---------------|
| Q1–Q3 | Pricing structure, payment timing, methods | §15 |
| Q4–Q5 | Hourly rate uniformity; payable-hour definition | §16.1 |
| Q6 | Campaign creation & approval flow | §18 |
| Q7–Q8 | Matching model; driver acceptance | §21 |
| Q9 | Mid-flight campaign changes | §18/§15.5 |
| Q10 | Session start/end model | §8.6 (confirm as built) |
| Q11 | Retargeting MVP shape | §22 |
| Q12 | Advertiser results/reporting expectations | §27 (report surfaces) |
| Q13 | Driver joining model | §23 |
| Q14 | Quotes/invoices in-platform? | §15 |
| Q15–Q17 | Activation requirements; one-campaign-per-vehicle; installation evidence | §18/§19/§21 |
| Q18 | Creative upload & approval | §19/§18 |
| Q19–Q20 | Vehicle eligibility; minimum activity | §21 |
| Q21 | Fraud review & flagged earnings | §17 |
| Q22 | Earnings release & corrections | §16.2 |
| Q23 | Owner-drivers only for the pilot | §16.3 (payee abstraction) |
| Q24 | Cancellations/refunds | §15 |
| Q25 | Printing/installation/permits ownership | ops (no code) |
| Q26 | Driver onboarding requirements (KYC, agreement) | §19.3/§23 |
| Q27 | Payout channel for pilot | §16.3 |
| Q28 | VAT & invoice presentation | §15.2 |
| Q29 | Product name & brand | rename sweep (manifest, fonts OK) |
| Q30 | Pilot shape | §2.3/§25 sizing |
| Q31 | Privacy/consent/retention sign-off | §24 |
| Q32 | Cloud/domain/infra ownership | §25 |
| Q33 | Day-to-day operations owner | ops (no code) |
| Q34 | Launch notification channels | §20 |

**Rule:** if a feature touches one of these areas, implement the D18-confirmed
direction and fail closed only on the named missing external artifact (P10).

## 35. Remediation register (independent review, 6 Aug 2026) **[TARGET]**

Cardvert Phase II's operational discovery, current-evidence privacy checks and
readiness reuse do not relax this register. Provider-neutral UI and synthetic
verification do not establish live provider delivery, physical-device/native
acceptance, deployment readiness, physical removal or campaign completion.
Those external gates and the final integrated/report-UI evidence remain explicit
in the active delivery ledger.

Two independent reviews (broad architecture + money-path red team) were run on
the doc packet, then **every code-checkable claim was verified against the
implementation** before acceptance. This register is the authoritative
remediation list: agents fix from here, and each row's gate says when. Origin
IDs (F##/G##/H##) are the reviewers' numbering, kept for traceability. Full
reconciliation, including rejected findings, is decisions-log **D13**.

Legacy slice names are aliases only: S2 ≈ MNY-08A/B/C + MNY-09A; S3 ≈
MNY-03A + MNY-10A/B/C + MNY-11A; S5 ≈ the W2-01A opener. They never authorize
work; only the active package in `docs/progress.md` does. The mapped checklist
items remain mandatory obligations inside that package, not separate cycles.

**Verification status legend:** `CODE-CONFIRMED` = verified against the
implementation. `DESIGN-GAP` = about an unbuilt ([TARGET]) domain, so it is a
specification requirement, not a live defect. `WORSE` = the code is worse than
the reviewer described.

### 35.1 Live defects in built code (fix before real-driver GPS or any release)

| ID | Origin | Status | Defect (verified location) | Required correction | Gate |
|----|--------|--------|---------------------------|---------------------|------|
| **RM1** ✅ **[FIXED 6 Aug 2026]** | G8/F03 | RESOLVED — migration `0015`, `payout_v2` per D14 | **Cross-midnight cap allocation is wrong.** The cap lock and day attribution derive from `trip.started_at` (`services/payouts.py:1460`, key at `:137-141`; day-consumption query filters trips by `started_at`, `:977-978`) and no interval splitting at Lagos midnight exists (`payout_eligibility.py:213-218` slices only on session/ping/window/stay edges). D4 is a **calendar-day** cap, so a 23:59 start charges post-midnight hours to the wrong day and the next day's full cap remains available. | **Done.** `classify_session` now cuts the timeline at every Africa/Lagos midnight and returns `eligible_seconds_by_day`; `calculate_trip_payout_v2` locks every touched day in sorted order (deadlock-free) and caps each day against its own allowance; the allocation persists in `payout_calculations.payable_seconds_by_day` (migration `0015`, backfilled to the old start-day attribution for existing rows). `day_consumed_payable_seconds` now counts trips that *overlap* the day, charging each only its stored day allocation. Recompute-day re-allocates only the day under its lock, preserving each trip's other-day allocations. Fixed inside `payout_v2` per **D14**. Remaining follow-up: mirror the split in the driver-facing cap-progress UI. | Before any earnings release |
| **RM2** ✅ **[FIXED 20 Aug 2026]** | H3 | RESOLVED — D22, `stationary-rd-v1` | **Stationary time was farmable.** The original detector excluded only stays reaching 300 seconds, so repeated stop-4:59/hop cycles remained payable even after the whole-trip grace fix. | **Done for new payout-v3 acceptances.** D22's contiguous 120-second net-displacement detector confirms at ≤25 metres after two adjacent windows, releases after one above-threshold window, resets on trip/GPS gaps, rejects contaminated evidence, and unions with the legacy long-stay path before one shared 240-second grace allocation. Complete terms and marker freeze at acceptance; calculations and corrections persist reason/evidence; driver/admin views explain the result; payout-v1/v2 history and fingerprints stay unchanged. Deterministic congestion, stop-hop, boundary, invalid-evidence, frozen-binding and correction tests plus live synthetic flows pass. Real-route calibration remains optional post-build tuning through a later revision only. | ~~Before pilot launch~~ Closed for build; later real-route calibration remains deferred validation |
| **RM3** ✅ **[FIXED 9 Aug 2026]** | F01 | RESOLVED — migration `0016`, seal protocol (D15) | **No trip-finality protocol, and late data is unrecoverable.** Trip end committed and enqueued the write-once money chain immediately; `TripEndRequest` carried no completeness signal; a post-end batch was rejected 400 outright; the PWA ended trips without checking its buffer. | **Done.** Lifecycle is now `active → ended → sealed` and **sealed is the sole money-chain trigger**: `process_ended_trip` blocks (`trip_not_sealed`) and the sweep selects `status='sealed'`; `get_trip_for_payout` requires sealed (analytics/impressions accept ended|sealed — diagnostics, not money). `/end` carries the client finalization watermark (`client_batch_count`/`client_ping_count`/`client_complete`); the trip fast-seals in the same transaction when the server holds ≥ `client_batch_count` batches, otherwise it seals on the late batch that completes the count (`late_data_complete`) or via the worker seal sweep after ⚙ `TRIP_SEAL_GRACE_SECONDS` (600). Every seal path is a guarded `UPDATE … WHERE status='ended'` (winner-only, audited `trip.sealed`); ingest re-reads the trip `FOR UPDATE` so a batch can never land mid-seal. Ended trips accept late batches (assignment-active gate deliberately skipped; `recorded_at ≤ ended_at +` ⚙ `LOCATION_PING_END_SKEW_SECONDS` (300)); post-seal batches are preserved in `quarantined_ping_batches` (never 400), with audited admin apply/discard — apply inserts the pings, names the affected Lagos days, and **never auto-recomputes money** (recompute-day is the corrective path). Quarantine payloads purge on the §24.2 retention window (`quarantined_batches_purged` evidence rows). **Review-hardened (9 Aug 2026 second pass, independent post-implementation review):** apply is allowed only after the trip's initial payout calculation exists (`QUARANTINE_APPLY_BLOCKED` otherwise) so post-seal evidence can affect money solely through recompute-day regardless of worker timing; a same-version analytics row computed before `sealed_at` is recomputed by the pipeline, never reused for money; `active → ended` is a guarded UPDATE (a losing concurrent end maps to `TRIP_ALREADY_ENDED`, never a constraint 500); apply/discard serialize on the quarantine row (`FOR UPDATE`) with resolution CHECKs (migration `0017`); 0016's backfilled seals gained their `trip.sealed` audit events (0017). | ~~Before real-driver GPS~~ Closed |
| **RM4** ✅ **[FIXED 9 Aug 2026]** | *(new — found in verification)* | RESOLVED — durable queue (D15) | **Ping-batch retries could double-insert.** The client minted a fresh `crypto.randomUUID()` per flush attempt while server dedup is exactly `(trip_session_id, idempotency_key)`. | **Done.** The idempotency key is minted **once at batch-cut time inside a single IndexedDB transaction** and persisted with the batch (`frontend/src/lib/trips/ping-queue.ts`); every retry reuses it verbatim, so a persisted-but-unacknowledged batch dedupes (`duplicate: true`) instead of double-inserting — including replays across the seal boundary, which return the original live ACK. Server-side payload-hash conflict check kept. Terminal rejections (400/409/422) drop the batch (dead-letter) so one poison batch can never jam the queue. Vitest-proven. | ~~Before real-driver GPS~~ Closed |
| **RM5** ✅ **[FIXED 9 Aug 2026]** | *(new — found in verification)* | RESOLVED — durable queue (D15) | **PWA lost unsent pings on reload.** The buffer was an in-memory ref; a reload remounted with an empty buffer and the sequence restarting at 0. | **Done.** Pings persist to IndexedDB **the moment they are recorded** (`pending` store), batches are cut atomically across `[pending, batches, meta]`, the per-trip sequence and cumulative watermark counters (`batchesCut`, `pingsRecorded`) survive reload, and the tracker drains leftovers on mount — into the ended-trip recovery window or server-side quarantine, both ACKed. A Web Locks single-writer guard stops a second tab from double-cutting the same pings. The driver ends an incomplete trip only through an explicit warning, and the end request records `client_complete: false` (RM3's incompleteness marker). **Review-hardened (9 Aug 2026 second pass):** storage and the cross-tab lock now fail CLOSED — no IndexedDB (or a mid-trip write failure) blocks starting/pauses tracking and the end watermark never claims completeness a healthy queue can't vouch for; missing or denied Web Locks disables both tracking and the End action in that tab; stranded previous-session data retries on a 60 s recovery loop and on browser `online`, not once per mount. Component-tested (storage failure, lock absence/denial, watermark honesty, recovery retries). This is now part of the D18 pilot PWA's production baseline. | ~~Before real-driver GPS~~ Closed |
| **RM6** ✅ **[FIXED 20 Aug 2026; HARDENED 21 Aug 2026]** | G1 | RESOLVED — PKG-01 MNY-06A/B/C + PKG02-C1 | **Former defect:** one admin could mutate a rule and recompute historical earnings without immutable terms, a separate approver or value-complete evidence. | **Done.** Migrations `0018`–`0021` add append-only effective-dated revisions, acceptance-time bindings with frozen rates/cap/resolved eligibility and premium/exclusion geometries, and maker-checker correction orders. PKG02-C1 adds one DB clock/shared acceptance-publication lock, freezes nullable accepted campaign windows in `0026`, makes populated financial downgrades fail closed and serializes adjacent-day cross-midnight corrections through stable trip locks. Direct recompute is retired; creator self-approval is rejected below the API, stale projections re-review, positive deltas require their own release time, execution is idempotent, and driver/admin explanations use persisted tier components that reconcile to the authoritative ledger amount. | ~~Before pilot launch~~ Closed |
| **RM7** ✅ **[FIXED 16 Aug 2026]** | H2 (partial) | RESOLVED — PKG-01 FND-07 | **Exclusivity races surface as 500s.** The four exclusivity indexes exist and hold (see D13 rejected list), but their names were absent from `EXPECTED_UNIQUE_CONSTRAINTS` (`db/integrity.py`), so a lost race raised an unhandled `IntegrityError` instead of a clean 409. | **Done.** The four constraint names are registered in the integrity classifier (Postgres constraint-name and SQLite column-tuple paths) and the exact write sites that can enter an exclusivity index domain translate a lost race to the same stable 409 code as its guarding pre-check: assignment create → `DUPLICATE_CAMPAIGN_VEHICLE_ASSIGNMENT`, assignment activate → `ACTIVE_ASSIGNMENT_EXISTS_FOR_VEHICLE`, trip start → `ACTIVE_TRIP_EXISTS_FOR_DRIVER`/`ACTIVE_TRIP_EXISTS_FOR_VEHICLE` (accept/deactivate/cancel cannot enter a new index domain). Any other integrity failure re-raises untouched. Evidence: `tests/test_integrity.py` classifier coverage plus `tests/test_exclusivity_conflicts.py` — pre-check-defeated API lost-race envelopes and PostGIS two-transaction `asyncio.gather` races (one winner, coded 409 loser); no contract change (regenerated `openapi.json` byte-identical). | ~~Before pilot launch~~ Closed |

**D25/R34 hardening (1 Sep 2026) supersedes the RM3–RM5 count/grace details
above for protocol-v2 trips.** Migration `0074` makes the immutable ordered
content manifest and signed receipts authoritative. Only exact reconcile may
seal and unlock money; grace only records an audited marker. Ended uploads must
match precommitted descriptors, including after assignment deactivation. The
encrypted client queue retains signed receipts and reconstructs the same
canonical manifest. Existing v1 history remains readable but cannot originate
new money. D15/D16 lifecycle, quarantine, retention, locking and corrective
money rules remain in force where D25 does not replace them.

### 35.2 Specification requirements for unbuilt domains (fix in the owning slice)

| ID | Origin | Status | Requirement | Owning section / slice |
|----|--------|--------|-------------|------------------------|
| **RM8** ✅ **[FIXED 21 Aug 2026]** | F02/G4 | RESOLVED — MNY-08A/B/C + MNY-03A | One versioned/fingerprinted `fraud_assessments` row distinguishes successful-current clean/flagged results from pending/error/stale attempts. Serialized `open → acknowledged → confirmed \| dismissed`, coherent reviewer evidence, non-terminal dedup and one shared `hold_active` predicate govern every money consumer. Shared/exclusive reconciliation gating closes cross-trip detection-versus-money races; only dismissal removes the hold. Sanitized owner-only reasons/disputes and deduped transactional outcomes expose no internal evidence. The release sweep now consumes the same successful-current assessment plus imported hold contract under the same trip scope, escalates unresolved reviews without auto-release, and posts at most one named-admin post-release reversal. | Done. Concurrency, stale-assessment, exact deadline, retry, downgrade and live synthetic review/reversal evidence pass. | §16.2/§17, MNY-03A |
| **RM9** ⚠ **[PARTIALLY RESOLVED — MNY-09A 21 Aug 2026]** | G2 + F17 | DESIGN-GAP (irreducible); copied-route software control delivered | GPS proves a *driver-controlled phone* moved, never that the *approved branded vehicle* moved. MNY-09A now detects identical-payload and time-shifted cross-trip/account route replay as bounded, reviewable evidence, with same-trip retry and same-driver-repeat guards. This does not prove vehicle/display identity. | **Done in MNY-09A:** indexed/versioned copied-route detection feeding the existing assessment contract, never a second hold predicate. **Remaining:** bind assignment → one device + one vehicle; server-nonce start-of-shift proof-of-display; periodic evidence renewal for high earners; randomized physical spot checks; hold the day on a missed challenge or concurrent session. Native attestation improves signal quality only — never treat it as proof the advertised vehicle moved. | §17/§19/§21, before pilot |
| **RM10** ✅ **[FIXED 23 Aug 2026]** | F05/G3 | RESOLVED — MNY-10A/B/C | Versioned encrypted payees/accounts feed atomic whole-entry reservation with frozen instructions, stable idempotency and maker-checker approval. Verified provider evidence reconciles each line independently; only a successful line marks its ledger row `paid`, partial failure stays retryable, and no batch assertion creates cash finality. Live submission remains disabled until `EXT-DISBURSEMENT-PROVIDER`. | Done. Migration, ciphertext/redaction/RBAC, reservation race/tamper/property, webhook/poll convergence, partial outcome and API/UI evidence pass. | §16.3, MNY-10A/B/C |
| **RM11** ✅ **[FIXED 23 Aug 2026]** | F04 | RESOLVED — MNY-11A | Paid rows remain immutable. Later corrections and confirmed fraud append currency-scoped debt with exact paid-source provenance; deterministic whole-credit allocation clears debt before any residual becomes batchable. Debt, reservation and finality share one driver/currency lock order. | Done. Multi-period/currency/property, paid-fraud, allocation/reservation and forced-overlap finality-versus-confirmation races pass. | §16.2/§16.3, MNY-11A |
| **RM12** | G5/F08 | DESIGN-GAP | Nothing bounds driver liability by confirmed funding: invoice status proves an advertiser price was paid, §15.5 separates spend from driver cost, D4 caps per driver-day but not per campaign, and Q9 expansions apply immediately. Commercial terms are also not effective-dated, so recompute can price past work under never-accepted terms (compounding RM6). | Immutable campaign financial authorization (funded amount, approved subsidy, max driver liability); reserve `rate × cap × covered vehicle-days` at offer/assignment activation; Q9 expansions apply immediately only inside pre-funded headroom, else `pending_funding`; block new sessions past the reserve while honouring hours already validly performed. Add effective-dated snapshots for offers, payout rules, zones, eligibility params, and tax/billing config; each eligible interval resolves the revision then in force. Keep the liability reserve distinct from advertiser budget/spend. | §15/§16.1/§21, **W2 entry** |
| **RM13** | G6, G7/F07, F06 | DESIGN-GAP | Three commercial-lifecycle contracts are missing: (a) **receipt identity** — no canonical external cash-receipt uniqueness, currency/amount match, or reconciled state, so one transfer can fund two obligations; (b) **cancellation** — no `financial_cutoff_at` that ingestion/classification/recompute/release all honour, and no settlement entity; (c) **activation** — campaign/assignment/installation/trip gates are described separately, not as one atomic invariant. | (a) One receipt = one immutable row (unique bank/provider transaction id, amount, currency, payer, evidence) with separate allocation rows; `observed → reconciled → confirmed | reversed`; activation counts only confirmed allocations; a reversal withdraws funding authority at a recorded cutoff. (b) One idempotent cancellation command under a campaign lock setting an immutable cutoff; clip payable intervals at it; append-only settlement revisions with unique external refund reference. (c) One atomic activation service that locks and re-reads every prerequisite and stores an activation snapshot; trip start rechecks campaign + assignment + approved evidence. | §15/§18/§21, **W2** |
| **RM14** | F16 | **REOPENED FOR ANDROID BY D177** (was deferred by D18) | Raised against D11's native-in-MVP promise and deferred when D18 made the screen-on PWA the pilot client. D177 brings the native Android app into the pilot, so background execution, secure credential storage, OS termination and battery-saver behaviour are pilot requirements again. Push, restart after reboot, store review and iPhone stay outside the pilot. | REQ-343 stage 1 builds foreground-service capture, a Keystore-backed token and the encrypted queue on the unchanged D15/D16/D25 contract, with automated proof of the queue, sync and session rules and the shared evidence vectors. Not yet proven: a locked-phone trip of at least 50 minutes on a real device, OEM battery-saver behaviour and a pilot-device check before real drivers install. The §23 PWA proof still applies to the web driver app. | §23; D177; REQ-343 |
| **RM15** | F09/F10/F11 | PARTIAL — W3-00A/B/C build controls delivered; legal approval remains | W3-00A supplies the draft build-only DPIA/ROPA, role, purpose/basis/retention/recipient, processor/region, withdrawal, breach and tabletop controls. W3-00B adds immutable, replay-safe manual DSR evidence across DB, objects, devices, logs, backups and processors; storage verification and the hard 35-day backup age cap fail closed. W3-00C puts one default-deny service boundary on all eight current advertiser/report/heatmap outputs with density/contributor/differencing controls. Thresholds and retention decisions remain synthetic/unapproved, outputs remain personal, named legal approvals/providers remain MISSING, and live use stays false. | Before real GPS or advertiser output, qualified counsel must approve the operating artefacts, owner/bases/notices, live disclosure thresholds, history retention, DSR exceptions and response rules. Production providers/regions must be named and exercised. No distinct-vehicle threshold is described as anonymity. | §22.2/§24, **before real GPS / before heatmap** |
| **RM16** | F12/F14/F15 | PARTIAL — W3 measurement/aggregate controls and W4-02B bounded issuance delivered; live approval remains | W3-00D/E freeze safe claims, proof, source hashes and the conditional-ROI decision; Package 5 supplies governed aggregate/score/disclosure projections. W4-02B freezes that exact positive allowlist into an append-only, worker-issued CSV/PDF pair with deterministic hashes, private stored-file authority and request/worker/download reauthorization. Performance-only bytes contain no ROI wording; synthetic ROI requires the complete frozen `INCLUDE` authority. | Software issuance is built. `EXT-REPORT-METHOD` and `EXT-LEGAL-PRIVACY` still require approved live method/disclosure authority and continue to deny every live request, publication and download. | §22.4/§27, D20, **before first live issued report** |
| **RM17** | F18 | DESIGN-GAP — build foundation delivered; real-world validation deferred by D23 | W4 would otherwise defer the first production-like environment and physical-device PWA proof until the end, leaving no stabilisation runway. Store-review/background-native discovery is no longer a pilot risk. | PKG-01 verifies the provider-neutral edge/API/frontend/PostGIS/Redis/worker topology, release smoke, migrations and recovery contracts with synthetic data, and freezes the PWA ping/auth/seal/capability contract across deterministic desktop/mobile browser profiles. D23 keeps external staging deployment/restore and the representative Android/iPhone route/battery matrix explicitly NOT RUN until access exists; both still gate W4 release/pilot and real GPS. W4 becomes integration, physical validation, hardening, training and pilot, not first system build. Neither lane authorises real-data collection. | §23/§25/§31, D23; build now, physical/external validation before W4 pilot |
| **RM18** | F17 | PARTIAL — W2-02/W2-04 controls delivered; incident programme remains | Managed private files, mandatory scanning, encrypted/versioned KYC identifiers, purpose-scoped audited reads and notification/contact redaction are built. W2-04D stores keyed phone/code evidence, exposes masks, and keeps provider evidence out of audits. The remaining gap is the production custody/provider adoption plus breach workflow, incident contacts/register and tabletop evidence. | Adopt the named production KMS/storage/scanner/phone providers without weakening the built fail-closed ports; complete the breach workflow, contacts, register and tabletop drill. Native secure-store/push-specific controls remain Phase 2. | §12/§19/§20/§23, **before KYC/PWA pilot** |

### 35.3 Live-use and dependent-action gates

These gates block the named **live or financially effective action**, not local
implementation or synthetic verification of the owning remediation slices.
For example, MNY-03A may build and test release scheduling after RM8, but no
real earnings may become available, be exported, or be transferred until the
whole G-money row is closed. W2 may build invoice and activation contracts with
synthetic/placeholding data, but cannot issue a real invoice, recognize
production spend, or activate a real campaign until G-commercial is closed.
The explicit dependencies in `docs/progress.md` still control build order.

| Gate | Blocks | Rows |
|------|--------|------|
| **G-money** | Any real earnings release, export, or transfer; owning slices may implement/test synthetically in dependency order | ~~RM1, RM6, RM8, RM10, RM11~~ fixed; financially effective provider transfer still requires `EXT-DISBURSEMENT-PROVIDER` and `EXT-SETTLEMENT-BANK`; D112 allows one admin with reasons/audit, and D113 uses manual adjustments rather than automatic debt recovery |
| **G-GPS** | Any real-driver tracking, PWA or native | ~~RM2~~ ~~RM3~~ ~~RM4~~ ~~RM5~~ (fixed), RM9, RM15 (privacy artifacts), RM18 |
| **G-commercial** | Real invoice issuance, production spend, or live campaign activation; owning slices may implement/test synthetically | RM12, RM13 |
| **G-advertiser** | Any live advertiser map or issued report | RM15 (disclosure control), RM16; EXT-BASEMAP, EXT-LEGAL-PRIVACY, EXT-PRIVACY-RESTORATION and client approval of the live estimate methodology/labels (EXT-REPORT-METHOD); no ROI or activation gate |
| **G-pilot** | Production pilot | all of the above + RM17 + the D18 production-PWA acceptance replacing RM14's former native gate |

### Development database baseline (D83 / REQ-169) [TARGET ? verification pending]

Owner approval on 13 October 2026 ("squash yes") permits replacing all 105
development revisions with `0106_development_baseline`. This is safe under
AGENTS.md because Cardvert has no live users or customer data. Fresh databases
receive the full current PostgreSQL schema and the disabled automatic-payout
actor plus matching password fingerprint/control row. Monthly ping partitions
remain relative to the database UTC month. Existing disposable databases must
be recreated; the baseline is not a stamp/backfill path for old state.

The pre-squash chain and fresh baseline full `pg_dump --schema-only` outputs
are byte-identical (SHA-256
`5cfe8f76c533f6825a3b5649242974b54766ea0d13f0751fff169db359dfb2ad`).
The separately dumped version data differs only in the revision value.
Current database behavior tests retain immutability, authorization, concurrency,
retention and model-drift checks. Historical per-revision tests are removed.
Bootstrap/seed verification, security/privacy protection review and final full
branch CI are required before this amendment is marked built.

### Scheduled business health (D82 / REQ-164) [TARGET ? verification pending]

The worker scheduler wraps every Cron entry with stable-slug Sentry check-ins
and schedules `sweep_business_health` every five minutes. Service predicates
read durable operational state and aggregate Redis GPS telemetry. Existing
Finance alert uniqueness and active-admin notices provide transactional daily
deduplication; recovery never resolves an operator-owned alert. Trip evidence
adjudication remains terminal and does not generate stale alerts. Email terminal
failure timestamps support the 24-hour window. Redis keys contain only minute
buckets and attempt/rejection counts, expire after one hour, and are written
independently of the evidence transaction; telemetry failure cannot reject GPS.
A failed counter write independently updates the existing daily Finance item
with an identifier-free `counter_incomplete_until` UTC time. Row locking keeps
concurrent failure times monotonic; the sweep treats the window as unavailable
across worker restart, Redis recovery, midnight and manual alert resolution.
The timestamp remains operational alert evidence; Redis counts still expire
within one hour. Simultaneous Redis/database failure can only emit the fixed
failure-signal-unavailable log, since neither shared substrate is writable.

## Client preview process amendments (3 November 2026) [TARGET]

D148 / REQ-274 extends the daily driver earnings read with Payment pending for
released unsent money; held/unchecked and paid states and money authority stay.
D149 / REQ-277 issues newest application access in the review transaction and
uses it only in the email fragment. Stored notifications and in-app paths carry
no token; current application/ownership, revocation and expiry remain mandatory. A terminal approved application waits for its separate account-setup email and offers no invalid continuation action.
D150 / REQ-287 permits demo seeding in staging only with explicit ALLOW_DEMO_SEED;
production/rehearsal and hardened environment requirements remain unchanged.
These amendments are approved implementation scope, pending source verification.

## 34. Doc changelog

- **v1.167 - 4 November 2026 (REQ-303):** Regenerate current-state operation inventory after REQ-295 removed the advertiser cost-summary read in `10e006fb`; 58 advertiser operations on 45 paths. No additional route or schema change.
- **v1.166 — 3 November 2026 (REQ-298, D156):** Refuse email-dependent entry points honestly while the adapter is disabled, preserving company creation, enquiry recording and reviews. Require five minutes of trip runtime before empty GPS counters imply failure. API response reports whether a company invite was sent; controller owns visual recheck.
- **v1.165 — 3 November 2026 (REQ-288/289/291, D154):** Staff money uses short labels and check-specific advice. Raw staff identifiers/JSON leave presentation; per-trip correction review, stored records and payment authority remain. Controller reviews/CI pending.
- **v1.164 — 3 November 2026 (REQ-288/289, D152/153):** Advertiser change screens omit driver-pay details. Earlier-start consent uses plain version-2 wording; refund, funding and API authority remain unchanged. Controller review/CI pending.
- **v1.163 — 3 November 2026 (REQ-288–294, D151):** Plain current product wording; raw driver support presentation removed, Phone check and copied readiness retained. Controller review/CI and physical-phone checks remain pending.
- **v1.162 — 3 November 2026 (REQ-272–287, D148–150):** Record the bounded preview process fixes: payment availability, truthful unsent earnings/settlement and invoice balances, secure direct review-email continuation, quote-reference conflicts, safe report download names, map fallback and durable synthetic seeds. Staging seeding requires explicit opt-in without relaxing hardened configuration. B8, controller judgement under the owner's 3 Nov 2026 mandate, reported to the owner, takes 0–100% to four decimal places using exact decimal strings, including saved display, and confirms positive values below 1% once per save; the six-place stored rate, server checks and calculations stay unchanged. Implementation is local; final seed/rehearsal verification, controller reviews, CI and hosted/device evidence remain incomplete.

- **v1.161 — 2 November 2026 (REQ-266/267):** Fix staff Money presentation before push: separate original earnings credit from current payable amount and enrich sparse blocked-payment alerts through existing linked payout records. The synthetic provider-alert fixture also links its actual reserved payment. Existing eligibility, selection totals, frozen payment amounts, alert deduplication and staff-only access remain. All three §9 baselines move for `ledger_amount`; focused PostgreSQL, rendered Money, preserved R14-B and API-to-React simulation checks pass. Evidence: `issues/testing/req266-267-money-presentation-2026-11-02.md`. Full CI/merge remain pending. No migration, provider call or launch-gate change.

- **v1.160 — 2 November 2026 (REQ-260/262 follow-up `71ebcd01`):** Document the correction-order requirement for a direct zero-money-delta recompute that changes day amounts, and include funded recovery offsets in the driver's displayed paid figure. Implements existing correction/settlement authority; no new decision, API/schema/migration or launch-gate change. Built on integration; full CI and merge pending.

- **v1.159 — 2 November 2026 (D147 / REQ-260/262, money review F3):** Record computed net settlement S = cash paid + offsets funded − offsets received; debt = max(S − W, 0), payable = max(released worth − S, 0). Mistaken recovery is owed back through normal next-payout checks, replacing alert/exclusion and staff positive adjustment. Owner informed 30 October, no objection. Built on integrate/req252-264 (`6d2fc593`); full CI and merge pending. No API/schema/migration or launch-gate change.

- **v1.158 — 30 October 2026 (D146 / REQ-260/262; owner 27/29 October):** Supersede D113's no-future-recovery direction with next-payout recovery of actual overpaid cash. Preserve manual deductions through recompute; rule A fixes worth to `max(recomputed pay − manual deductions, 0)` and debt to `max(cash paid − worth, 0)`, never fines. Final audited recovery offsets settle future credits, including zero-cash settlement without a batch; remaining cash retains existing provider/hold/first-bank authority. Add the offset model/placement and migration `0121` after `0120`; refresh the generated inventory and retain the plain paid/remaining-deduction/net driver display. Built on integrate/req252-264 (`98a86547`); full CI/merge and closure remain pending. No deployment, provider or launch-gate change.

- **v1.157 — 30 October 2026 (D145 / REQ-265):** Clarify D144's parked-dot [TARGET]: evaluate the delayed 15-minute-old position, hide after staying within 200 m for 30 minutes, count movement only from pings with accuracy ≤75 m, and retain every stop under 30 minutes. Audit policy becomes `delayed_in_area_live_dots_v3`. Ending/restarting while parked restarts the clock, a known limitation. Trip/pay are unchanged; the Sol worker's implementation remains in progress on `fix/req265-parked-dot`. Documentation only; no integration, CI, merge or real-use approval claimed.

- **v1.156 — 30 October 2026 (owner decisions, 27–30 October; D137–D144 / REQ-252–259,261,263–265):** Record scoped trip/money locking and retryable contention, stopped-car delayed dots, three-role/demo-login wording, issued-invoice allocation, local/test/staging synthetic issuers, net earnings and plain deduction display, device-change signed evidence, server-attested two-hour auto-end/migration `0120`, current-job conflict messaging and five Money tabs. Refresh the generated current-state inventory. REQ-252–259,261,263,264 are built on `integrate/req252-264` in the package commits recorded in `docs/requests.md`; full CI and merge remain pending, with no request closure, deployment or launch-gate change. D144's 30-minute parked-dot privacy filter is a newly approved [TARGET], being built separately on `fix/req265-parked-dot`, with short traffic stops retained and trip/pay unaffected. REQ-260/262 remain separate work in progress; D113 recovery policy is not superseded by this display record.

- **v1.155 — 26 October 2026 (REQ-251):** Fixes from the live end-to-end test of `55122b9b`. A frozen report's trip cost still needs the calculation's own ledger row when it pays more than zero. A zero-pay calculation posts no `trip_payout` row (`ensure_ledger_entry`), so it now costs nothing plus any corrections posted against its trip, instead of blocking the report with `MEASUREMENT_LEDGER_INCOMPLETE`. The demo seed no longer invents zero-amount ledger rows to work around this. Legacy measurement-result-v2 replay (`historical_measurement.py`) is unchanged; nothing creates new runs there. No other money, privacy or API behaviour changes.

- **v1.154 — 26 October 2026 (D136 / REQ-249):** §9 separates receipt-origin lineage from event-base changed-code/floor authority and documents the explicit measurement-policy projection and helper boundary; §10.3 corrects same-base verification wording. Retains D32/D33/D36/D41 protections. All 96 dedicated pure-Python checker tests, touched-file Ruff and basedpyright pass locally; no baseline refresh, full CI, commit or merge is claimed.

- **v1.153 — 25 October 2026 (D135 / REQ-248, clarified 26 October):** Receipt-only final commits may reuse independently proven equivalent measured-source CI: all noncoverage jobs pass and a sole stale-receipt guard failure is separately qualified by strict same-artifact D33 checks. Retain the raw failed CI verdict. Strict artifacts, runtime/hash/inventory binding, floors/exact nonregression, receipt/deletion review, consolidated review, non-squash merge and post-merge master green remain. Source or verification-input changes require full CI; no workflow or coverage-policy computation changed.

- **v1.152 — 25 October 2026 (D133/D134 / REQ-236–247):** §1.3 records the reviewed integrated recovery boundaries: explicit environment, verified SMTP TLS, bounded privacy-safe API/worker/Uvicorn diagnostics, terminal automatic handling for the exact permanent payment-error allowlist, and exact-lock CI runtime parity. Implementation and criterion verification are in progress; no CI, merge, launch or external-action completion is claimed. D134 records parent-confirmed fixed PostgreSQL/pool/worker bounds after the actual pilot-workload/capacity packet; production load capacity is not claimed. The approved test-quality reconciliation retains baseline/linear-head and real runtime/inventory gates.

- **v1.151 — 24 October 2026 (REQ-231–234 / D130–D132):** Repair migrated photo
  review, quotation revisions, configured invoice issuing, staff impact displays
  and advertiser next steps. Keep invoice history in Billing. Add explicit
  company login invitations using the password-token store, replace earlier
  application access on resend, and send deduplicated weekly/final report-ready
  notices. §1.2 records the authority, privacy and API boundaries; §9 artifacts
  follow the contract changes. Add company creates its company and sends its
  invite atomically; advertiser temporary-password creation is removed, while
  staff-created driver accounts are unchanged.
  Local checks, browser evidence, specialist review and the independent audit
  are recorded separately; this amendment does not authorize external actions.

- **v1.150 — 23 October 2026 (REQ-230):** Reconcile the launch-gate register, five-gate evaluator, binding criteria and preparation validators with D108–D119. Remaining external/deferred states and controller pointers are unchanged. Resolve CI type diagnostics in source; prune only resolved baseline entries. No product behavior or external approval is added.

- **v1.149 — 20 October 2026 (D120–129 / REQ-220–229):** Lane B approved
  background-additions design, white minimal admin, artwork/status/car preview,
  stored https QR with anonymous daily counts, delayed in-area anonymous dots,
  actual-data performance, date timeline/Day X and Account/Billing consolidation.
  [TARGET] implementation and verification pending; Lane A owns v1.148.
- **v1.148 — 20 October 2026 (D108–D119 / REQ-210–219):** Owner-approved pilot simplification and client-selected CSV/PDF reports. §1.1 supersedes conflicting earlier designs; B1/B6 are locally committed; B7 implements §§15–17 trip-net/manual money and late-data simplification with a money checkpoint PASS. B2 removes pilot audiences/ROI while preserving issued files; its privacy checkpoint and focused runtime/contracts pass. B4 implements automatic funded activation after photo approval, production-locked artwork, image/PDF and car-only types, one advertiser role and simplified live statuses; its money/security checkpoints and focused checks pass. B5 fixes 45 existing limits, uses support-number-only phone verification and queued email without receipts; focused security/queue/SMTP/rate/contract checks and security checkpoint PASS. B3 implements chosen-period CSV/PDF reports, the shared WAT series, immutable weekly/final/rerun publication, fixed estimates and date-derived Finished. Focused local checks and all specialist/consolidated reviews PASS; the receipt records inherited global type errors and deferred full CI/merge/launch gates. No external action, progress or REQ-196 change.

- **v1.147 — 20 October 2026 (REQ-208 / D106–D107; extends D105):** Owner-approved pre-push fixes from the read-only Fable review. D107 makes three distinct cars the whole disclosure rule for every governed output (audience policy schema v2, reason `minimum_cars`; trip/day/contributor-share settings removed). A fresh deployment needs no feature switches: Apply and the enquiry form are always on with their rate limits, and the installation-photo rule is code; display-proof windows stay deployment inputs that trips need. A shell command creates the first staff admin. D106 sets the approved-driver set-up link to 24 hours and makes `DRIVER_ACCOUNT_SETUP_PUBLIC_URL` a required release value. Plain recovery emails; staff header reads Terrax Media operations. Speed: one `GET /driver/earnings/days` read (days plus today/this week/total/on hold), company outstanding invoice money on the staff company list, card artwork on the advertiser campaign list, and one cached commercial read per staff campaign hub request. All three API baselines move together. No push, provider or deployment claim.

- **v1.146 — 20 October 2026 (D100/REQ-180/182/184; consumes D103–D105/REQ-193–195 and REQ-197; REQ-196 still needs an answer):** Worker B Phase 2 screen integration and remaining audit fixes, rebased onto Worker A Batch 2 (`3279f48b`). Results screens follow D105's three-car areas and coarse reports; staff budget pages drop the removed external budget-policy gate. D100 is now the screen wording for D103's per-campaign Booked figure (campaign page and list row; ₦0/dash; never summed, so Home has no Booked tile, owner 20 October), replacing D95's display; D104 alert copy; REQ-194 pending cancellation; REQ-195 applicant waiting/changes states. D97 staff cancellation retains the financial engine. No demo-only paths; clean non-demo re-audit gate recorded. Final execution/reviews are pending. No completion, push or live-use claim.

- **v1.145 — 18 October 2026 (D95–D99/REQ-181–186):** Owner directs real implementation of Terrax's white/green brand look and simpler advertiser/driver screens. Single palette, advertiser drawer/tabs/visual campaign overview, recorded budget spending, campaign-local follow-up, frozen driver area names. Admin behaviour and geometry stay. Phase 1 is in progress; D7 request integration, scoped real driver artwork and live spending projection remain Phase 2. No merge, CI or deployment claimed.
- **v1.144 — 19 October 2026 (REQ-188–192 / D90–D94 and REQ-180 additions, Batch 2 verification pending):** Coarse campaign results and protected frozen areas; durable weekly/end reports and staff rerun; default fixed budget policy and controller-delegated prerequisite removal; saved staff enquiries/conversion; 24-hour applicant continuation links; assigned-driver frozen artwork preview; D7 cancellation requests and staff-only whole-campaign cancellation through the existing financial engine, with a per-campaign request read (REQ-194); D103 booked amount on advertiser campaign reads; D104 acceptance raises the budget to the accepted gross (max), notices and pause only beyond the agreed total, pause above 100 %, daily budgets no longer enforced (REQ-193, REQ-196 open); applicant continuation state and reason (REQ-195); D105 three-car-only areas, removing the area reservation that blocked other outputs (REQ-197). Backend/API-client scope; screens belong to Worker B. [Delivery contract and evidence](req180-backend-batch2-delivery.md).

- **v1.144 — 18 October 2026 (REQ-180 Worker A / D89):** Prompt postcommit file/email jobs with sweep recovery; byte-based empty BFF commands; current review/job-offer emails and plain clickable copy; required application city; staff badge/current-job summaries and grouped list counts. D89 replaces entropy syntax with normalized bank test-transfer references. All three API baselines move together. Scoped backend/frontend/native and real scanner/storage/arq verification pass; plan, security, money and consolidated reviews PASS. Worker B must integrate required city into Apply before the combined frontend typecheck is green. [Evidence and exact API contracts](req180-backend-delivery.md). No push, provider or deployment claim.

- **v1.143 — 14 October 2026 (D88/REQ-179):** Owner confirms the pilot is car-only and defers motorcycles until the owner or client raises them again. Supersedes D43(h)'s eligibility permission and reconciles Q19 with current car-only behavior. Docs-only record; vehicle_type plumbing and code are unchanged. Built in `e2fdef5b`; full batch CI 38571889225 PASS.

- **v1.142 — 14 October 2026 (D87/REQ-177):** Independent resumable upload progress for Apply person/vehicle and signed-in renewals, coalesced siblings, exact context/generation fencing and scan-only recovery. Focused 59 tests and integrated driver identity typecheck pass; privacy/security/consolidated reviews and full batch CI 38571889225 PASS. Built in `13171ea6`.

- **v1.141 — 14 October 2026 (D86/REQ-174–176):** Governed materialization producer and fair durable catch-up (0107), worker/reader supersession checks, recognizable Lagos-time planning, exact-run linked-source recommendations in frozen export v3 and deterministic CSV/PDF. Unseeded and fake-storage journeys pass; privacy/consolidated reviews and full batch CI 38571889225 PASS. Built in `9bd21ecb` and `dfa5f1c3`; current-head test correction `7e9f18d8`.

- **v1.140 — 14 October 2026 (D85/REQ-173):** Audited same-reference uncertain checkout recovery, connection-owned serialization across commits, explicit verification and intervening webhook protection. Fake-I/O and separate-session tests pass; money/consolidated reviews and full batch CI 38571889225 PASS. Built in `faa4bb19`.

- **v1.139 — 14 October 2026 (D84/REQ-171):** Bounds both public payment webhook readers and Caddy to 1 MiB before authentication. Declared/chunked oversize and exact original-byte regressions pass; Caddy 2.8.4 configuration validation passes. Security/consolidated reviews and full batch CI 38571889225 PASS. Built in `2428011f`.

- **v1.138 ? 14 October 2026 (D83/REQ-169):** Owner-approved single development database baseline; full PostgreSQL schema parity established, remaining integrated gates pending.
- **v1.137 ? 14 October 2026 (D82/REQ-164):** Scheduled-job check-ins and read-only Finance business-health alerts; verification pending.

- **v1.136 - 14 October 2026 (D81/REQ-162/163):** Domain service packages, localized complexity exceptions, shared campaign ingestion locks and separate money/privacy 85% branch floors. Integrated verification and reviews remain pending.
- **v1.135 ? 13 October 2026 (D80/REQ-161):** Owner-approved development removal of payout v1?v3, evidence v1 and SQLite paths; current v4/v2 and PostgreSQL protection contracts retained. Implementation verification is pending.


W1B local verification is recorded in
[the delivery receipt](../issues/testing/w1b-budget-hosting-evidence-2026-10-05.md).
It does not authorize deployment or close external launch gates.

| Version | Date | Change |
|---------|------|--------|
| v1.168 | 2026-11-09 | REQ-310 / D159: advertiser display-only budget remaining, per-currency Home totals and released complete-day estimated performance. API read removal moves all three §9 baselines. Privacy correction hides every unavailable window total; reporting fixtures use dedicated unbound assignments checked through worker and auto-end. Nigeria-date seed fixtures cover all fourteen complete days regardless of seed hour; the primary campaign starts and ends one day earlier to contain that window without changing its duration or reserved liability. Local implementation; controller owns review/CI. |
| v1.134 | 2026-10-13 | **D79/REQ-160 one-off delivery exception.** Agreement/bank integration may merge after the accepted failed CI's five stale test/schema cases are corrected, affected local tests pass and independent reassessment PASS. No additional full pre-merge CI wait; full evaluation is deferred until after Waves 3/4. D33 checker, receipt and every floor remain unchanged; coverage policy was skipped, not passed. Automatically triggered CI is reported without waiting. Any real app, migration or money defect stops the merge. Evidence: [agreement/bank receipt](../issues/testing/agreement-bank-picker-2026-10-13.md). |
| v1.133 | 2026-10-13 | D77/D78 replaces signed agreement files with versioned in-app acceptance (`0102`) and reuses one searchable Apply/renewal bank catalog/picker with server-authoritative account-name confirmation and unavailable fallback. Legal text remains internally draft (REQ-032); D40b unchanged. Reviewed contract: agreement-bank-picker-2026-10-13; focused verification and specialist/source reviews PASS. Integrated CI failed five stale test/schema cases, corrected under D79/REQ-160; final affected tests (69 executions with overlap, zero skips) and independent correction reassessment PASS under D79. Full CI/source-bound coverage evaluation is deferred until after Waves 3/4; no green coverage claim. |
| v1.132 | 2026-10-13 | **REQ-157 payout recovery locking.** Resolution locks the durable requester before payout rows and revalidates the association, removing the user/batch/audit-FK deadlock without changing payment values or submission/recovery authority. Deterministic PostgreSQL regression and financial/security/consolidated reviews PASS; Built in `31997a67`, with accepted source branch/master CI [38369572447](https://github.com/oluwasolaonigbinde/mobility/actions/runs/38369572447) / [38376171034](https://github.com/oluwasolaonigbinde/mobility/actions/runs/38376171034). |
| v1.131 | 2026-10-12 | **D76/REQ-152 expiry correctness.** Approved-to-expired staff decisions preserve prior server document outcomes, dates and validity in append-only history rather than fabricating a new review. Actual expired-file renewal requires a distinct owned clean upload, retaining exact retries and current approval/trip gates. No schema or migration; regression-first verification and privacy/security/consolidated review PASS. Built in `7f374c39`; accepted integrated master CI [38376171034](https://github.com/oluwasolaonigbinde/mobility/actions/runs/38376171034). |
| v1.130 | 2026-10-10 | D75/REQ-150 approves only mixed thread/greenlet coverage configuration in §10.3. Built in `1b951cc9`; fresh normalized attribution, unchanged 90/80 and exact floors, canonical receipts `3a9f8b64` / `e1716154`, full branch/master CI and final integrated reviews PASS in [the integration receipt](../issues/testing/waves-master-integration-2026-10-12.md). Renumbered at merge from v1.127. |
| v1.129 | 2026-10-07 | D72–D74: partial document renewals, per-document review outcomes, Abuja/Nigerian demo fixtures and touched-test verification without local coverage; REQ-125, REQ-143, REQ-144, REQ-145, REQ-146, REQ-147. Renumbered at merge from v1.126. |
| v1.128 | 2026-10-07 | **W2-D polish implementation (D71, REQ-139–142).** Current-access campaign notification context, edit-bound previews, export-only v2 suppression wording preserving historical integrity, customer money/VAT and earnings/public copy. Local implementation and focused verification are recorded in [the W2-D receipt](../issues/testing/w2d-polish-2026-10-07.md), with required independent review verdicts; no external action or programme reprioritization. Renumbered at merge from v1.125. |
| v1.127 | 2026-10-07 | **W2-C renewals and reverse phone verification (D69/D70, REQ-137, REQ-138).** Profile renews rejected/expired current person/bank and owned vehicle revisions through existing private scanned uploads and encrypted capture. Staff Documents reviews every current revision using audited View. Staff decisions bind the displayed submission ID. Driver issuance alone reveals phone codes; staff records received code and saved sender, with durable limits, one-use expiry, hash-only storage and live configuration/operator/wording gates. Migration 0100 replaces obsolete send evidence. Local implementation verified: 211 backend and 170 frontend cases; 95.0166% changed lines / 82.7089% branches; receipt in `issues/testing/w2c-renewals-phone-2026-10-07.md`. No deployment or merged acceptance. Renumbered at merge from v1.124. |
| v1.126 | 2026-10-06 | **W1-P payouts (D67, REQ-036/040/053; renumbered at merge from v1.116/D59 on 6 Oct 2026).** Terrax bears fees outside Cardvert; full frozen earnings and D43 remain unchanged. §16.3 records dispute serialization, atomic sanitized alert audits, actor-only run subjects, bounded rotating candidate scans (`0099`) and original per-day cash attribution. Correction cash counts in full on every saved v4 trip day; missing/malformed allocations are held with an audited/notified Finance alert. Local evidence is in `issues/testing/w1p-payouts-2026-10-05.md`; combined Wave 1 CI and approved merge into master remain pending (REQ-053 one-time D41 exception). Renumbered at merge from v1.123. |
| v1.125 | 2026-10-05 | **W1B locally verified templates and budget proof (REQ-037/049/117, D44/D68).** Verify all accepted fixed quote lines count once through the existing billing authority and retain evaluation keys. Replace Render/AWS/Mapbox templates with Hetzner S3 and MapTiler; add internal ClamAV, signature persistence/egress and health dependencies; align configurable API workers. Focused delivery evidence in `issues/testing/w1b-budget-hosting-evidence-2026-10-05.md`; templates only, no external gate changes. Renumbered at merge from v1.122. |
| v1.124 | 2026-10-10 | **Owner review corrections (D66, REQ-128–132).** §27.7 refines the idle demo, realistic daily work/payment chronology, latest-payment Home headline and sans labels. Isolated local verification; no change to production money rules or release claim. |
| v1.123 | 2026-10-10 | **Driver presentation redesign (D65, REQ-127).** §27.7 records one next Home action, concise Jobs/live Track, exact daily earnings with successful-payment evidence, Help pay explanation and synthetic settled history. Existing money, eligibility and tracker safety authority remain; local review/verification in progress. No commit, CI or release claimed. |
| v1.122 | 2026-10-08 | **Consolidated portal clarity (D64, REQ-120–REQ-125).** §27.6 records shared controls, distinct driver surfaces, truthful review/billing messages, public enquiry copy and Abuja test seeds. Existing money, access, tracking and provider authority remains. Local verification and independent review are in progress; no commit, CI, merge or deployment claimed. |
| v1.121 | 2026-10-05 | **REQ-108 CI efficiency, local implementation.** §10.3 records trigger, concurrency, shared candidate guard, duration planning, selective scanner, timeout and independent E2E scheduling changes. Timing snapshot imported from six verified green-run artifacts; real after timing and D41 remain pending owner-authorized branch CI after REQ-106 green master/rebase. No image digest, product contract, coverage policy or launch-gate change. |
| v1.120 | 2026-10-06 | **Shared campaign-change waiting labels (D63, REQ-113).** §18 records reuse of the existing staff vocabulary for advertiser pending review/funding, preserving funding and decision authority. Scoped unit and real browser checks must verify the exact request and independent reasoned approval before full CI. |
| v1.119 | 2026-10-05 | **Canonical staff driver-login entry point (D62, REQ-112).** §27.5 records the restored existing fixed-role form beside existing-profile attachment on /admin/drivers/new, preserving self-registration, mandatory password replacement, document approval and activation boundaries. D51's removed shared account route stays deleted. Security review, focused browser verification and full CI remain required. |
| v1.118 | 2026-10-05 | **Canonical UUID phone classification (D61, REQ-111).** §12/§30 replace D60's field-specific exception with one whole-token rule, retaining sensitive-field redaction and phone checks around valid tokens and within broken references. Deterministic payout actor UUIDs reproduce the corrupt audit trail; complete payout and vehicle approval assertions remain unchanged. Privacy/security and money reviews plus full CI remain required; no money commands, seed values or access rules change. |
| v1.117 | 2026-10-05 | **Exact stored-file review UUID preservation (D60, REQ-109).** §12/§30 record the narrow structured-field boundary that prevents phone-shaped UUIDs from corrupting valid approval evidence while retaining all phone/free-text and malformed-reference redaction. Rolling seed regression uses one controlled initial financial clock, then restores the production database clock and verifies existing cancellation evidence is immutable. No seed values, refund policy, product copy or access rules change. Privacy review and full CI remain required. |
| v1.116 | 2026-10-05 | **Expiring lint dependency audit exception (D59, REQ-107).** §10.3/§30 record the exact GHSA-vfj7-8cjw-p6xm waiver, exclusively dev-only eslint-config-next path validation, 2026-11-04 UTC expiry, fail-closed report handling and unchanged checks for every other high/critical advisory. Dependency versions, lint rules, coverage floors and live-use gates are unchanged. Full CI and request closure remain pending. |
| v1.115 | 2026-10-04 | **Owner-approved direct document review (D58, REQ-105; renumbered at merge from v1.114/D57/REQ-091 in `6eb5ab9`).** §19 and §27.5 replace person/bank and vehicle need checkboxes with direct audited View; separate NIN, fixed application/vehicle purpose/reason mappings, timed/leave-page hiding and record isolation remain. Frontend-only local implementation verified by focused tests and browser evidence in `issues/testing/client-polish-2026-10-04.md`; Person/bank and vehicle extension consolidated minimal-change and implemented privacy/security reviews PASS. Owner approved the verified local commit; no API, backend, launch-gate or merge claim. |
| v1.114 | 2026-10-02 | **Development installation configuration (D57, REQ-094).** Configure temporary preview trip limits, retaining unset code defaults and production/staging numeric templates and the unanswered REQ-039 client input. |
| v1.113 | 2026-10-02 | **Development access (D56, REQ-072/089).** Remove legal display/collection/issuance switches and dynamic advertiser reports; retain immutable results, tenant/aggregation/export boundaries and query recording, and register real-user legal/privacy plus differencing restoration as an unresolved launch obligation. |
| v1.112 | 2026-10-02 | **Admin follow-up locally verified (D55, REQ-077–086).** Bounded staff list options, streamed request-local badges, drawer-only trip context, truthful driver/pay status and guarded recorded operational-pause Resume. §27.5 records pause provenance and access boundaries; API baselines and denial coverage move together. Local evidence: issues/testing/l2-1-followup-2026-10-02.md; no launch or CI/D33 claim. |
| v1.111 | 2026-10-02 | **Unread notification inbox (D54, REQ-075).** The shared notification feed excludes read rows before totals/pagination; read/read-all removes notices after refetch. Stored records, recipient isolation, email preferences and the accessible close control remain. Focused regression coverage verifies unread paging, clear-all, later arrivals and failed-mutation retry. Local implementation; no release claim. |
| v1.108 | 2026-10-01 | **Admin portal design in progress (D46-D48, REQ-058-REQ-062).** §27.5 and §30 record the two-batch hub/search design and approved company/phone reads. Existing document, money and account authority is retained. D47 narrows company logins and placeholder replacement. D49 records the owner's one-off expedited local 70% coverage target. Additional financial-summary/area reads, final verification and review remain open; this is not a delivery or launch-gate promotion. |
| v1.110 | 2026-10-02 | **Approved staff trip-review reads (D53, REQ-069).** Admin suspicious-trip lists expose actual currently held pending pay without changing command DTOs, financial authority or calculations. The selected-review route read returns only persisted locations for the exact trip, ordered and paged, with staff authorization, private no-store caching and an audit committed before coordinates are returned. Quarantine payloads and advertiser exports remain excluded. §22.2/§27.5 and generated contracts updated; 15 focused PostgreSQL cases and independent money/privacy/security review passed. Admin batches and owner walkthrough remain in progress. |
| v1.109 | 2026-10-02 | **Public conversion (D52, REQ-070).** Consistent enquiry/application/sign-in labels, responsive driver header action, embedded bounded advertiser enquiry and removal of `/landing`. Typed server action, fixed-inbox email-adapter service, default-off enablement and expiring atomic IP/global limits; no account/campaign mutation or live delivery claim. §27/§30 and all three API baselines updated. Local criterion evidence and review status: `issues/testing/marketing-enquiry-2026-10-02.md`. |
| v1.107 | 2026-10-01 | **Lane 1 integration (L2-0 / REQ-054, D45).** Imports `3a2ed93` onto the owner's current `master`: global login failures alert without a global lockout, bounded off-loop password work and normalized-email login serialization, two configurable API workers, sanitized fraud fallback logging, type/complexity and dependency guardrails, shared company profiles, guided application/car selection and fraud pickers, Nigeria-time retargeting dates and the field-test protocol. §6.3/§12, §10 and §23 document the imported controls and capability endpoint. All three §9 artifacts are regenerated. The automatic-payout system-account protection is preserved; the launch-gate programme and live provider switches are unchanged. CI-dependent acceptance remains pending separate owner-authorized push. Active-driver renewals and staff phone verification remain later-stage work. |
| v1.106 | 2026-09-29 | **Real Paystack Test Mode checkout evidence.** A Cardvert-created ₦101 checkout completed through Paystack's successful test-card path. After the local frontend was restored, the saved browser return verified the same Cardvert reference against Paystack; the durable worker processed exactly one confirmed gateway event, created one ₦101 receipt and one allocation, and the Billing UI showed the invoice paid. No real money moved. This proves the hosted-checkout, return verification and local application path; it does not prove public webhook delivery/replay or a transfer. W2-01C therefore remains blocked on those external proofs and production approval. |
| v1.105 | 2026-09-29 | **Paystack failure-boundary review corrections.** Checkout initialization validates all local request facts before provider I/O, then commits the uncertain state before the call, so invalid billing data fails definitively while provider acceptance followed by a local save failure preserves one reference and requires verification rather than resubmission. A terminally applied checkout permits a new exact-balance reference only if reversal or debit later makes the invoice payable. Browser redirects accept only the credential-free standard HTTPS Paystack checkout origin. Payment enqueue failure is recovered from the durable database sweep; the documented transfer event identity and existing query-only submission recovery cover replay and provider-accepted timeouts. Driver DSR inventory counts provider transfer records and both successful and failed processing attempts through the frozen payout line. Demo reseeding recognizes the legacy local billing address before normalizing it, preventing a duplicate advertiser organization after upgrade. Focused regressions pass; external package gates remain unchanged. |
| v1.104 | 2026-09-29 | **Paystack integrated review corrections.** Migration `0098` preserves transfer event kind and permits a confirmed provider receipt whose cash is wholly unallocated after another payment settles the obligation. Provider evidence now binds the advertiser metadata; active/confirmed checkouts block a second reference; partial or full gateway overpayment stays in canonical receipt history with audited unallocated cash; a newer Paystack reversal restores earnings to available; permanent or repeatedly unresolved transfer events stop retrying. Live keys are production-only, the return URL is same-origin and part of the production contract, and the legacy synchronous admin provider webhook is removed so Paystack has one queued callback. API artifacts and privacy inventory move with the change. External package gates remain unchanged. |
| v1.103 | 2026-09-29 | **W2-01C Paystack sandbox wiring, still externally gated.** Migration `0096` adds durable exact-balance checkout intents; advertiser Billing initializes a one-off Paystack checkout and verifies provider evidence before funding. Migration `0097` adds queued transfer-provider events and processing attempts; the unified signed Paystack webhook persists charge and transfer events without money logic in the request. Admin and worker transfer paths use an audited resolver for the exact frozen verified bank-account version. Local test-key balance/reference probes, real ₦100 and ₦101 test checkout initialization, worker startup, focused PostgreSQL/API/frontend checks and migration round trips passed; the ₦101 checkout later completed as recorded in v1.106. Public staging webhook/recovery proof, settlement-bank/OTP decisions and production approval remain external gates; package status is unchanged. |
| v1.102 | 2026-09-29 | **Batch F (REQ-009, REQ-010, REQ-012).** §15.2 records the invoice layout (D42): advertiser and staff invoice pages; quotation lines with quantity and unit price; campaign dates in the accepted quotation; migration `0095` adds RC number, phone, email and bank details to issuer profiles (downgrade refuses once recorded); verified profiles and issuance need every fact plus the accountant's sign-off reference. VAT computation, numbering and immutability are unchanged. §16's introduction and §16.2 are amended for D39/D40 (daily-rate pay and automatic approval, both switched off; frequency open). §25 points to the new Render/AWS templates and their go-live gaps. Two §30 rows; all three §9 baselines moved together (issuer profile create/read). The client guide rewrite (REQ-011) left this batch. |
| v1.101 | 2026-09-28 | **Batch E: in-app complaints and the Customer Service inbox (D39(d), direct-owner pass).** New §20.4 [BUILT]: migration `0094` adds `complaints` and the append-only `complaint_messages`; downgrade refuses while any complaint exists. Five driver routes (`/api/v1/driver/complaints…`), five advertiser routes (`/api/v1/advertiser/complaints…`) and four staff routes (`/api/v1/admin/complaints…`) with owner scoping, identical 404s for foreign and unknown references, row locks, one audit per mutation and idempotent retries. Four notification types (`complaint_received`, `complaint_replied`, `complaint_resolved`, `complaint_assigned`); advertisers also get the preference-governed email; drivers get no manual contact task (a stated §20.2 exception). The audit-subject and DSR registries cover complaints. Driver and advertiser Help screens, the staff Customer Service inbox and "Complaints to answer" in "Waiting for you". §30 row added; all three §9 baselines moved together. v1.100 is reserved for Batch C. |
| v1.100 | 2026-09-28 | **Batch C: automatic payout approval with safeguards (D39(c), D40; direct-owner pass; switched off).** §16.3 records the automatic path, the disabled system actor and its integrity check, the clean-earnings rule, the cross-campaign one-day-rate ceiling, the run limit, the Finance pause switch, alerts, the daily reconciliation view, the lock order and the due-intent exclusion of blocked automatic intents; §30 gains its row. Migration `0093` adds the batch approval mode, runs, controls and alerts and seeds the actor; seven admin endpoints under `/api/v1/admin/payouts/automatic` and an `approval_mode` filter on batch summaries. `PAYOUT_AUTOMATIC_APPROVAL_ENABLED`, `PAYOUT_AUTOMATIC_FREQUENCY` and `PAYOUT_AUTOMATIC_BATCH_LIMIT_NGN` are false/blank in every template. Pay calculation, manual maker-checker rules and the Paystack wiring are unchanged; all three §9 baselines moved together. |
| v1.99 | 2026-09-27 | **Batch D: Paystack payment and transfer adapters (direct-owner pass).** §15.3, §15.4 and §16 record Paystack implementations of the payment and disbursement ports built from the public API documentation and tested only against synthetic recorded fixtures, plus `POST /api/v1/webhooks/paystack` (Cardvert charges recorded and enqueued; every other signed event acknowledged without writes). `PAYSTACK_SECRET_KEY` is blank in every template and keeps both ports disabled. Existing payment and payout routes, the worker and every live-use gate are unchanged; no migration, provider call or account action. All three §9 baselines moved together. |
| v1.98 | 2026-09-27 | **Batch B: `payout_v4` daily-rate engine (D39, direct-owner pass; publishing switched off).** Migration `0092` adds the rate-less v4 rule branch, v4 revision/binding terms with per-formula shape checks and per-day distance/amount on calculations; downgrade refuses with v4 rows. Audited v4 revisions (`POST /api/v1/admin/campaigns/{campaign_id}/payout-v4-revisions`, `GET /api/v1/admin/payout-v4/status`) are refused with 503 until `PAYOUT_V4_PUBLISHING_ENABLED`; offers freeze and acceptance binds the exact values with the `d39-stop-5min-v1` stop rule; the engine prices per-day distance increments under the v2/v3 locks, refuses same-day hourly/daily mixes, and recompute-day, liability, driver offer sentences and the trip breakdown are v4-aware (§16.1). payout_v1–v3 pricing is unchanged; all three §9 baselines moved together. |
| v1.97 | 2026-09-26 | **Batch A: D38 product fixes and client-answered configuration (direct-owner pass, 25 Sep 2026).** D38(a) signed-in copy names Terrax Media for person actions and uses "Nigeria time (WAT)"; D38(b) `/driver/capabilities` is a plain driver Phone check, with the unchanged R14-A probe on the unlinked `?view=support`; D38(c) hashes, run IDs and fingerprints leave advertiser and driver screens (staff screens and downloads keep them); D38(d) `submit_campaign_for_review` refuses a campaign without start/end dates, a positive total budget or a target zone (`CAMPAIGN_INCOMPLETE_FOR_REVIEW`, 409, `details.missing`); D38(e) the admin home is a "Waiting for you" queue grouped by department over existing list endpoints (no new role or API). Budget enforcement gains an optional urgent level between warning and pause (migration `0091`, `urgent_threshold_amount`, state `urgent_threshold`, `BUDGET_URGENT_RATIO` in the complete fail-closed set; two-level evaluation keys unchanged) and budget notices also reach active admins in the app. The client photo policy (front/back/left/right/close-up, driver or admin, 168 h) is in the release templates, and the driver photo policy no longer waits for the separate display-proof windows. Uploads follow a per-purpose policy (identity 10 MB; vehicle documents and photos 20 MB; installation photos 20 MB; artwork 25 MB) replacing the shared 25 MB rule. All three §9 baselines moved together. |
| v1.96 | 2026-09-24 | Client direction reduction: remove former product directions 1, 2, 4–8 and their CSS/font/asset paths; retain former 3, 9, 10, 11 as Directions 1–4. Ivory Ledger is the default and obsolete persisted choices fall back to it. Public marketing styling and live-use gates are unchanged. |
| v1.95 | 2026-09-23 | **Post-theft reconciliation fixes CV-01–CV-17.** D29 moves to BUILT with migration `0090`'s active-membership partial unique index, fail-closed membership consumers and a refusing upgrade for existing conflicts. Lookup-only disbursement claims no longer require historical batch actors to remain active admins, while new submissions still do. Admin evidence verifications accept an optional `verification_type` filter, and advertisers receive notifications for campaign rejection, creative decisions and in-platform quotations (additive enum values; all three §9 baselines moved together). Advertiser draft/rejected campaigns are editable through the existing PATCH, and campaign window inputs are interpreted as Lagos time at creation and edit, matching mid-flight changes. Report cohort costs index the ledger by trip with identical results. No provider call, deployment, live-use gate or product decision changes. |
| v1.94 | 2026-09-16 | **Public-root and design-direction integration.** The reviewed Terrax company landing design becomes Cardvert's public `/` front door with isolated `terrax-*` tokens. Driver conversion enters `/apply`, existing users enter `/login`, and advertiser acquisition remains enquiry-led because public advertiser signup is out of scope. The former `/landing` URL redirects to `/`. Product Directions 10 Dispatch and 11 Ledger join the existing switcher without changing directions 1–9, auth/role homes, APIs or provider/live-use gates. |
| v1.93 | 2026-09-14 | **Additive operator discovery and authority reuse.** Phase II adds safe named queue search, focused application history with current approval-evidence guards, paginated offer selectors and zero-write activation readiness sharing the billing reservation calculation. Scoped measurement discovery distinguishes incomplete/suppressed and current/superseded results while reusing existing issuance. Late-data and contact consumers preserve quarantine decisions, no-money/no-report mutation and D35 consent invalidation. No new money/issuance engine, completion transition, provider, native or deployment claim; final integrated and report-UI verification remain delivery gates. |
| v1.92 | 2026-09-14 | **Provider-neutral payout operations.** P4 adds advisory named credit discovery and exact server selection preview, bounded batch/line/history and campaign money-position reads, maker-bound durable draft/replay recovery, and current-assessment checks under existing reservation locks. Terminal replacements preflight all trips and require a semantically different bank/account destination, not merely a new encrypted version. Explicit bank review sends only a mask to the payout UI; person/payee approval bank reveal checks the current version under replacement locks. Campaign economic ledger totals remain separate from active provider exposure and verified transfer totals across complete replacement chains, including late or duplicate successes. Queued, unknown, submitted and verified paid outcomes remain separate; existing maker/checker/manual-reconciler separation, debt allocation and per-line provider finality remain authoritative. No migration, live provider call, lifecycle completion or live-use gate change. |
| v1.91 | 2026-09-14 | **D28 approved-applicant activation delivered without claiming live email.** Migration `0089` adds digest-only, expiring, single-use and superseding driver setup authority plus onboarding-access invalidation. Active-admin initiation rechecks the approved application, invited driver, current person/payee evidence and reviewed current vehicle under locks; exact concurrent command retries converge. Public completion atomically consumes the authority, invalidates prior onboarding access, activates the invited user and rotates session authority; rejected, expired, superseded, stale and replayed attempts fail closed. Pending/invited drivers remain ineligible for password reset while active drivers use the existing non-enumerating recovery contract. The generic rate-limited onboarding-access renewal exposes the same response for known and unknown identities and queues only to the exact stored pending applicant. Synchronized API/client/native contracts and focused PostgreSQL migration/concurrency tests cover the provider-neutral authority. `EXT-EMAIL-PROVIDER` and configured public action delivery remain live gates; no provider, credential, deployment or live delivery is claimed. |
| v1.90 | 2026-09-14 | **Integrated CI correction.** Provision cold-runner Caddy and ordinary E2E MinIO explicitly; bind each shard to an exact, zero-skip JUnit execution inventory. D33 v3 receipts retain identical-source metadata-only floors and verify later coverage against adopted exact ratios rather than identical hit counts. Campaign-change FK locking follows campaign-terms, organization, campaign order. Disclosure snapshots take the existing exclusive fraud reconciliation gate before parent/contributor locks, preserving privacy and money authority at the cost of global snapshot serialization. Regression and integrated evidence are recorded in the direct-owner continuation: software `932c2f7` is accepted by GitHub run `34789268818`, with 2812 backend tests, 656 frontend tests, R59 and ordinary real-stack E2E passing. External provider/legal/device/deployment gates remain unchanged. |
| v1.89 | 2026-09-09 | **Coverage evidence bound to its producing runtime.** Exact-SHA run `34354263174` passed quality, the complete backend suite and R59, then exposed that the committed Python 3.14-derived coverage receipt cannot govern CI's Python 3.12 LCOV semantics and omitted seven same-commit font modules from its inventory. Backend artifacts now carry hash/SHA/runtime provenance; a reviewed, immutable-artifact-bound one-time v1/v2-to-v3 reconciliation records the complete inventory and CI measurements without changing D32 floors, eligibility, instrumentation or exclusions. Any later runtime mismatch fails closed. Exact-SHA coverage and E2E acceptance remain open. |
| v1.88 | 2026-09-08 | **Owner correction P08 locally demonstrated.** File/access-bound upload retries, approval convergence, existing-campaign creative recovery, ordinary synthetic demo Start authority and durable email failure fairness pass focused red/green checks. Three browser workflows and seed/worker recovery pass. No new schema/public shape or live authority; integrated verification and the reserved final review remain open. |
| v1.87 | 2026-09-08 | **Owner correction P07 locally demonstrated.** Durable End/generation fences, distinct cancellation authority, heading validation and retained signed partial dispositions pass focused backend/frontend checks and three synthetic browser regressions with red/green evidence. No migration or public shape change; physical-device and final integrated review gates remain. |
| v1.86 | 2026-09-08 | **Owner correction P06 locally demonstrated.** Durable payout-worker failure history rotates failed prefixes; route regrouping preserves unresolved holds; ended/unsealed chronological predecessors and the exact accepted start protect payout windows and caps. Versioned measurement runs freeze signed economic ledger facts and terminal-period membership across metrics, reports and privacy, retaining v1 and issued history. Report issuance shares the campaign-terms-before-snapshot lock order with correction writers. Focused PostgreSQL/API/privacy/correction checks, source-mutation red/green and preserved PWA contracts pass; final integrated review and live gates remain open. |
| v1.85 | 2026-09-06 | **Approved correction programme, Macro-Phase A implementation.** D27 admin grants and fresh locked report authority, shared browser mutation/CSP boundaries, durable KYC payload retirement and object-write receipts, guarded migrations, privacy/consent/disclosure history and complete audit subject links, corrected publication lock order, common validation contracts, and signed scoped forward-schema recovery are described in their owning sections. D33 controlled coverage refresh preserves trusted floors and complete inventory. Focused real PostgreSQL/MinIO/browser and deterministic evidence is recorded per canonical ID in progress; aggregate review, measured baseline refresh, accepted previous-image rehearsal and external exact-SHA CI remain pending. |
| v1.84 | 2026-09-05 | **R60/GOV-009 final current-state architecture inventory.** Part II is re-pinned to the accepted pre-R60 integrated commit `163961343754c17702eb4c1032ee5a7b871e2354`. A deterministic generated sentinel now derives 266 OpenAPI operations across 238 paths (265 under `/api/v1`), stable prefix counts, 120 SQLAlchemy mapped tables, the 84-revision Alembic graph from `0001_enable_extensions` to single head `0084_payout_conservation`, and the required driver-onboarding and administrator-DSR routes. Current build-state, frontend entry-point, CI and placement prose is reconciled without rewriting historical design/provenance. R17's changed-code coverage gate and R59's isolated synthetic real-stack journey are recorded as built controls; no product behavior, API/schema/migration baseline, decision, external/live gate or controller state changes. The authoritative remediation arithmetic remains 86 unique FIX candidates in R01–R60 plus 9 DEFER, 12 OWNER DECISION and 8 EXTERNAL INPUT dispositions (115 total); controller-only closure follows independent admission. |
| v1.83 | 2026-09-02 | **AUT-006 administrator elevation reauthentication and global revocation (D27).** Under the existing target-user `FOR UPDATE` authority, active non-admin→admin changes require the acting administrator's current password after the actor is locked and rechecked for active admin role and the presented session version. Password guesses share the fail-closed login buckets; wrong guesses consume their reservation, correct proof refunds it and unavailable limiter storage prevents verification. Success rotates the target `session_version` exactly once and records the existing immutable actor/target audit, invalidating every older bearer, refresh and password-reset capability. Missing/wrong proof, stale/contained actors and disable-first target races fail before mutation or success audit; elevation-first and combined status/role changes serialize and rotate once per real transition. Role no-ops and non-elevation mutations remain unchanged. The existing PATCH body gains one optional write-only proof field; synchronized OpenAPI/type baselines move, with no migration, per-device session model, route or response change. |
| v1.82 | 2026-09-02 | **R14 deployed security and bundled data-plane boundary delivered (SEC-002, TST-004, REL-007 partial).** Caddy now sends a deny-by-default CSP, framing denial and capability-preserving Permissions Policy; forged standard/vendor forwarding identities are discarded and upstreams receive the socket-derived client IP plus generated request ID. Production app creation prewarms the cached password timing equalizer. Release preflight accepts provider-neutral authenticated verified-TLS PostgreSQL/Redis URLs, but explicitly stops managed URLs behind `MANAGED_DATA_RELEASE_ADAPTER_REQUIRED` until a managed release/recovery adapter exists. The bundled Compose adapter requires externally supplied CA/cert/key files, validates chain/SAN/key/mode, materializes keys as 0600 in tmpfs, enforces PostgreSQL TLS with controlled HBA and Redis TLS-only, and uses verified health/smoke probes. Focused wrong-CA/SAN/key/mode tests, disposable real PostGIS/Redis plaintext/auth denial simulations, forged-edge-header capture and a five-case built-image browser matrix covering CSP/PWA capabilities, status-path headers, cross-origin Server Actions and hardened cookies pass. A cold built-edge timing oracle keeps randomized known-wrong/unique-unknown trimmed-mean and p95 ratios within 0.80–1.25 and fails when prewarming is removed; a negative server-only import mutation and built-static-asset scan guard secret separation. No provider, host, secret, deployment, migration or §9 contract baseline moved by this slice. |
| v1.81 | 2026-09-02 | **D30/D31 onboarding decisions synchronized without taking the active migration/contract lane.** New driver applications must fail closed and non-revealing when NIN, normalized phone or payout bank account matches an existing driver; current source checks only email at application creation, stores optional phone without that uniqueness check and receives encrypted NIN/bank data later without cross-driver deterministic uniqueness authority, so D30 remains a privacy-preserving migration/service/API follow-on. Vehicle approval already requires an explicit admin-entered future `valid_until` after required document reads, permits dates beyond document expiry without a 12-month cap, retains date/actor immutably and expires into a new approval requirement, so D31 is no product change. |
| v1.80 | 2026-09-02 | **D28/D29 identity decisions synchronized without taking the active migration/contract lane.** Approved driver evidence no longer implies account activation: an active admin must initiate a short-lived single-use password-setup capability whose completion atomically consumes/supersedes setup and onboarding access, changes the invited user to active and rotates session authority. Advertiser login must have exactly one active organization membership, with no multi-company or newest-membership fallback; platform admins are unaffected. One active admin may perform bank verification and both applicant evidence approvals because immutable per-action actor attribution already satisfies ONB-005. Current-source checks confirm ONB-009 needs new durable setup state/API contracts and AUT-007 needs a database uniqueness invariant plus login/consumer reconciliation, so both remain exact follow-on work behind the active central migration/contract lane; no provider, password, migration, schema or API baseline is invented here. |
| v1.79 | 2026-09-02 | **R12 production throttling and layered readiness (AUT-003, REL-003, ONB-008, REL-007 partial).** Login and password-change reservations fail closed with a stable retryable 503 when Redis/Lua is unavailable or malformed, while successful-login refunds remain non-blocking. Public registration retains its existing per-IP and normalized-identity thresholds, generic responses, fail-closed storage and notify-once audits but removes the shared global availability bucket. Outside local/test, provider-neutral PostgreSQL and Redis URLs require explicit authenticated authorities and TLS without selecting hosts or secrets. `/health/ready` now uses a cancellation-safe single-flight cache and bounded checks for exact migration/PostGIS, Redis script execution, a 30-second worker heartbeat, private storage write/read/checksum/unsigned-denial/delete, exact-clean scanner response and retained trip-signing keys, exposing only `ok`, `unavailable` or `not_configured`. Real local component and one-fault-at-a-time simulations pass; release-preflight/topology completion remains R14. No API baseline, schema, migration, provider, credential or deployment authority moves. |
| v1.78 | 2026-09-02 | **R11 global logout and refresh fencing (AUT-004, D26).** The schema-hidden private BFF logout transport locks and re-reads the authenticated user, rotates `session_version` once and audits `auth.session.revoked` atomically. Refresh now locks the same row and re-decodes the bearer before minting, so refresh-first produces a bearer that logout immediately invalidates while logout-first refuses refresh without refresh evidence. Confirmed revocation clears the current cookie and broadcasts same-origin tracker stop before remote navigation; an already-invalid 401/403 clears only the local cookie, while an outage retains the local session, displays the failure and sends no broadcast. Forced-password users retain a logout control. No migration, per-device session model, public OpenAPI operation, provider or deployment authority is added. |
| v1.77 | 2026-09-02 | **R09 authentication command authority and containment fencing (GOV-007, AUT-001, AUT-002).** Login, password change, bearer issuance and refresh become reusable typed commands in `app/services/auth.py`; routers keep only envelope and transaction mapping and commit audited failures before returning their stable errors. Credential transitions run against the `users` row locked `FOR UPDATE` and reloaded, ordered session-version snapshot → status re-check → password verification, closing the change-password/reset lost update. Every real user-status transition, including reactivation, rotates `session_version` in the same locked transaction, and reset completion re-reads live status under its lock and leaves a refused token unconsumed. No schema, migration, public envelope or OpenAPI change (generated spec byte-identical). |
| v1.76 | 2026-09-01 | **R34/OFF-001 replaces count/grace trip completeness with D25's signed content-bound v2 manifest.** Migration `0074` adds immutable manifest headers/entries, conserved batch facts, signed live/quarantine/manifest receipts, key-version provenance, raw-SQL guards and guarded downgrade while preserving v1 reads and fencing new v1 money. Canonical Python/TypeScript encoding and shared golden vectors bind exact descriptors; the encrypted queue stores receipts, End commits the ordered manifest and reconcile alone seals complete evidence. Undeclared/mutated/reordered/duplicate/under/over-count evidence and grace expiry cannot seal or create money. Dedicated signing readiness fails closed. No physical-device, live-route, deployment or pilot evidence is claimed. |
| v1.75 | 2026-09-01 | **R10 strict bearer claim contract delivered without changing session policy.** Protected bearer routes now share one immutable validated claim shape requiring canonical UUID `sub`, exact integer `exp`/`iat`/`auth_time`/positive `sv`, representable epochs, existing current-time boundaries and `auth_time <= iat < exp`. Missing, null, coercible, malformed, noncanonical, expired, future or misordered claims fail through the existing 401 `INVALID_TOKEN` envelope, including refresh when its second decode crosses expiry. The live FastAPI dependency graph proves every bearer route reaches the central validator; current issuance, 60-minute token lifetime, 12-hour absolute cap, database status/version checks, refresh success, public routes and authorization remain unchanged. |
| v1.74 | 2026-08-28 | **W4-03A provider-neutral release preparation delivered; live gate remains.** Digest-pinned base images plus exact-version/hash-locked Python and npm dependency graphs remove release-host dependency drift. Standalone immutable-image production Compose exposes only the TLS edge and keeps API/frontend/PostGIS/Redis/worker private while preserving Package 1–8 controls; preflight rejects missing/placeholder/weak secrets, unsafe origin/CORS/test/proxy settings, mutable images and revision-label mismatch. Durable ordered release state binds revision/images/config/previous release; first-release bootstrap, authenticated backup retry, forward migration, layered readiness, compatibility canary, smoke and failure-closed traffic are explicit. Writer-quiesced PostGIS plus versioned private objects are authenticated, encrypted and atomically completed; isolated restore verifies completion marker, embedded state, database/object agreement and a known compatible migration revision. Edge/API/worker JSON correlation scrubs structured arguments and private facts. A disposable exact-image PostGIS/Redis/MinIO rehearsal passed migration 0001→0071, first-release retry, readiness, 100-request load, encrypted backup, repeated isolated restore and authenticated recovery through a distinct pre-0071 image while retaining the forward schema. No API/schema/model or §9 baseline moved. `EXT-RELEASE-ENV`, `EXT-STAGING-APPROVAL`, `DV-STAGING-LIVE`, provider alerts/off-host scheduling and previous-release live compatibility remain unrun external gates; W4-03A is not claimed complete. |
| v1.73 | 2026-08-28 | **W4-02B bounded CSV/PDF issuance delivered without opening live or segment export.** Migration `0071` adds durable report jobs, append-only version lineage and immutable artifact links through generated private stored files. Frozen W4-02A performance/conditional-financial/disclosure provenance drives deterministic bounded renderers; replay/concurrency, lease recovery, pair publication, no-overwrite object storage, tamper checks and request/publication/status/download authorization fail closed. Report exports are unreachable through generic file routes, and linked stored-file evidence cannot mutate or delete. Advertiser request/status/download/reissue UI uses same-origin typed contracts and retries a lost response with the exact persisted request identity. Focused PostgreSQL, migration/autogenerate, worker/storage/OpenAPI, real MinIO conditional-write race, 14 report UI/BFF, 99 preserved R14-B, type/lint/format/build, byte-stable §9 regeneration and Poppler-rendered PDF evidence pass. Performance-only artifacts contain no ROI wording; qualified ROI stays synthetic test-only. W4-02A and W4-01 remain unchanged; `EXT-REPORT-METHOD` and `EXT-LEGAL-PRIVACY` still gate live issuance and Q31 segment export remains disabled. |
| v1.72 | 2026-08-28 | **W4-02A governed maps and Campaign Performance Analysis delivered without widening Package 5 authority or live-use claims.** Advertiser report/map surfaces now require one reproducible frozen run/result authority and validate period, formula, method, proof, metric-set, exposure-score and conditional-ROI consistency before rendering. Performance-only output contains no ROI text; qualified ROI appears only with a matching frozen method revision and test-only results remain labelled. Server-filtered ready rankings serialize only safe target names and geometry; suppression, staleness, unavailability, tenant/role denial and map runtime/latency failures show distinct fail-closed states with no geometry. Admin monitoring exposes complete run/formula/source-segment provenance while advertiser metadata remains bounded. The legacy advertiser heatmap action is removed and the default MapLibre style is a provider-neutral local schematic with no network source. Focused red/green frontend, 54-test PostGIS authority, type/lint/format/build and isolated browser performance-only/ROI/unavailable/tenant/role evidence pass. No API/schema/migration baseline moves; raw-route authority and W4-01 PWA behavior are unchanged. `EXT-BASEMAP`, `EXT-REPORT-METHOD` and `EXT-LEGAL-PRIVACY` remain live gates; W4-02B/W4-03A/W4-03B are untouched. |
| v1.71 | 2026-08-28 | **W4-01D completes the provider-neutral Package 7 PWA build boundary.** Campaign history, canonical settlement summaries/ledger and `payout_v3` trip detail now distinguish pending, active-held, released, paid, voided/reversed, adjustment, carried-debt and unavailable states without client money calculation. Public hold reasons, owner-scoped disputes/outcomes and sanitized user-scoped notifications stay behind the existing same-origin session/BFF authority; offline, provider failure, revocation and wrong-role transitions hide current money/review state and block privileged mutation. The service worker returns a non-cacheable `503` explanation and CacheStorage remains static-only. Focused red/green regressions and a production-build Chromium plus iPhone-sized WebKit rehearsal cover history→hold→dispute→outcome, reload, install metadata, cache inspection and session/role boundaries; actual offline navigation is exercised in Chromium because Playwright WebKit's offline toggle errors internally. No API baseline or migration moves. Physical-device install/update, native signing/store/push, live providers, route/battery/SLO, approved staging and pilot execution remain external D18/D23 gates; Package 8/9 are untouched. |
| v1.70 | 2026-08-26 | **W2-01E and W2-04C/D complete the provider-neutral budget, business-notification and verified-contact chain.** Migration `0064` persists approved/test policy identity, advertiser billing-fact evaluations, append-only budget pause/resume authority, non-enumerating one-use recovery evidence, keyed phone/challenge evidence, provider-evidenced challenge work, versioned consent and audited manual contact. Campaign money locks serialize funding/reversal against evaluation and transitions; stable business-event keys reuse the W2-04 outbox and driver contact never claims automated delivery. Real PostgreSQL migration/autogenerate and funding/reset races, focused red/green, the relevant backend aggregate, typed frontend contract, 99 preserved R14-B fixtures and byte-stable §9 regeneration pass. `EXT-BUDGET-POLICY`, `EXT-EMAIL-PROVIDER` and `EXT-PHONE-OPERATOR` remain MISSING; production policy, email, phone sends and provider delivery are not claimed. PKG-04 closes and PKG-05/W3-01C is next. |
| v1.69 | 2026-08-26 | **W3-00E immutable measurement runs and proof manifests delivered without live-report authority.** Migration `0063` adds append-only, fingerprinted campaign/period runs and restrictive proof bindings to exact assignments, activation events, approved installation evidence and creatives. Frozen analytics/impression/payout sources deterministically reproduce measured movement, modelled potential contacts, driver campaign cost and the performance-only/conditional-ROI decision; changed inputs create an immutable reissue lineage while actor/request replay converges and changed reuse conflicts. Campaign Performance Analysis reads the current reproducible frozen report snapshot. Local/test ROI requires complete explicitly synthetic inputs/method; production issuance defaults disabled and an approved configured method reference is additionally required. Focused measurement/methodology/disclosure, real PostgreSQL populated migration/immutability, OpenAPI drift and Ruff checks pass. `EXT-REPORT-METHOD` and privacy live-use approvals remain MISSING; no live report, client data or ROI claim is asserted. |
| v1.68 | 2026-08-26 | **W3-00B synthetic end-to-end retention and manual DSR delivered.** Migration `0062` adds immutable, lifecycle-guarded request cases and append-only per-location evidence for database, private objects, device queue, logs, backups and processors. Active-admin access, identity verification, exact-retry convergence, changed-retry conflict, subject-scoped class inventory, real private-object stat verification, all-location completion and blank-by-default approved-exception configuration fail closed. Database/object erasure cannot be claimed while inventory remains; money/audit facts are preserved. Backup tooling now enforces both newest-14 and hard 1–35-day age bounds. The manual runbook covers access/rectification/erasure without a self-service portal. `EXT-LEGAL-PRIVACY` and every production provider/region/response/exception decision remain MISSING; no live DSR or deletion is claimed. |
| v1.67 | 2026-08-26 | **W2-04B provider-neutral advertiser email delivery completed without inventing a live provider.** Migration `0061` adds bounded crash-recoverable claims, retry timing and immutable signed terminal receipts to the shared notification outbox. Active membership, organization state and the default-on organization preference are rechecked before dispatch; typed code templates and one stable idempotency key drive the SMTP port/local Mailpit adapter. Canonical HMAC receipt replay converges while invalid, changed, unknown and contradictory events fail closed. Focused delivery/concurrency/preference/migration/contract checks, preserved R14-B fixtures, red/green preference evidence and a real local SMTP plus signed-receipt flow pass. All §9 artifacts move together; `EXT-EMAIL-PROVIDER` remains MISSING and no production sender, provider or live delivery is claimed. W2-04C/D remain transitively blocked by W2-01E, so W3-00B is the next runnable checkpoint. |
| v1.66 | 2026-08-26 | **W2-03G recurring proof renewal and physical spot-check evidence delivered over the existing display-proof and fraud-hold authorities.** Migration `0060` adds assignment/trip-bound verification work and extends governed fraud types without creating another money hold. Explicit high-earner policy values have no production defaults; exact worker/admin retries, concurrent sessions, challenge deadlines, fresh-proof satisfaction and false-positive dismissal serialize through existing campaign/driver/trip locks. Driver/admin surfaces expose due work and physical results while explicitly rejecting any GPS-as-branding-proof claim. Focused PostgreSQL race/migration/API/audit/contract checks, red/green deadline evidence, configuration checks, synchronized byte-stable §9 contracts, frontend tests/type/lint/build and an isolated synthetic ops browser journey pass. `EXT-EVIDENCE-POLICY` remains a live-use gate; no physical inspection, live GPS, earning, provider, staging or pilot evidence is claimed; W2-04B is next. |
| v1.65 | 2026-08-26 | **W2-03F immutable campaign cancellation cutoff and settlement delivered over the existing refund and activation authorities.** Migration `0059` adds one append-only cancellation/settlement snapshot and terminal liability release. The shared campaign lock serializes new work, tracking, analytics and payout-v2/v3/day recompute; post-cutoff pings remain evidence but never earn, exact retry converges, and standard/waived-start/credit outcomes reuse W2-01D without inventing a provider transfer. Focused PostgreSQL race/migration/money/trip checks, red/green cutoff evidence, synchronized byte-stable §9 contracts, advertiser UI tests/build and an isolated synthetic browser journey pass. No refund transfer, live funding, route, earning or pilot evidence is claimed; W2-03G is next. |
| v1.64 | 2026-08-26 | **W2-03E governed mid-flight campaign changes delivered without rewriting accepted terms.** Migration `0058` adds immutable request/impact/retry evidence and append-only effective revisions. Expansions serialize on the shared campaign authority and apply only inside total funded headroom; insufficient funding waits for an exact reasoned retry. Reductions, removals and every date change require admin reason, retroactive/stale/changed retries fail closed, accepted assignment bindings remain unchanged, and interval reads resolve the revision then in force. Advertiser/admin UI and reasoned assignment removal move with synchronized §9 contracts. Focused PostgreSQL concurrency, liability, tenant, migration, audit, API and frontend/native-contract checks plus an isolated synthetic browser journey pass; no live funding, approval, campaign change, route, earning or pilot evidence is claimed. W2-03F is next. |
| v1.63 | 2026-08-26 | **W2-03D atomic assignment activation delivered over the completed commercial, review and evidence authorities.** The admin command now serializes on the shared campaign authority and stable assignment/driver/vehicle rows, rechecks the exact approved campaign/creative/offer/binding, funded reserve, current production/new-work authority, evidence and vehicle exclusivity, then atomically records active state, timestamp, audit and a canonical digest-bound snapshot in the existing append-only activation event. Exact active retries recheck and converge; trip start requires the immutable snapshot plus current financial authority and proof. The prior all-gates 409 placeholder was observed red, a real synthetic admin→driver trip flow passes, and PostgreSQL proves activation-before-reversal chronology followed by fail-closed new work. No migration or §9 shape changed, and no live funding, production, approval, route, earning or pilot evidence is claimed; W2-03E is next. |
| v1.62 | 2026-08-26 | **W2-03C assignment-bound installation evidence and start-of-shift display proof delivered without inventing production policy.** Migration `0057` adds immutable evidence revisions/photos, serialized admin review/expiry, digest-only one-use challenges, immutable fresh proofs and an exact proof FK on trip sessions while extending the shared subject-scoped scanned-file authority. Submission and approval recheck configured views, assignment/vehicle/driver/device identity and exact clean images; changed retry, cross-driver file, stale evidence, pre-challenge photo, device mismatch and nonce replay fail closed. Driver capture/proof surfaces and the combined admin queue use same-origin BFFs and audited purpose-scoped reads. Real PostgreSQL proves concurrent nonce single-winner behavior and populated migration/append-only controls; focused backend, frontend, contract, type/lint/build checks pass. Production uploader/views/renewal/proof values remain `EXT-EVIDENCE-POLICY` MISSING; W2-03D still owns atomic activation and W2-03G recurring challenges/spot checks, with no physical-device, real-route, launch, earning or pilot claim. |
| v1.61 | 2026-08-26 | **W2-03B managed-creative review gate delivered over the existing private upload/scanner foundation.** Migration `0056` adds governed pending/approved/rejected states plus append-only exact-submission snapshots while retaining legacy `ready` only for compatibility. Advertiser writes cannot self-approve, pending/approved definitions freeze, rejected definitions can be corrected and resubmitted, and admin approve/reject decisions serialize under stable locks with reasoned audit and tenant-safe history. Approval rechecks the exact clean managed file. Offer creation and activation now require `approved`, so legacy `ready`, rejected, replaced or unsafe assets fail closed. The combined admin approvals page and advertiser detail surface expose the flow. Focused API/service/assignment/audit checks, a real PostgreSQL opposite-decision race, populated migration round trips, synchronized §9 contracts and frontend tests/type/lint/build pass. Production storage/scanner/KMS inputs remain MISSING, installation evidence/atomic activation remain W2-03C/D, and no live approval, launch, device, route or pilot evidence is claimed. |
| v1.60 | 2026-08-26 | **W2-02E file/KYC lifecycle and incident operations delivered without inventing a legal retention period or production provider.** Terminal rejected/expired KYC and vehicle-evidence submissions are selected by an optional approved retention setting, planned through a dry-run-first active-admin API, and purged under one PostgreSQL advisory lock. Document links are removed before an unreferenced private object and its intent; shared campaign/KYC files survive, storage failure rolls database deletion back, and each submission/file/run is redacted and audited. The scheduled worker remains visibly disabled while `FILE_KYC_RETENTION_DAYS` is absent. Scanner, storage and key-custody outages remain fail closed, with bounded recovery guidance in the operations runbook. Session refresh, driver profile update and assignment accept/decline/deactivate close the five registered audit gaps without retry amplification. Focused API/service/worker/audit/contract checks and a real PostgreSQL concurrent-purge proof pass. `EXT-LEGAL-PRIVACY`, `EXT-STORAGE-PROVIDER`, `EXT-MALWARE-SCANNER` and `EXT-KMS-CUSTODY` remain MISSING; no live retention, provider, identity or pilot validation is claimed. |
| v1.59 | 2026-08-26 | **W2-02D protected KYC/key-custody foundation delivered without production-custodian or approval authority.** Migration `0055` extends the one stored-file model with strict organization/driver scope and adds versioned driver-KYC/vehicle-evidence records. Clean subject-owned documents and the same-driver verified bank version bind under stable locks; NIN reuses D17's ciphertext/AAD schema, stays masked outside an active-admin purpose-audited reveal, and supports append-only DEK rewrap whose data ciphertext remains unchanged. The application crypto port is unchanged while an adapter-private custody backend permits local keyrings now and a later production KMS/vault without schema drift. Exact retries converge; cross-driver, uncleared, tampered and unavailable-custody paths fail closed. Focused tests, explicit scan-gate red/green evidence, real PostgreSQL migration/concurrency proofs, synchronized §9 contracts, frontend type/lint/build and a real isolated MinIO→ClamAV→encrypted-KYC flow pass. `EXT-KMS-CUSTODY` remains MISSING; W3-04B/C still own approval and work eligibility, and no live identity/provider/pilot validation is claimed. |
| v1.58 | 2026-08-26 | **W2-02C managed advertiser creative upload delivered without claiming creative approval or live storage/scanner authority.** Migration `0054` preserves legacy URL rows while adding one unique restrictive stored-file binding for new creatives and refusing downgrade when managed links are populated. New writes lock and tenant-check a purpose-matched clean file, derive MIME/checksum, converge identical retries, conflict on changed reuse, reject advertiser `ready` claims and keep arbitrary URLs out of the write contract. The browser hashes locally, obtains the exact private POST through its session BFF, uploads directly, confirms and polls the fail-closed scan with actionable retry/error state before the server action submits only a cleared file ID. Creative reads label managed versus legacy sources, and offer construction independently rejects legacy or non-clean authority. Focused backend/API/migration/offer/frontend BFF/schema/action/upload tests and synchronized §9 contracts pass; production storage/scanner gates remain MISSING and W2-03B still owns admin creative approval. |
| v1.57 | 2026-08-26 | **W2-02B fail-closed scanning and purpose-scoped private reads delivered without production-scanner authority.** Migration `0053` extends the one stored-file authority with actual MIME, scan attempts/retry timing and terminal clean/infected/rejected/error evidence. A streaming scanner port and local clamd INSTREAM adapter independently recount and magic-sniff bytes; a bounded row-locked worker retries outages and never clears unavailable, missing, spoofed, changed-size or infected content. Only exact clean files receive at-most-60-second GETs under tenant, active-admin and role-purpose checks, with actor/subject/purpose/reason/request audit. Focused protocol/API/service/worker/migration/head/audit/contract controls, an isolated populated PostgreSQL constraint round trip, Ruff, Compose parsing, real local ClamAV benign/EICAR and private MinIO signed-GET/unsigned-denial simulations pass. `EXT-MALWARE-SCANNER` remains MISSING; amd64 emulation is explicit for the official local image on ARM hosts, and no production scanner, credential, live file or provider validation is claimed. |
| v1.56 | 2026-08-26 | **W2-02A private object-storage foundation delivered without production-provider authority.** Migration `0052` adds tenant-owned upload intents and private stored-file records with populated downgrade refusal. One S3-compatible port and local MinIO adapter provide exact condition-bound POSTs, streamed server-side checksum confirmation, idempotent private promotion and abandoned-object lifecycle cleanup; unconfigured/outage paths fail closed before persisting a new intent, public DTOs expose no bucket or managed key, and every confirmation is audited without filenames. Focused API/service/migration/worker/head controls, synchronized §9 artifacts, Ruff, Compose parsing and a real local MinIO POST→verify→promote flow pass, including a 403 unsigned GET. The production provider/account/region remains `EXT-STORAGE-PROVIDER` MISSING; no live upload, external staging, real KYC, device, route or pilot evidence is claimed. |
| v1.55 | 2026-08-26 | **Package 6 offer/activity audit correction adopted onto the completed Package 7 W4-01A/B line.** A newly materialized DB-time offer expiry is committed by only its typed API transaction boundary before conflict, while generic application errors still roll back; accept/decline/cancel and the bounded sweep retain the campaign→assignment order and converge on one terminal event. List services no longer sweep and never expose an overdue row as currently offered beyond the route sweep bound. Activity authority now accepts only the configured current analytics formula and records that identity in evidence. Weekly/inactivity flags can move `opened → recovered → opened` on the same locked identity with event-scoped notices and preserved history. Malformed or failed cursor GET/SET/DELETE operations fail the worker visibly after already committed evaluations remain safely retryable. The reviewed correction adds no migration, public contract, Package 7 product change or external-gate change; W4-01A/B remain DONE and W4-01C remains dependency-blocked. |
| v1.54 | 2026-08-25 | **W4-01B screen-on tracking and durable sync delivered to the dependency-blocked Package 7 frontier.** The client now joins the active drain before End, accepts only complete positive ACK envelopes, preserves stable batches across malformed/lost responses, rejects a watermark after runtime authority loss, and reconciles cancelled/ambiguous End under the writer before resume or release. Seven observed red cases preceded 277 green frontend tests, type/lint/format/build and 14 desktop/mobile browser checks; the P7-K1 focused controller gate passed 107 tests with byte-stable §9 artifacts. The combined independent review found migration-owner availability was treated as non-ownership and §8 retained obsolete working-name/fail-open/buffering text. Tri-state authority now keeps migration fail closed unless exact `404/TRIP_NOT_FOUND` proves non-ownership, rightful-owner recovery conserves sequence/watermark state, §8 matches the built Cardvert behavior, and the final bounded recheck passes. W4-01C remains blocked by W3-04C/W2-03D and their storage/scanner/KMS chain; W4-01D is transitively blocked. No physical-device, native/background, real-GPS, route/battery, staging, pilot, KYC/vehicle, API-contract or Package 8 authority is claimed. |
| v1.53 | 2026-08-25 | **W4-01A production driver PWA foundation and session security delivered without live-use authority.** The Cardvert manifest/service worker, same-origin BFF renewal/revocation/logout, live-held ADR 014 capability state and writer-before-Start reconciliation now fail closed. Driver-bound AES-GCM IndexedDB queue/dead-letter storage upgrades the shipped v1 database in place and serializes in-tab mutations; terminal rejection evidence remains local and forces an incomplete watermark. Six unchanged-code failures preceded the implementation. Focused unit/component, type/lint/format/build, desktop/mobile browser, authenticated live entry-path and byte-stable §9 evidence pass. Independent review found and reproduced the database-continuity and concurrent-mutation data-loss defects; both were corrected with deterministic regressions and rechecked PASS. W4-01B–D remain open; no physical-device, native/background, real-GPS, route/battery, staging, pilot, KYC/vehicle, API-contract or Package 8 authority is claimed. |
| v1.52 | 2026-08-25 | **Package 5 audit corrections adopted onto the Package 6 line without receipt history.** Migration `0051` follows published Package 6 migration `0050`, backfills and partial-index-pins one canonical impression authority per trip/formula, and preserves other density-profile estimates as scenarios. Processing workers, reports, payouts and heatmaps now reject scenario-only or stale authority; full-slice heatmap conservation and transactional active-admin checks close the associated measurement and authorization seams. Truthful notification retry/status handling and Cardvert branding corrections move with their frontend regressions and regenerated §9 contracts. Focused correction checks, the combined backend gate (1,058 passed, 4 skipped), frontend gate (225 tests plus typecheck/lint/build), and isolated migration/seed/live-stack evidence pass. The sole bounded review found one worker predicate gap; its observed red/green regression and adjacent checks pass after correction. No receipt commits, KYC/vehicle/Package 7 authority or external-gate claim is added; Package 6 remains blocked at W3-04B. |
| v1.51 | 2026-08-25 | **W3-04A public driver application delivered without work or identity-approval authority.** Migration `0050` adds one pending-only application linked to an invited driver user and pending profile, with a digest-only high-entropy status reference and populated downgrade refusal. The default-off cohort flag, separate atomic Redis IP/email/global limiter and notify-once audit fail closed; new, duplicate and concurrent same-email requests share one non-enumerating response shape, and known/unknown status reads expose the same pending envelope. The generated credential is unreachable. An active-admin service gate protects a sanitized queue, while public/admin UI routes and both Compose/environment contracts expose the bounded workflow. All §9 artifacts move together. Focused backend/PostgreSQL/real-Redis/migration/autogenerate/pre-production, frontend/R14-B, isolated live apply/status, one backend aggregate with focused correction of 12 stale Package 6 harness expectations, a green frontend aggregate and consolidated Luna review pass. No KYC, payee, vehicle, document, tracking, earnings, live-use, Package 7 or external-gate claim is added; W3-04B/C remain dependency-blocked. |
| v1.50 | 2026-08-25 | **W3-03C verified-hours and inactivity operations delivered without automatic work or money mutation.** Migration `0049` adds dedicated current activity flags and append-only opened/recovered evidence with populated downgrade refusal. A no-default positive weekly-hours setting evaluates the immediately completed UTC week from computed sealed assignment-linked analytics; missing/invalid configuration skips only that rule. The independent exact seven-day database-time rule continues from activation/latest verified activity. A configured-batch rolling cursor reaches the full active-assignment set while per-assignment transactions isolate errors and retain W3-03B campaign→assignment lock compatibility. Stable notices report open/recovery to drivers and the admin assignment surface exposes sanitized review evidence. All §9 artifacts move together and regenerate byte-stably. Focused backend/API/worker/migration, real-PostgreSQL concurrency, frontend/admin-notification, preserved driver/PWA contract fixtures and consolidated Luna review pass after bounded-worker and migration-head corrections. No threshold value, lifecycle/earnings change, external authorization, Package 7 work or unrelated Pro finding is claimed. |
| v1.49 | 2026-08-25 | **W3-03B complete assignment-offer lifecycle delivered with honest activation gating.** Migration `0048` adds explicit expiry, canonical complete offer snapshots and hashes, accepted-binding linkage, coherent timestamps, one terminal-decision event and append-only evidence while preserving legacy hashless rows and blocking destructive downgrade. Driver accept/decline, lazy/worker expiry, admin cancel/activation and trip start share DB time plus a campaign→assignment→eligibility lock order; active-admin checks live inside create/cancel services. Admin activation composes built review/funding/liability/hold gates and then fails closed because approved-creative and installation-evidence authorities remain unavailable in Package 4. All §9 artifacts move together. Focused real-PostgreSQL decision/sweep/producer/transition/trip/migration barriers, fast API tests, append-only demo-seed reruns, frontend lifecycle tests/type/lint/format and a consolidated Luna minimal-change review pass. No external gate, live activation, KYC/work eligibility, activity-floor, Package 7 or unrelated Pro finding is claimed. |
| v1.48 | 2026-08-25 | **W3-03A deterministic matching recommendations delivered on the corrected Package 5 base.** `matching_v1` adds an admin-only, non-persistent cars-only recommender inside the existing assignment service. Current assignment readiness requires an assignable campaign, active driver profile, normalized city, active driver-owned car and no same-campaign non-terminal vehicle assignment. Transparent lexicographic ranking uses vehicle load, driver load, computed-only activity and stable UUID ties; the UI never auto-selects. A typed fingerprint is rechecked under deterministic parent and aggregate-contributor locks before the existing create command, with real-PostgreSQL parent/load/activity interleavings and inherited exclusivity envelopes passing. Context-free manual assignment remains compatible. All three §9 baselines moved together and regenerate byte-stably; focused backend/frontend/R14-B/type/lint/build and isolated admin recommendation→offer evidence pass after consolidated review corrections. No migration, automatic assignment, person/payee/KYC eligibility, provider input or live-use authorization was added. W3-03B–W3-04C remain unstarted; Package 5's external legal, reporting-method and ad-platform gates remain unchanged. |
| v1.47 | 2026-08-25 | **Package 5 Extended Pro correction pass.** Migration `0047`'s active-link PostgreSQL partial unique index is declared in ORM metadata with a SQLite partial predicate and an autogenerate regression. Heatmap disclosure now applies the contributor cap across every serialized ping/trip/distance/impression metric. Source monitoring and admin heatmap service boundaries verify an active admin before domain reads, preserving router checks; governed advertiser output selects the newest active organization membership deterministically after the default-deny live gate. Focused red/green regressions and the impacted Package 5 backend/migration subset pass. No external legal/provider gate is changed and Package 6 remains untouched. |
| v1.46 | 2026-08-25 | **W3-01B governed source/campaign/zone/time linkage delivered behind the privacy gate.** Migration `0047` adds tenant-scoped link projections, append-only create/remove evidence, actor/operation retry authority, parent fingerprints and populated-downgrade refusal. Source → campaign → zone → link ordering, active-tenant/admin service checks, window/ownership compatibility and stale projection semantics preserve concurrency, isolation and immutable history without raw-ping access. Advertiser setup/removal and read-only admin monitoring move with all three §9 baselines. Focused API/RBAC/lifecycle/retry/audit/migration/frontend and PostgreSQL parent-race evidence pass after independent review corrected service-admin and race coverage. `EXT-LEGAL-PRIVACY`, `EXT-REPORT-METHOD` and `EXT-AD-PLATFORM` remain MISSING; no live source use, person-level audience, report issuance, export or activation is authorized. Package 5's remaining checklist items stay dependency-blocked. |
| v1.45 | 2026-08-24 | **W3-01A typed planning-source registry delivered behind the privacy gate.** Migration `0046` adds advertiser-organization projections, append-only create/deactivate evidence and actor/operation-scoped retry authority for exactly five discriminated aggregate-only D11 source shapes. Candidate provenance, explicitly unapproved basis/notice state, expiry and DSR fields move through one closed public contract; identifiers, URLs, uploads, notes and opaque metadata reject. Active-tenant/RBAC checks, DB-time expiry, populated downgrade refusal and PostgreSQL same-key concurrency proof preserve isolation and history. Advertiser management and read-only admin monitoring move with all three §9 baselines. Independent privacy/security review's open response-contract and concurrent-proof findings were corrected and rechecked PASS. `EXT-LEGAL-PRIVACY` remains MISSING; no live ingestion, approved basis, identity, upload, source linkage or raw-ping reader is authorized. |
| v1.44 | 2026-08-24 | **W3-00C central disclosure control delivered; RM15 narrowed, not closed.** Migration `0045`, one service boundary and fail-closed Compose settings cover all eight current advertiser/report/heatmap outputs. Production denies before reads/history unless non-placeholder legal, threshold and retention references exist; report surfaces remain denied pending W3-00E. The sole grandfathered heatmap reader filters fixed/coarse cells by distinct vehicles, trips and days and requested-metric contributor share. Atomic served/suppressed history binds request and result identity, serializes global/organization/campaign overlap and blocks complementary/cross-principal/cross-endpoint/changed-result differencing; a daily DB-time worker purge enforces physical expiry and populated downgrade refuses loss. Focused PostgreSQL threshold, suppression, hierarchical sequential/concurrent, tenant/RBAC, migration/autogenerate and no-read/no-write gate evidence passes. Independent privacy/security/architecture review's parent/child-overlap and no-traffic-retention findings were corrected and rechecked PASS. Thresholds remain synthetic/unapproved, `EXT-LEGAL-PRIVACY` remains MISSING, and no live output or new raw-ping reader is authorized. |
| v1.43 | 2026-08-24 | **W3-00D measurement methodology and claims contract delivered; RM16 narrowed, not closed.** A machine-checkable hierarchy now defines measured operational facts, modelled potential contacts, synthetic-only target-area coverage, driver campaign cost and conditional true ROI with units, provenance/vintage, missing-data and uncertainty rules. Current advertiser copy uses Campaign Performance Analysis and safe modelled-contact/model-diagnostic language. Performance-only and explicitly test-only ROI goldens prove omission and gate arithmetic without supplying approval. Production ROI and live issuance remain disabled; `EXT-REPORT-METHOD` remains MISSING. Four focused contract/copy tests, frontend typecheck, 210 frontend tests, formatting/diff checks and independent measurement/legal/commercial review pass after the model-confidence disclaimer was made explicit. W3-00E run/proof manifests and W3-01 Module G controls remain outstanding. |
| v1.42 | 2026-08-24 | **W3-00A privacy operating model delivered as synthetic build control; RM15 narrowed, not closed.** A machine-checkable nine-purpose DPIA/ROPA register and operator guide now record organizational controller/processor roles, candidate bases explicitly marked unapproved, retention dispositions, recipients, processor/region gaps, notice/withdrawal and breach responsibilities. A deterministic withdrawal/raw-route-breach tabletop stops at legal, Package 4 and W3-00B gates. `live_use_authorized=false`; every named owner, wording, legal basis, retention/DSR decision, provider, region and notification rule remains MISSING. Focused privacy/control tests, progress validation, JSON/style/diff checks and independent privacy review pass after removing staff from raw-location recipients. No real person/data, legal approval, DSR execution, provider or live-use claim. |
| v1.41 | 2026-08-24 | **W2-04A shared notification core and role surfaces delivered (D24/Q34).** Migration `0044` upgrades the fraud-notice foundation to a recipient/channel-scoped outbox with canonical retry fingerprints, unique provider receipt identity, immutable evidence, delivery/read state and lossless legacy backfill; one advertiser-organization preference defaults transactional email on, permits audited manager changes and never suppresses in-app. Typed current-user APIs and same-origin BFF routes provide sanitized list/unread/read operations. One root TanStack Query provider mounts the shared visible-only polled centre in admin, advertiser and driver shells. All three §9 baselines move together. Focused backend/PostgreSQL migration, concurrency, RBAC, audit, OpenAPI, frontend, preserved R14-B and desktop/mobile three-role synthetic evidence plus consolidated independent review pass. Email/provider delivery, driver WhatsApp/SMS, push, external/live-provider, physical-device, staging, pilot and user-feedback validation remain unclaimed. |
| v1.40 | 2026-08-24 | **W2-03A governed campaign review delivered and rebased after the corrected Package 3 migration head.** Dedicated row-locked submission, approval, reasoned rejection and resubmission transitions bind immutable canonical snapshots and SHA-256 digests in append-only review history; generic create/update cannot enter review or production states, reviewed fields freeze, and approval itself cannot schedule or activate. Tenant-scoped advertiser history and the typed admin approvals queue expose the same evidence. Migration `0043` descends from corrected Package 3 revision `0042`, and all three §9 baselines move together. Focused SQLite/PostgreSQL lifecycle, RBAC, audit, race, migration, corrected commercial-authority seam and contract checks; 18 focused frontend tests; 55 preserved R14-B fixtures; type/lint; and an isolated desktop/mobile submit→approve→history journey pass. No external provider, scheduling, activation, physical-device, real-route, staging, pilot or user-feedback validation is claimed. |
| v1.39 | 2026-08-24 | **PKG-03 money-authority correction.** Receipt reversal/refund and production/activation/trip start now share a deadlock-safe receipt-then-campaign lock order and database chronology; refund conservation is allocation-scoped plus receipt-wide; accepted terms and campaign currency serialize and remain equal. Additive migration `0041` gives invoice corrections immutable caller retry identity and a canonical payload fingerprint with populated legacy backfill, restored append-only trigger and fail-closed downgrade. Additive migration `0042` scopes invoice numbering by full rendered prefix/year and backfills above immutable issued suffixes without rewriting invoices. The synchronized §9 artifacts expose correction references. Focused PostgreSQL barriers, retry/refund/currency/sequence and populated-migration tests, frontend lint/type/unit/build, aggregate compatibility correction, and isolated desktop/mobile billing evidence pass. Live provider and budget-policy gates remain unchanged. |
| v1.38 | 2026-08-24 | **PKG-02 correction reconciliation.** A due reversal now enters debt authority in the same release transaction after status flush and before audit/commit, in stable driver/currency/entry order; an active reservation rolls back the entire release. Because migration `0031` has not reached a non-disposable environment, its upgrade now idempotently backfills all eligible available reversals into driver/currency debt accounts and obligations, links any same-trip paid non-reversal provenance, conserves account totals, and refuses unsafe active reservations or populated downgrades. Economic/provenance projections retain non-voided sources, subtract reversals and give `debt_remainder` zero economic value; settlement projections separately expose released credit, paid cash, debt and `max(released − debt, 0)` batch-payable value. Driver API/dashboard/earnings surfaces and all three §9 baselines moved together. Evidence: focused PostgreSQL release/reservation race, debt/residual and populated migration tests; frontend 191 tests/type/lint/build; backend aggregate 793 pass/3 skip followed by 41-pass recheck of the only 13 documentation-contract fixture failures; independent clean-context minimal-change review PASS. No live provider or real-world validation is claimed. |
| v1.37 | 2026-08-23 | **PKG-02 money integrity and payout operations closed; RM10/RM11 resolved.** Migrations `0028`–`0031` add encrypted append-only driver payee/account versions, atomic whole-entry payout reservation with frozen instructions and maker-checker approval, verified line-level provider reconciliation before immutable paid finality, and currency-scoped carry-forward debt with paid-source provenance. Live adapters remain fail-closed behind `EXT-DISBURSEMENT-PROVIDER`. The controlled §9 baselines moved once. Aggregate Package 2 evidence covers 541 backend passes plus one intentional skip across the non-repeated integration partitions, 187 frontend tests, type/lint/build, migration/autogenerate, crypto, property, concurrency and synthetic end-to-end flows. The consolidated review's lock-order and paid-state findings were corrected once and rechecked RESOLVED; the forced-overlap provider-finality/confirmed-fraud race preserves paid history and creates exactly one obligation. No live provider, physical-device, real-route, external-staging, pilot or user-feedback validation is claimed. |
| v1.36 | 2026-08-21 | **MNY-03A clean release and flagged-review SLA delivered; RM8 closed.** Migration `0027` adds persisted one-time escalation evidence and unique fraud-flag-linked reversal provenance. A starvation-safe DB-derived sweep uses the existing trip scope, post-wait DB clock, exact successful-current assessment and imported hold predicate before stable `pending → available` transitions; dismissal requires reassessment. Open/acknowledged reviews escalate at the configurable deadline without auto-release. Named confirmation after release posts one positive subtract-by-type available reversal, while retry/multiple flags cannot over-reverse. The typed admin queue shows deadlines, escalation history and reversal consequences; all three §9 artifacts moved together. Evidence: focused PostgreSQL currentness/time/concurrency/migration tests, worker/API/UI and contract checks, live synthetic desktop/mobile recommendation plus named one-reversal confirmation, and one money/concurrency correction round rechecked RESOLVED. No physical-device, real-route, external-staging, pilot or user-feedback validation is claimed. |
| v1.35 | 2026-08-21 | **PKG02-C1 financial-authority hardening delivered.** Migration `0026` freezes nullable campaign payment windows on new payout-v3 bindings; legacy provenance fails closed. Assignment acceptance and payout-rule publication share a campaign transaction lock and PostgreSQL wall clock. Calculation, staleness, correction fingerprints and persisted money metadata use frozen windows, while v2 retains live-window sensitivity. Populated downgrades `0018`–`0021`/authoritative `0026` fail closed. Adjacent-day correction projection locks overlapping trips in stable UUID order before day-cap locks, then allocates chronologically. Focused migration, clock/window, nullable-metadata and opposing-order cross-midnight race evidence passed; one money/concurrency review's two medium findings were corrected once and rechecked RESOLVED. No API or external/live contract changed. |
| v1.34 | 2026-08-21 | **MNY-08C driver reasons, disputes and in-app outcomes delivered.** Migration `0025` adds owner-only one-per-flag disputes and typed transactional notices. Sanitized projections keep detector evidence, matched identities and internal review notes private; exact retries converge; confirmed/dismissed outcomes remain visible; replies remain separate from review notes; disputed flag provenance survives reconciliation. Corrected earnings explanations source the eligible/excluded pair from the same newest authoritative recompute and do not fall through on malformed newest provenance. Evidence: focused PostgreSQL privacy/idempotency/atomicity/concurrency tests, 25 focused frontend tests, type/lint, synchronized §9 artifacts, two-profile desktop/mobile live dispute→reply→reload, and privacy/security recheck RESOLVED after one combined correction round. No physical-device, route, staging, pilot or user-feedback validation is claimed. |
| v1.33 | 2026-08-21 | **MNY-08B serialized review and authoritative holds delivered; RM8 narrowed to release.** Migration `0024` adds coherent reviewer/time/note evidence, terminal `confirmed`, and non-terminal trip/type dedup for the exact `open → acknowledged → confirmed \| dismissed` graph. One shared predicate holds open, acknowledged and confirmed flags across impression, payout and later release consumers; only dismissal releases, and the payout-v1 floor cannot restore held pay. A shared/exclusive PostgreSQL reconciliation gate plus sorted affected-trip/fingerprint/row locks closes cross-trip detection-versus-money races; analytics recomputation enters the same scope before any write, closing the broader admin-versus-worker lock cycle. Exact retries converge, illegal/conflicting transitions fail, and review plus audit is atomic. The typed admin queue now acknowledges/resolves bounded evidence. Evidence: focused SQLite/Postgres suites including detector, money-holder and admin/worker races, migration fail-closed/downgrade and empty-cycle checks, 166 frontend tests, type/lint/build, two-project live seeded Playwright, synchronized §9 artifacts, and independent money/concurrency recheck RESOLVED after one combined correction round. No real-device, route, staging, pilot or user-feedback validation is claimed. |
| v1.32 | 2026-08-21 | **MNY-09A copied-route detection delivered; RM9 partially resolved.** Migration `0023` adds one current detector/config/analytics-bound replay signature per trip with indexed absolute-payload and time-shift-normalized fingerprints. One latest cross-account candidate per normalized group becomes privacy-bounded review evidence; same-trip retries and same-driver repeats alone do not flag. Sorted old/new group locks and DB-bounded reconciliation cover reverse processing, membership departure, scale and concurrent transitions. Failures remain due and no new hold predicate is introduced. Evidence: 165 focused SQLite and 189 focused Postgres tests, property/scale and pipeline coverage, seeded-data downgrade, empty migration cycle, filtered autogenerate-empty, ruff/diff clean, and independent fraud/privacy review RESOLVED after one correction round. The staged public enum movement was integrated with MNY-08B at v1.33. Derived replay hashes are classified as pseudonymous trip-linked location data for RM15 retention/DSR handling. |
| v1.31 | 2026-08-21 | **MNY-08A current fraud assessments delivered; RM8 partially closed.** Migration `0022` adds one versioned/fingerprinted current assessment attempt per sealed trip with explicit pending/clean/flagged/error states and current-flag count/update provenance. The DB-derived worker sweep reselects stale formula, analytics and flag inputs; only successful-current clean/flagged states qualify for the later release contract, while sanitized evaluation errors remain due. Named uniqueness convergence handles simultaneous workers. Evidence: empty migration upgrade and downgrade/re-upgrade at one head; 60 focused Postgres and 118 focused SQLite tests; ruff/diff clean; independent money/concurrency review findings corrected once and rechecked RESOLVED. No public API or §9 baseline change. MNY-08B/MNY-03A still own the serialized hold/release contract. |
| v1.30 | 2026-08-20 | **PKG-01 closed: parked-time payout and build-risk foundations delivered (D22/D23).** `stationary-rd-v1` freezes the reviewed 120-second/25-metre/2-confirm/1-release rule and complete common values for new payout-v3 acceptances, persists classifier/payout/correction evidence and driver/admin explanations, fails closed on unknown markers, and preserves payout-v1/v2 fingerprints. RM2 is closed. Deterministic PostGIS/frontend/build checks and the production-like desktop/mobile browser flow pass; API baselines did not move. R14-A/B and R17-A automated/synthetic build proofs are complete. Representative Android/iPhone physical/route/battery and approved external-staging validation remain explicitly NOT RUN and continue to gate later W4 real use. |
| v1.29 | 2026-08-20 | **Build-first versus real-world validation contract recorded (D23).** R14-A/R14-B close on deterministic capability, denial/revocation, queue/tracker, interrupted synthetic-flow and desktop/mobile browser-profile evidence; R17-A closes on provider-neutral production-compose, edge, smoke, migration and recovery-contract evidence. Representative Android/iPhone route/battery runs and external staging deployment/public-edge/restore evidence remain explicitly NOT RUN in `docs/progress.md` and still gate W4 real GPS, release and pilot acceptance. `EXT-STAGING-APPROVAL` remains missing; no device or deployment evidence is invented. The progress validator pins R17-A's build prerequisite as `none` while preserving the stable external ID and later live gate. |
| v1.28 | 2026-08-20 | **MNY-06A/B/C delivered; RM6 closed.** Effective-dated immutable payout revisions, acceptance-time `payout_v3` bindings with fully frozen rates/cap/eligibility and premium/exclusion geometries, shared chronological Lagos-day cap allocation, exact persisted tier components, and maker-checker correction orders replace mutable rule/recompute authority. Admin revision/correction UI and driver tier explanations shipped with migrations `0018`–`0021` and all three §9 baselines. Evidence on reviewed candidate `25fdd52`: PostGIS 562 passed (3 expected skips), migration up/down/re-upgrade + autogenerate-empty, frontend 155 tests/typecheck/lint/build, live-stack Playwright 22 passed, two-admin correction journey, and independent money/security, architecture/concurrency/frozen-terms and minimal-change reviews PASS. |
| v1.27 | 2026-08-16 | **R14-A production-PWA capability contract integrated (ADR 014, Pro contribution `bc64707` + review corrections).** New `r14-a-v1` contract module, authenticated `/driver/capabilities` probe surface and Playwright/vitest coverage freeze installability, screen-on, visibility, staged foreground location, IndexedDB/Web-Locks, BFF-session posture and the D15/D16 protocol constants (verified against the built queue — no drift, no API/schema movement). Independent PWA/security/architecture review drove two corrections integrated in the same commit: capture/`health=active` now requires a valid session or an explicit `activeTrip` continuation state (a fresh offline probe can never show capture-allowed/active), and probe-only wake-lock/Web-Locks "pass" is documented and displayed as capability evidence, never runtime lock ownership; ADR vocabulary split accordingly and a negative unauthenticated session-probe e2e added. §23 annotated. R14-A remains open pending representative Android/iPhone capability, denial and revocation evidence. |
| v1.26 | 2026-08-16 | **Delivery-control validator hardened; EXT-REPORT-METHOD moved to the live pilot gate (task-master correction, independently reproduced).** Six accepted bypass classes now reject mechanically: authoritative parsing runs on a sanitized view that blanks HTML comments and fenced code (unterminated comment or unclosed fence is itself an error); every authoritative section heading, boundary and controller field must occur exactly once at any heading level with exactly one table header per section; REVIEW packages need a runnable checkpoint and runnable work unless every owned item is DONE (consolidated closure review); packages after the active/paused frontier must be QUEUED or BLOCKED and QUEUED packages contain no DONE items; each package card's Owns range must equal its canonical checklist membership; the external register's 21 ids are pinned as ordered `CANONICAL_EXTERNAL_IDS`; a BLOCKED item must name exactly its missing direct external inputs. Gate correction per the register's own semantics: `EXT-REPORT-METHOD` is removed from W4-02B's build prerequisite (performance-only synthetic build/test was always permitted) and added to W4-03B's live pilot/issuance gate — first live issued methodology and conditional ROI remain fail-closed. No package status, pointer, or product checklist state changed. |
| v1.25 | 2026-08-16 | **RM7 closed (PKG-01 / FND-07): exclusivity races now return stable 409 envelopes.** The four vehicle/assignment/driver/trip exclusivity constraint names are registered in the `app/db/integrity.py` classifier (Postgres constraint-name and SQLite column-tuple paths), and the only write sites that can enter an exclusivity index domain — assignment create, assignment activate, trip start — translate a lost DB race to the same stable 409 code its pre-check uses (`DUPLICATE_CAMPAIGN_VEHICLE_ASSIGNMENT`, `ACTIVE_ASSIGNMENT_EXISTS_FOR_VEHICLE`, `ACTIVE_TRIP_EXISTS_FOR_DRIVER`, `ACTIVE_TRIP_EXISTS_FOR_VEHICLE`); every other integrity failure re-raises unhandled by design. Evidence: classifier unit coverage, pre-check-defeated API lost-race tests, and PostGIS two-transaction races (`tests/test_exclusivity_conflicts.py`); regenerated contract artifacts are byte-identical (no §9 baseline movement). §6.4 invariant 1 and the §35.1 RM7 row updated; header banner now lists RM6 as the last open live-code defect beside RM2's sub-window half. |
| v1.24 | 2026-08-14 | **Client-approved implementation clarification (D20) and direct-answer transcription correction.** Existing contracts now fix aggregate geography/time/context-only ad activation with identifier/person-level payload rejection; a standard exact 24-hour production wait with an immutable advertiser-requested expedited waiver whose refund effect begins only when production actually starts; and Campaign Performance Analysis as the standard report, with true ROI omitted unless conversion/revenue inputs and an approved reproducible method are present. Q1/Q28 current-state wording is corrected to the already-authoritative direct answers: one custom quotation per campaign and VAT-inclusive customer display with itemised net/VAT/gross. The existing W2/W3/W4 checklist items absorb the detail; no package, checklist identity, dependency, active status or external-register identity was added or reordered. |
| v1.23 | 2026-08-14 | **Direct client questionnaire reconciliation (D18/D19).** Somto's Q1–Q34 answer is the newest authority and supersedes conflicting defaults/proposal wording. The architecture now specifies `payout_v3` base/premium zone pricing, clean-immediate and flagged-seven-day-SLA release with no auto-release, automated provider disbursement, package/custom accepted terms, a 24-hour cash-allocation refund anchor, governed export/direct activation, Cardvert by Terrax Media, the Abuja 10-vehicle/5-advertiser/3-month pilot and client permit ownership. D18 moves native background tracking to Phase 2 and makes the production screen-on PWA plus real-device evidence the W4 pilot client; the nine-package/71-item control structure is retained. |
| v1.22 | 2026-08-12 | **Delivery-control integrity hardening.** The validator now pins all 71 checklist identities, package mappings and exact dependency contracts; zero-active pause requires a real missing blocker and no runnable work anywhere; and the pre-pilot acceptance gate now owns the four previously build-neutral but live-critical company, commercial, evidence-policy and legal/privacy inputs. CI push validation covers every branch. Synthetic/provider-neutral build entry remains unchanged. No product code, client UI/design or MVP scope change. |
| v1.21 | 2026-08-12 | **Owner-facing workflow simplified from 71 cycles to nine packages.** `docs/progress.md` now authorizes and reviews one of nine delivery packages at a time; the reviewed 71-item decomposition remains intact as a mandatory, dependency-aware acceptance checklist mapped exactly once across those packages. Package-safe blocker bypass, an internal checkpoint pointer and specialist high-risk checkpoint reviews preserve correctness without asking the owner to execute/review each microscopic item. Root `AGENTS.md` and the mechanical validator enforce package containment, promotion and closure. No product code, client UI/design or MVP scope change. |
| v1.20 | 2026-08-12 | **Delivery-control audit corrections.** Made `docs/progress.md` the exclusive execution authority; replaced serialization residue with canonical leaf/external prerequisites and explicit blocked/promotion/paused semantics; retained a disabled, owner-approvable disjoint second lane; recorded D17's one crypto-provider/ciphertext seam across MNY-10A and W2-02D; corrected the existing assignment-acceptance claim; and added mechanical queue validation to CI/pre-commit. Parent/leaf vocabulary, legacy aliases, coverage exclusions, external prerequisites and control-pointer rules are now explicit. No product code, client UI/design or MVP scope change. |
| v1.19 | 2026-08-10 | **Whole-catalogue review corrections.** Clarified §35.3 as live-action gates so owning money/commercial slices can be implemented and tested synthetically; made upload malware scanning mandatory/fail-closed; distinguished Q3's one-off online checkout from post-MVP recurring/automatic collection; added advertiser-company-profile placement. Delivery control expands from 67 to 71 leaves to own advertiser company details, account recovery/verified contact consent, driver vehicle-profile governance and a separately reviewable native release journey; file/KYC incident work is narrowed so W3 alone owns whole-platform privacy/DSR. Existing demo surfaces and the basemap licence prerequisite are explicitly live-gated. No product code or client visual-design change. |
| v1.18 | 2026-08-10 | **Complete delivery-control decomposition and adopted-decision reconciliation.** `docs/progress.md` now contains one 67-leaf executable path from the current repository to the full D11 MVP, with separate parent navigation, per-leaf outcome/dependency/acceptance/verification/review contracts, §35/proposal coverage proof, external prerequisites and one active leaf. Root `AGENTS.md` enforces leaf-only execution and reviewed promotion. Architecture wording is reconciled to already-adopted Q6–Q8/Q13/Q15–Q18/Q20–Q22/Q26/Q27/Q34: T+7 plus configurable weekly cadence (no invented Friday), manual reconciled pilot transfers per RM10/RM11, RM8 hold predicate, adopted approval/notification/matching/self-registration directions, and D15/D16 as the native client's built queue/seal baseline. No product scope or code change. |
| v0.1 | 2026-07-12 | Initial document: current state verified against branch `f7-hardening`. |
| v1.0 | 2026-07-12 | Target-state architecture added: Parts I–IV, principles P1–P12, target domains (worker, billing, payouts v2, fraud review, approvals, files, notifications, matching, audience, identity, data lifecycle, deploy, observability), placement map, roadmap waves, risk register, Q1–Q34 impact map. Current-state sections renumbered (old §2–§9 → §5–§12). |
| v1.1 | 2026-07-13 | Adversarial review round 1 (18 findings) applied: Part II pinned to commit `d9a989c` + F7-in-flight notice; F7 sliding session documented as `POST /auth/refresh`; fraud lifecycle reconciled with built statuses + dedup-index trap; heatmap grandfathered in privacy boundary; k = distinct vehicles; post-release flag reversal policy; Africa/Lagos cap day; N payments per invoice + `partially_paid`; presigned POST (not PUT) + CORS + lifecycle cleanup; partitioning moved to W1 pre-pilot; backup-retention + NDPR DSR runbook; health endpoints at edge; audit-invariant honesty note + W1 backfill; v1-questionnaire residue swept; placement-map rows added (DSR, quotes, refunds, BVN, password reset, WhatsApp opt-in). |
| v1.2 | 2026-07-13 | Adversarial review round 2 (12 findings, fresh reviewer) applied. Load-bearing fix: **automated trip-processing pipeline** added as the worker's first job (§14.2 — analytics→fraud→impressions→payout on trip end + uncomputed-trip sweep; previously the target automated only consumers of facts nothing produced). Also: daily-cap concurrency rule (advisory lock per driver/campaign/Lagos-day, midnight + recompute policy); ledger `paid` status flagged as a check-constraint migration; payee abstraction honouring Q23's no-rework promise; `trip_sessions` coordinates added to retention purge; W1/W2 ordering fixed (in-app notification slice into W1; files before creative approval in W2; stale W3 retention row removed); budget "spend" defined as a billing computation; webhook event-row rule generalised per domain; email restored as a first-class channel; campaign approval placed relative to `scheduled`; reversal-recommendation home + negative-balance rule; test count corrected to 190. |
| v1.3 | 2026-07-13 | Adversarial review round 3 (convergence gate; 4 blockers + 4 rideable) applied: reversal semantics reconciled with the built ledger (positive amounts, subtract-by-type netting in every summary — the naive design would have *added* money); §19 blocked-by corrected Q31→Q32; budget-rule and payout-floor [OPEN]s re-anchored (no numbered v2 question exists — confirm via decisions-log); `notifications` gains `provider_message_id` + `delivered` so §15.4 receipts are satisfiable; trip pipeline added to the §13 diagram; W1 retention-window dependency noted; `payout_calculations` v2 migration scope; changelog reordered. |
| v1.4 | 2026-07-20 | **F7 reconciliation.** Part II re-verified against the committed F7 delivery and the pin moved from `d9a989c` to `301519d`. Promoted to [BUILT]: sliding session + 12h cap + `sv` revocation + `must_change_password` + change-password endpoint (§6.3), Redis login rate limiting with trusted-edge gating (§6.3/§12), auth audit events + admin audit API/UI + `0012` indexes (§6.4.9), migrations `0011`/`0012` (§7.2), revision-gated backup/restore scripts (§7.2/§10.4), Sentry hooks both tiers (§10.4/§12), backend CI job with PostGIS+Redis services (§10.3), rich `f7_rich_v1` seed namespace (§11), driver `(portal)` route group + change-password/keepalive routes + `/admin/audit` (§8.3). Counts updated by command: 82 ops / 66 paths (was 79/63), 12 migrations, 209 backend test functions in 35 files, 32 vitest cases, 48 Playwright project-expanded tests in 6 specs. Staging deploy explicitly deferred (research only). Legacy sv-less-token residual risk documented (§6.3). |
| v1.5 | 2026-07-21 | **Worker substrate + automated post-trip processing [BUILT].** One arq worker (`app/jobs/worker.py`, new compose `worker` service, no host port) runs the §14.2 pipeline complete-missing-only — analytics→fraud→impressions→payout(+ledger, audited) for ended trips — via fail-open enqueue-after-commit on trip end (`app/core/trip_enqueue.py`) backstopped by a Postgres-derived cron sweep. New Settings: `WORKER_SWEEP_INTERVAL_MINUTES` (divisor of 60) and `WORKER_SWEEP_BATCH_SIZE`. No HTTP contract, schema, or migration change; admin endpoints unchanged as recompute tools. §6.5, §10.1, §14, §31 amended. Payout automation runs `payout_v1` as transitional infrastructure only — D2 (hourly pay) still pending Q4/Q5; not for production enablement. |
| v1.6 | 2026-07-22 | **Worker correctness repair.** Added all-current-calculation ledger healing, resumable keyset sweep traversal, named-constraint race convergence, stale-formula/source-fingerprint blocking, DB-clock injection, strict pre-socket Redis configuration, CI ARQ Redis coverage, Compose sweep-variable passthrough, and stackful Sentry reporting. No HTTP contract, schema, formula, or migration change. |
| v1.8 | 2026-07-30 | **S1 — Payout engine v2 [BUILT] (D2/D4/D8; Q4/Q5).** Migration `0013`: v2 rule fields (`hourly_rate_naira`, `daily_payable_hours_cap`, `eligibility_params`) + model XOR check, v1 columns relaxed nullable (history frozen), calculation `eligible_seconds`/`payable_seconds`/`excluded_seconds_by_reason`/`inputs_fingerprint`, one-trip_payout-per-trip partial unique index. Pure interval classifier (`payout_eligibility.py`, PAYOUT_ELIGIBILITY_* Settings, stay-point grace, target-zone-only geofence, null-accuracy excluded). Integer-seconds cap-before-price, single HALF_UP 2dp quantization (v1 stays HALF_EVEN, frozen); `pg_advisory_xact_lock` per driver/campaign/Lagos-day (zoneinfo). Per-rule formula dispatch; v2 write-once (drift → 409 flag, never auto-recompute; sweep/repair derive expected formula from the governing rule row). Recompute-day true-up (append-only adjustment/positive-reversal differentials) + §16.2 summary netting shipped same-change. Driver trip-breakdown endpoint + PWA screen; admin rule editor edits both models; reports formula-agnostic (latest calc per trip). §16.1→[BUILT], §16.2 netting [BUILT], §30 rows added, §16.1 recompute wording amended (day true-up is the sanctioned reallocation). Part II pin unchanged; Part III [BUILT] promotions are pinned by their changelog row. |
| v1.9 | 2026-08-03 | **S4 — Data lifecycle [BUILT] (Q31-param; §24.2, §6.4.9).** Migration `0014`: `location_pings` → monthly range partitions by `recorded_at` via rename-and-attach (legacy partition `[first month, next boundary)`, no row rewrites, composite PK `(id, recorded_at)`, full 0007 schema fidelity, frozen 4-month in-migration premake, no default partition) + append-only `data_purge_audit`. Daily worker crons: coverage-based idempotent premake (⚙ `PARTITION_PREMAKE_MONTHS` 4), coverage alarm (Sentry capture + re-raise), advisory-locked retention purge (⚙ `PING_RETENTION_MONTHS` 12; session lock on dedicated AUTOCOMMIT connection across `DETACH … CONCURRENTLY`; evidence-gated FINALIZE/orphan recovery; evidence-before-destruction; zero-remaining-pings batch purge). New `GET /api/v1/health/partitions` (503 when coverage < now+1 month; contract baselines moved). §6.4.9 audit backfill: trip start/end, analytics recompute, traffic profiles, impression estimates — atomic with mutation; ping-batch ingestion is an approved documented exception (`location_ping_batches` is the compensating evidence); route-table-driven coverage test added (residual gaps registered: auth.refresh, driver profile/assignment routes). Amendments: §24.2.2 `captured_at`→`recorded_at`; §24.2.1 trip_sessions-coordinate step deleted (no such columns); §24.2.4 dedicated purge table; §7.1 22 tables; §7.2 14 migrations (also corrects S1's missed 12→13 bump); §30 rows. ORM keeps composite PK without `postgresql_partition_by` (create_all test schemas); `env.py` filters runtime partitions from autogenerate. Known pre-existing model↔migration index drift outside S4 quarantined by name in the autogenerate gate. |
| v1.10 | 2026-08-04 | **D11 — realignment to the client-facing 5-month MVP proposal** (`docs/Mobility_AdTech_MVP_Proposal_5_Month_Retargeting.docx`, now the binding scope baseline). No code change; scope/roadmap amendments only. Driver mobile app (React Native/Flutter, background GPS, offline sync, push) moved from "Phase 2 (commissioned separately)" into the MVP window as new wave **W4** (§31) — D3's screen-on PWA remains the interim surface and its identical-backend-contract promise stands (§23 reworded). Retargeting scope extended to full proposal Module G (§22 intro rewritten; new §22.4 retargeting sources + follow-up insights; `retargeting_sources` added to §30; Q11's exposure-segment model and §22.2 privacy boundary unchanged; export still Q31-gated; no automated ad-platform push without client accounts/legal/budget). §2.2 end-state, §3 decision table (D3 annotated, D11 row), §30 rows, §31 W3/W4/Phase-2 split, A2 updated. Companion changes: `decisions-log.md` D11, `adopted-decisions.md` Q11, historical banners on `docs/build-loop/README.md` + `product-brief.md`, `project-reconciliation.md` authority row, root `README.md` doc map. |
| v1.17 | 2026-08-09 | **Independent post-implementation review of the v1.16 slice reconciled — 10 findings fixed (D16), RM3/RM5 re-closed.** Backend: pipeline recomputes same-version analytics that predate `sealed_at` (stale pre-seal results can no longer flow into write-once money); quarantine apply gated on the initial payout calculation existing (post-seal evidence affects money only via recompute-day, independent of worker timing); quarantine apply/discard serialize under `FOR UPDATE` with new resolution CHECK constraints; `active → ended` is a guarded UPDATE; migration `0017_seal_review_hardening` also inserts the missing `trip.sealed` audit events for 0016-backfilled trips; retention reports `quarantines_purged` explicitly on blocked runs. PWA: storage and Web Locks fail closed (no tracking without durable storage; End gated on lock ownership; mid-trip storage failure pauses tracking and forces an incomplete watermark); stranded data retries on a recovery loop + `online` events. Tests: +2 backend (stale-analytics recompute on PostGIS, apply-blocked), extended lifecycle purge/blocked-path coverage, migration-0017 upgrade test, 7 tracker component tests. Verified: full backend suite on PostGIS+Redis, 86 vitest, Playwright 49 green. |
| v1.16 | 2026-08-09 | **RM3/RM4/RM5 fixed — trip finality protocol + durable client queue (D15).** Migration `0016_trip_seal_protocol`: `trip_sessions` gains `sealed` status (+ `sealed_at`, `seal_reason`, client watermark columns; existing `ended` rows backfilled to `sealed`), new `quarantined_ping_batches` table, `data_purge_audit` event set extended with `quarantined_batches_purged`. Sealed is the sole money-chain trigger; `/end` carries the client finalization watermark and fast-seals when satisfied; late batches are accepted while `ended` and quarantined after sealing; worker seal sweep (`TRIP_SEAL_GRACE_SECONDS` ⚙ 600) force-seals expired ends; audited admin quarantine apply/discard endpoints (no auto-recompute); reports fold `sealed` into `ended` for consumers. PWA: IndexedDB durable queue with once-minted stable idempotency keys, atomic cuts, reload recovery, dead-letter classification, Web Locks single-tab guard, incomplete-end warning. Contract: three baselines moved. Verified: 465 backend tests green on PostGIS+Redis (incl. new `test_trip_seal.py`), 79 vitest, Playwright 49 green, live compose e2e (trip → watermark seal → worker payout → post-seal quarantine → admin apply) plus a browser-driven PWA trip. §14/§30/§35 amended. |
| v1.15 | 2026-08-06 | **RM1 fixed; RM2 half fixed (D14).** Migration `0015_payout_day_allocation` adds `payout_calculations.payable_seconds_by_day` (backfilled to the pre-fix start-day attribution). `classify_session` cuts the timeline at Africa/Lagos midnight and returns `eligible_seconds_by_day`; `calculate_trip_payout_v2` takes one advisory lock per touched day in sorted order and caps each day independently; `day_consumed_payable_seconds` counts overlapping trips by stored day allocation; recompute-day re-allocates only its own day. Stationary grace became a whole-session budget (RM2's renewable-exemption half). Fixed inside `payout_v2`, not `payout_v3`, per **D14** — no real payout has ever been computed, so the D9(a) freeze has nothing to protect yet. §16.1 amended; §35 RM1/RM2 rows updated. Verified: 455 backend tests green against PostGIS + Redis (8 new: 6 classifier property tests, 2 end-to-end cross-midnight cap tests), ruff clean. RM2's sub-window aggregation stays open as a money-policy decision (parked vs Lagos traffic). |
| v1.14 | 2026-08-06 | **D13 — independent review reconciled; §35 remediation register added.** Two external reviews (broad architecture + money-path red team) run on the doc packet, every code-checkable claim then verified against the implementation. New **§35** is the authoritative remediation list: §35.1 seven live defects in built code (RM1 cross-midnight cap allocation; RM2 stationary farming, worse than reported — sub-window stays never excluded; RM3 no trip seal, late batches rejected outright; **RM4 client regenerates the idempotency key per retry → double-insert**, found in verification, invalidates the red team's "replay prevented by design" row; **RM5 in-memory ping buffer loses points on reload**, found in verification; RM6 single-admin retroactive repricing with value-less rule audit; RM7 missing IntegrityError→409 mapping), §35.2 eleven specification rows for unbuilt domains (RM8–RM18), §35.3 six gates blocking dependent slices. New wave **W0** in §31 sequences the corrective work. Four findings rejected with recorded reasons (client-timestamp manipulation, assignment exclusivity, trip exclusivity — all already handled in code; post-payment reversal downgraded to an S3 requirement) — see decisions-log D13. No scope change. |
| v1.13 | 2026-08-04 | **D12 — hourly pay reconfirmed; translation contract stated.** Header banner now defines this doc as the binding architectural *translation* of the proposal's requirements — agents build from this doc; proposal-vs-architecture wording differences resolve only via decisions-log rows. R9 closed by D12 (earnings = hourly rate × verified payable hours; Module E's "mileage-based" phrasing is superseded requirement-era wording; client-comms residual with OJ). Also corrected the §3 D2 row's stale status cell, which still claimed `payout_v1` per-km was the built engine — `payout_v2` has been [BUILT] since S1 (v1.8). |
| v1.12 | 2026-08-04 | **Proposal coverage audit (D11 follow-through).** Feature-by-feature check of the proposal against this doc found two promised surfaces with no architecture home and one wording conflict. Added: §22.4 names **high-exposure zone insights** and the **exposure score** (`exposure_v1`, P6-versioned) as analytics surfaces over existing aggregates (k-floor applies); §30 rows for both + **CSV/PDF report export** (W4, worker-generated); §31 W3 contents updated. New risk **R9**: proposal Module E says "mileage-based earnings" while the pay model is hourly per client-sourced D2 (delivered `payout_v2`) — D2 stands; OJ reconfirms wording with the client; a reversal would be a new D-row + `payout_v3`. |
| v1.11 | 2026-08-04 | **Doc-system consolidation (no scope or design change).** Four-doc model adopted: proposal docx (scope) → this doc (design) → agent work → `docs/progress.md` (delivered summary), with `docs/decisions-log.md` as the decisions input. Concretely: `adopted-decisions.md` merged into `decisions-log.md` as its Part 2 (Q-status references here updated; historical changelog rows below keep the old filename); `project-reconciliation.md` replaced by `docs/progress.md` (delivered-vs-promise summary incl. proposal module A–G mapping); `fablev1-work.md` journal and the v1 questionnaire moved to `docs/archive/`; README doc map rewritten around the model. Older rows citing the pre-merge filenames describe the state at their date. |
| v1.7 | 2026-07-27 | **D8 — questionnaire resolved by adopted defaults.** Client unresponsive; best-practice defaults adopted for Q1–Q34 where a defensible standard exists (source of truth: new `docs/adopted-decisions.md`; client-facing `docs/Mobility_Working_Decisions_and_Open_Items.docx` supersedes the questionnaire). [OPEN] tag definition and §33 preamble now defer per-question status to that file, including this doc's "Blocked-by: Q…" headers and "until answers land" prose (§15's block amended directly); the §33 table is retained as the Q→section routing map. Q23 (owner-drivers) is CONFIRM-PENDING — §16.3 payee abstraction stays mandatory. Q11/Q34/Q13 adopted directions match the doc's existing proposed defaults (anonymised segments with export gated on Q31; in-app + advertiser email + ops WhatsApp; driver self-registration narrowing D1 to advertisers/orgs — §3 D1 row annotated). No tag promotions in the body: adopted ≠ built; [TARGET] sections build in their planned phases. Pre-existing "OJ approval" SOP references corrected to the actual flow (plan → adversarial review → reconcile — no human gate; §13 intro, §10.4, §31). |

W1B identifiers renumbered at merge on 2026-10-06: Compose REQ-108 → REQ-117, wording REQ-112 → REQ-116, D62 → D68, architecture v1.117 → v1.125. Master identifiers retain their meanings.

Combined Wave 1 merge: payout architecture entry renumbered at merge from lane v1.125 to v1.126 because W1-B retains v1.125. Both original lane approvals remain historical; D67/D68 and request identifiers are unchanged.

### v1.129 — 7 October driver renewal correction (D72–D74)

Amends §23 onboarding/renewals and §20 contact demo configuration: per-document outcomes are immutable JSON on the exact review, included in review retry fingerprints; acceptance requires exact private-file read authority. Driver partial input is completed server-side from the retained owned revision before existing versioned submission services run. NIN stays encrypted at rest and absent from browser responses; unchanged bank versions and files are reused. Purged records require complete fresh replacement; incomplete attempts fail closed without recovering erased data. Known document dates constrain approval and work eligibility in Nigeria time. Vehicle approval expiry preserves individual document facts, including optional actual dates, and permits a new review with zero uploads. It never assigns an insurance date from an approval date. Start remains gated by current person/car approval; ending an active owned trip remains available.

Demo seed source/fixtures use Abuja geography and synthetic +234 driver phones. Only +2347068369842 is authorized as the temporary local/preview Terrax destination; production/staging remain blank and existing external gates hold (REQ-143). §9 verification for this owner correction uses touched tests without local coverage (D74); CI coverage gates/baselines are unchanged. No launch-package reprioritization, provider calls, deployment or push is authorized.

### v1.131 - staff expiry preserves evidence (D76/REQ-152)

**[BUILT — `7f374c39`; integrated verification and reviews PASS]** The existing approved-to-expired locked transition records an expiry event and retains prior document outcomes, actual dates and valid_until from server history. It does not create a new acceptance or ask another actor to manufacture previous read evidence. Fresh document acceptance still requires exact current actor/file reads. Frontend field-free expiry omits fabricated outcomes; supplied client outcomes cannot overwrite prior approval facts. Actually expired person/car files require a distinct owned clean upload before renewed current approval and work eligibility. Successful exact retries remain historical receipts after a retained file expires later; changed-body reuse conflicts. Aggregate approval expiry never invents an individual expiry date. History remains append-only, and no migration or contract shape change is required.

REQ-295 - 3 November 2026: bounded specialist corrections preserve internal money and funding authority, narrow advertiser response schemas and hashes, retain decision mail with plain links after access replacement/expiry, and document seed password reset and email tracking precautions. No launch-gate status changes.

REQ-296 — 3 November 2026: quotation scope dates use the shared date formatter; invoice print styles isolate the document and keep payment blocks together. Report renderer campaign-report-d118-v3 formats period dates and preserves the existing readable WAT campaign dates and reserves space for the chart note. Only new renderings use v3; existing issued artifact bytes remain unchanged.

REQ-297 / D155 — 3 November 2026: existing login actions validate same-role return paths and retain password-change precedence. Business-health checks distinguish idle GPS from incomplete/broken counters and overlapping tracked trips, exclude email policy refusals, and identify an unconnected email adapter. Seed before-flush suppression covers both graph construction and report-publication sessions; existing pending mail for touched seed users is also made non-sendable. Runtime account email flows, monetary calculations, frozen pay terms and evidence authority are unchanged. Screenshot wording/checklist/map resize corrections are presentation-only; the report renderer remains unpublished v3.

REQ-298 / D156 — 3 November 2026 (§20 email, §27 health, §9 API): one shared adapter-availability check gates public registration/application-link requests, password reset and staff login invites before writes. Fixed EMAIL_NOT_CONFIGURED/503 responses retain reset anti-enumeration. Company creation atomically saves an invited login with no token/mail while disconnected, and returns login_invite_sent=false; reviews and enquiry recording remain available. The configured paths retain existing behavior. Authority: controller judgement under the owner's 3 Nov 2026 mandate, reported to the owner, reverts itself once email is connected. Empty GPS telemetry requires an overlapping trip started at least five minutes before the window end; unavailable Redis and incomplete counters remain errors. API baselines and R14-B fixtures accompany the response field. Print, labels and disposable seed invoice details change presentation only; historical issued artifacts remain unchanged. Controller owns visual recheck and delivery gates.
REQ-299 / D157 — 3 November 2026: pending car reviews exclude current terminal evidence revisions. Expired/rejected car evidence requires a fresh submission; the staff form and car details show that state. Immutable decisions and work eligibility remain authoritative. Source: controller recheck additions. Earlier pending work status was also used as review readiness, causing an impossible repeat approval.

REQ-301 / D158 - 4 November 2026: generic car activation and Restore check the highest-version evidence under the existing work-eligibility lock. Current, unexpired approved evidence is required: the trusted car snapshot must match and the current decision must approve with future validity. REQ-302 applies the existing _vehicle_approved predicate and exposes Profile renewal when approval is no longer current. Refusals use VEHICLE_APPROVAL_REQUIRED; staff guidance is scoped to staff actions and drivers get Profile/contact guidance. No-submission staff cars retain active creation and generic approval; approved-evidence staff cars retain Restore. Public-applicant activation still uses the existing evidence review. The Cars control uses the same evidence distinction; trip eligibility and funding authority are unchanged. Source: controller browser-review correction.


### REQ-310 / D159 — advertiser budget and performance [IMPLEMENTED, verification pending]

Owner, 9 Nov 2026: replace advertiser Booked with a presentation-only even countdown by inclusive Nigeria campaign days. Share day-progress maths, use integer minor units, display whole currency units and aggregate Home only within each currency. Budget-paused/cancelled and invalid values fail closed. Remove the unconsumed budget_used read/schema and regenerate all three §9 baselines; _campaign_billing_spend and alert enforcement remain unchanged. REQ-196 stays open.

Performance requests fourteen complete Nigeria days with explicit start_at/end_at/limit, clamps to campaign start, and uses only released days for latest-seven sums and prior-seven comparisons. Every fallback (suppressed, null, unavailable or cancelled) exposes null views and distance, rendered as dashes without chart/arrows. The loader makes no whole-campaign report request. Heading pills retain Last 7 days for private/not-ready windows, Final 7 days for finished campaigns, Cancelled for cancelled campaigns and No results yet before the first complete day. Chart is an inline responsive estimated-views SVG with Daily figures text. D159 supersedes D123 chart/positive QR display and D103/REQ-253 Booked/Home display only. Artwork QR counts and exclusions of CTR, website visits and ROI remain. Dedicated, unbound reporting assignments for each running Marula campaign preserve existing paid trip keys and respect stored campaign windows. Reporting-only trips and the separate active live trip have no assignment rule bindings, so ordinary worker sweeps and live auto-end cannot create payout or ledger rows. Verification compares financial tables, including assignment_rule_bindings, across real worker sweeps and auto-end. Owner screenshot correction: varied reporting-only routes balance the prior/latest weeks without changing financial rows; chart gridlines use rounded axes, daily dots and date labels, and the full-card window is a heading pill. Budget labels stay inline beside their wallet and totals do not wrap. R14-B verification uses the current capability-contract and driver PWA contract tests (D23), not a nonexistent native tree.

Changelog — 9 Nov 2026, REQ-310 / D159: advertiser Home four figures, budget countdown and released daily estimated performance; implementation uncommitted, controller owns review/CI and acceptance. Launch gates unchanged.

## Amendment / changelog 1.169 - REQ-311 / D160 (verification pending)

**Owner, 10 Nov 2026 - D160 / REQ-311 (implementation pending verification):** Advertiser figures sum released closed Lagos-day cells. Closure requires the database clock at the next midnight, no active trip with last server batch receipt (or start) before that midnight, every ended trip finally incomplete or sealed with current-formula analytics computed at or after seal, and no active fraud hold. Every analytics status counts as final; payout status is ignored. Closed days with zero or at least three distinct cars release; the others are not_enough_cars, and unclosed days are not_ready. Only released days carry figures. Totals sum released days; any missing released-day views makes period views unavailable. Remove period/per-area distinct cars; Average cars per day is car-days divided by released days. Cars deployed remains assignment data. The single hidden-day note is Some days hidden.

Areas sum complete Monday-Sunday weeks fully inside the range, labelled Full weeks only. All seven days must be closed; trips from released days are partitioned by exact touched-area set including touched none, and each nonempty partition needs three distinct cars. Retention gaps withhold per week. Area figures are trips and estimated views only. No cross-output reservation state. Whole-day windows only; scheduling/re-runs wait for closure and final/cancelled windows end after the terminal Lagos day. Dots use five-minute clock buckets and three-decimal coordinates after clipping, retaining delay, freshness and park-hide.

**History - 10 Nov 2026:** Supersedes D105/D107 threshold-only composition, amends D118 partial-today/cars and D124/D138/D145 dot precision. Threshold stays three. This is D56 technical differencing restoration only, conditional on verification; legal gates stay open. No frozen released cells. Old issued bytes retain numbers; queued reports at renderer upgrade may fail.

Placement: app/services/disclosure.py shared closure and totals; daily/report/area outputs consume cells. Section 9: all three baselines regenerate together. Money authority unchanged.

## Amendment / changelog 1.170 - REQ-314 to REQ-318 / D161-D163 (audit reconciliation, 13 Nov 2026)

**REQ-314 / D161, billing (§11, RM13):**
- `campaign_cancellations._cash_remaining_for_terms` and `settlements._historical_fully_funded_at` read `billing/queries._active_cash_allocations`, so reversed receipts never count as refundable or historical funding. This restores RM13 and adds no rule.
- `record_invoice_correction` drops the caller's `tax_amount`. The VAT is derived in a shared `billing/common` helper as half-up(invoice tax rate × corrected net after) − tax before, the same rounding `quotes.py` uses.
- Corrections that would make the derived VAT negative fail closed with 409 `INVOICE_CORRECTION_VAT_INCONSISTENT`. The idempotency fingerprint covers type, net and reason.
- A credit note is refused with 409 `INVOICE_CREDIT_BELOW_FUNDED` when the obligation after it would fall below the sum of active cash allocations. Equal is allowed.
- A draft budget update takes the campaign-terms advisory lock before the row lock. It refuses a value below the accepted terms' gross, or a null value after acceptance, with 409 `CAMPAIGN_BUDGET_BELOW_ACCEPTED_TOTAL`.
- All refusals are typed. The admin correction form states the VAT rule, and recorded corrections show the derived VAT. All three §9 baselines regenerate.
- The open item (a bounce after cancellation still leaving the frozen refund due) is closed by amendment 1.171 (REQ-325 / D164).

**REQ-315 / D162, access and privacy (§8, §23):**
- `get_current_user`, `login_with_password`, session refresh and change-password require ACTIVE for every role. `UserCreate` accepts only active drivers. Applicant onboarding services that act without a session are unchanged, and account setup still activates the user.
- The anonymous `GET /auth/driver-application-status/{reference}` route and its reference helpers are deleted with no alias. Applicants use the authenticated capability route.
- Every driver assignment response uses driver-safe schemas: list, active, get, accept, decline, deactivate and `/driver/current-job`. So do driver installation-evidence submit and list. These schemas omit notes, metadata, `assigned_by_user_id`, activity flags, actor IDs, `reviewed_by_user_id` and event metadata. Admin schemas are unchanged.

**REQ-316 / D163, links and BFF (§8.2, §20):**
- Reset and driver account-setup emails emit `#token=`. A shared fragment reader generalised from `lib/auth/invite-link.ts` clears the fragment, and `instrumentation-client.ts` captures and clears it before monitoring starts. A configured public base URL containing `#` makes the email fail closed with a safe `*_public_url_invalid` code. The local `?token=` fallback for reset links is removed.
- Every dynamic BFF route, including `issuanceId`, validates UUID segments and returns 404 without a backend call.
- The advertiser account, admin billing and admin advertiser pages map error codes to fixed copy. The admin advertiser page shares `lib/advertiser/company-profile-errors.ts` with the advertiser account page.
- The frontend Sentry scrubber redacts emails and phone numbers.
- Both advertiser artwork routes apply the driver route's storage scheme and credentials check.

**REQ-317, worker (§14):**
- The scheduled-report sweep runs two minutes off the five-minute sweeps. This mitigates the overlap; it doesn't cure it.
- A lock-not-available (55P03) item is counted as `busy`, logged at info and not sent to Sentry. `process_trip` defers it with `Retry`. The lock order and the 10-second lock timeout are unchanged.

**REQ-318:** removes the unused `areas_label` report snapshot field. Renderer output is identical.

Money semantics outside D161 are unchanged. Launch gates are unchanged.

## Amendment / changelog 1.171 - REQ-324 / REQ-325 / D164 (Paystack test setup and payments that never arrived, 15 Nov 2026)

**REQ-325 / D164, billing (§15.6, RM13):**
- Reversal `kind` and `receipt_non_receipts` (migration `0122`).
- The counted-allocation freeze snapshot, and the shared refund position (`refund_still_due`, `owed_back`).
- Refusal of payments after no-payment cancellations, and unallocated late gateway payments.
- Detail is in §15.6. All three §9 baselines are regenerated, and the inventory moves to 17 migrations and 278 operations.
- The admin campaign billing page asks for the reversal kind, and offers "Payment not received" on refund-kind reversals. The closeout shows the refund still due and the amount owed back. The advertiser billing page labels payments that never arrived, with any amount owed back.

**REQ-324, Paystack (§15.3, §15.4):**
- No code change. The owner reports that the account is approved.
- Test Mode was proven on 16 Nov 2026 through an isolated local stack. Its throwaway edge exposed only `/api/v1/webhooks/paystack` behind a temporary quick tunnel.
  - Checkout, public webhook delivery and replay all pass: the replay is accepted as a duplicate and counted once.
  - The one test transfer failed safely: Paystack cannot verify the seeded placeholder bank account, and the intent became query-only.
  - See [the run evidence](../issues/testing/req324-paystack-test-mode-2026-11-16.md).
- W2-01C stays blocked. It still needs a transfer to a real, verifiable account, the hosted production domain, the live key and production approval.

Money semantics outside D164 are unchanged. Launch gates are unchanged.

## Amendment / changelog 1.172 - REQ-327 / D165 (Terrax's Moniepoint account, 17 Nov 2026)

- Terrax's account is Moniepoint 8246017023, Terrax Media Company Ltd, replacing OPay. It is the bank detail for real invoices and advertiser payment instructions (§15.2), Paystack settlement and the payout float.
- No code or schema change: the details go into the verified issuer profile at deployment. Real issuance still needs the accountant's sign-off (REQ-042).
- The synthetic demo issuer is renamed Moniepoint and keeps the unroutable number `0000000000`.
- **REQ-328 / D166:** corporate credit stays as built (§15). The owner answered COM-008: a per-campaign credit amount and due date with no company cap, drivers paid regardless of company payment, and one admin may record and approve. No code change.
- Launch gates are unchanged.

## Amendment / changelog 1.173 - REQ-331 / D167 (walkthrough fixes and quote requests in the Work queue, 18 Nov 2026)

- **D167:** open custom-quotation requests (no quotation yet, campaign not cancelled) are a staff Work queue source (`quotes`, Campaigns area) in `services/navigation.py`, counted in the badge and listed by `GET /admin/quote-requests/open` (`services/billing/quotes.py`). Each item links to the campaign's money section, which now shows the advertiser's request note. Quotation pricing and approval are unchanged.
- The demo seed takes portal campaigns through the real submission and review services, so seeded review history matches each campaign's status and seeded pending campaigns can be approved.
- Q16 (one active campaign per vehicle) is enforced when a driver accepts an offer that overlaps another active assignment for the same car.
- Admin artwork previews load through the app (blob or stream) like the other artwork views; the CSP `img-src` stays without the storage origin (§19.2).
- An invoice that is not fully paid on a campaign whose cancellation refuses payment has payment status `cancelled` ("Cancelled – nothing to pay" on admin and advertiser screens) and is left out of outstanding totals, matching the existing rule that nothing more is owed after such a cancellation. A fully paid invoice stays "Paid" while its refund is due. Amounts, ledger, refunds and payouts are unchanged.
- Launch gates are unchanged.

## Amendment / changelog 1.174 - REQ-332 / D168 (picomatch audit exception, 18 Nov 2026)

- §10.3: the frontend dependency audit waives only GHSA-fc5q-39xc-vjpf (picomatch, no patched release) on the observed lint, test and Sentry build-plugin paths until 2026-12-18T00:00:00Z. The expired D59 braces exception is removed. Every other high or critical finding still fails CI.
- Launch gates are unchanged.

## Amendment / changelog 1.175 - REQ-333 / D169 (faster CI, 18 Nov 2026)

- §10.3: CI runs on pull requests and pushes to `master` only, so one commit no longer runs twice (branch push plus pull request). D41's pre-merge evidence is the pull request's full CI on its exact head SHA.
- §10.3: backend tests run in ten shards instead of six, balanced by the existing duration snapshot. Shard membership is part of the D33 measurement policy, so this change carries one controlled coverage-baseline refresh.
- §10.3: Dependabot opens security-fix pull requests only; routine version updates and the Docker entries are removed. Test, coverage, audit and provider gates are unchanged.
- Launch gates are unchanged.

## Amendment / changelog 1.176 - REQ-335 / D170 / D171 (preview walkthrough fixes, 19 Nov 2026)

- §9 contract (all three baselines move together): `CampaignDriverMoneyRead.not_released` is earned pay not yet released (`earned_net` minus released net, with the same netting as the trip cash position), shown as "Not released yet" in the staff closeout. `GET /admin/audit-events` takes an optional `campaign_id`, matching the campaign's own events plus cancellation, quote-request and refund-settlement events for it; refund and credit settlements now record `campaign_id`, and older refund events match through their commercial terms. Audit rows return `actor_name`; the staff campaign Activity tab uses both and no longer looks up staff names in the browser.
- D170: the street map uses the keyless OpenFreeMap liberty style; the CSP allows only `https://tiles.openfreemap.org` for fetches and images, and the release contract refuses a style URL with a query string. MapTiler is removed.
- D171: a staff member can't change the status or role of their own login (`409 SELF_LOGIN_CHANGE_FORBIDDEN`); the staff screen hides those controls for the signed-in user.
- Staff date and time fields (offer expiry, pay-terms start, credit due, correction release) are Nigeria time and convert with the existing Lagos helper. Offer refusals and scheduled-pay refusals show plain fixed copy; Offer a job needs complete pay terms in force, and finished or cancelled campaigns hide offers, pay changes and funding approval. Bank-transfer entry and invoice payment details show only while money is still payable (D164/D166 payable cancellations included).
- Counts and links: the advertiser-list live count uses the derived campaign status (D118); the Work-queue badge drops the removed accepted-jobs source; staff complaint and automatic-payout notices link to their pages.
- The demo live-car job records GPS attempts like the trips API, and it replaces a trip that reaches its 12-hour cap until the campaign ends. It still refuses production.
- The demo seed settles the trips it creates the way the worker would, so a fresh seed sends no burst of notices. Drivers with jobs have approved documents, past days are paid, no car has overlapping jobs, and dates follow their events. Pay rules, release timing, holds, funding authorization and invoice amounts are unchanged.
- Launch gates are unchanged.

## Amendment / changelog 1.177 - REQ-336 / D172 (feedback button for test versions, 19 Nov 2026)

- §9 contract (all three baselines move together): six new routes under `/api/v1/feedback` — public `POST /feedback` (JSON only, 1 MiB cap, strict schema, honeypot, optional bearer) and `POST /feedback/review/unlock`; review-token routes `GET /feedback/review`, `PATCH /feedback/{feedback_id}/status`, `GET /feedback/{feedback_id}/screenshot` and `GET /feedback/export.csv`.
- D172: notes store name, page path, message, an optional server re-encoded JPEG with pin, and the signed-in user id from a valid session only. Only project review password holders read them (12-hour HMAC token keyed from the app secret, the password and a purpose label). Off by default, refused in production, no notifications, retention undecided.
- The campaign-enquiry limiter takes a key prefix and separate per-IP and global windows; enquiry limits are unchanged. Submit: 10 per 10 minutes per IP, 300 per day overall. Unlock: 10 per 15 minutes per IP, 100 per hour overall. Both fail closed (503) without Redis.
- §30 placement line added. Launch gates are unchanged.

## Amendment / changelog 1.178 - REQ-336 / D173 (feedback review page has no password, 19 Nov 2026)

- §9 contract (all three baselines move together): `POST /feedback/review/unlock` and the `X-Feedback-Review-Token` header are removed. `GET /feedback/review`, `PATCH /feedback/{feedback_id}/status`, `GET /feedback/{feedback_id}/screenshot` and `GET /feedback/export.csv` are public when `FEEDBACK_ENABLED` is set and answer 404 when it is not.
- D173: `FEEDBACK_REVIEW_PASSWORD`, the review token and the unlock limits are removed; submit limits, the production refusal and capture masking are unchanged. Accepted risk: anyone with a test version's URL can read every note and screenshot and mark notes resolved.
- Launch gates are unchanged.

## Amendment / changelog 1.179 - REQ-338 / D174 (street map from MapTiler, 20 Nov 2026)

- D174 supersedes D170: the street map uses MapTiler's `streets-v2` style with a public key restricted to the site's origins, frozen into the frontend build and never committed. The CSP allows only `https://api.maptiler.com` for fetches and images, and the release contract accepts only `https://api.maptiler.com/maps/<style>/style.json?key=<key>` with no other query parameter, userinfo, port or fragment. OpenFreeMap is removed. MapTiler's attribution stays visible.
- Launch gates are unchanged.

## Amendment / changelog 1.180 - REQ-343 / D177 (standalone Android driver app, stage 1: tracking core, 27 Nov 2026)

- D177 supersedes D18's and D3's screen-on pilot and after-pilot native timing: pilot drivers use a standalone Android app (`driver-app/`) with screen-off tracking. The web driver app at `/driver` stays and is unchanged. §2, the D3 row, §23, §30, §31, A2 and RM14 say so; RM14 is reopened for Android.
- §23 holds the one cumulative table of method + path pairs the edge passes straight to the API for the app (21 pairs in stage 1), the body caps (64 KiB; 2 MiB on trip End), the driver-only rule, the trusted addresses, the session rules and the encrypted on-phone queue. §25.2 and §12 now name the allowlist as the third public part of the API, after health and webhooks.
- Edge and API: `Caddyfile` `@native_api`; the edge strips `X-Cardvert-Native-Client` everywhere and sets it only on that route; with it present the API refuses non-driver accounts at login (`403 DRIVER_APP_ONLY`, no session) and on every authenticated route. The edge has the fixed address `10.255.254.20`, trusted for login client-IP limits alongside the frontend's `10.255.254.10` (§10); registration trust is unchanged.
- §9 baselines are unchanged: no route or response schema changed, and `openapi.json` and `schema.d.ts` are byte-identical. The website's pure driver modules were split from Next-bound files so the app imports them instead of copying; web behaviour is unchanged.
- Launch gates are unchanged. Not yet proven: the owner's locked-phone trip, OEM battery behaviour, separate rate-limit buckets for two clients through the deployed edge, and a stable signing key.

## Amendment / changelog 1.181 - REQ-343 / D177 (standalone Android driver app, stage 2: jobs and installation photos, 29 Nov 2026)

- §23's allowlist table gains stage 2's 13 pairs (34 in all): the driver's job list, the active job, one job, accept, decline, stop, the artwork link, the installation-evidence policy, list and submit, and the driver file upload create, confirm and read. Each was checked against the backend routes; body caps are unchanged (64 KiB; 2 MiB on trip End only). Admin assignment and evidence routes, feedback and `analytics-summary` stay off the list.
- The app's Jobs tab, artwork view and installation-photo upload are described in §23 ("Stage 2"). The website's Jobs page rules, artwork checks and photo upload steps were split into `frontend/src/lib` so the app imports them; web behaviour and its tests are unchanged.
- §9 baselines are unchanged: no route or response schema changed. Launch gates are unchanged.

## Amendment / changelog 1.182 - REQ-343 / D177 (standalone Android driver app, stage 3: earnings, trip breakdown, holds and disputes, 30 Nov 2026)

- §23's allowlist table gains stage 3's 5 pairs (39 in all): the earnings summary and ledger, a trip's earnings breakdown, the driver's fraud holds, and a dispute on one hold. Each was checked against the backend routes; body caps are unchanged (64 KiB; 2 MiB on trip End only). Admin fraud and ledger routes, feedback and `analytics-summary` stay off the list.
- The app's Earnings tab, trip earnings page with holds and disputes, and Profile history are described in §23 ("Stage 3"). The website's money pages' rules and the trip page's reads were split into `frontend/src/lib` so the app imports them; one shared fixture set checks both apps show the same text. Web behaviour and its existing tests are unchanged.
- §9 baselines are unchanged: no route or response schema changed. Launch gates are unchanged.

## Amendment / changelog 1.183 - REQ-343 / D177 (standalone Android driver app, stage 4: help, notifications and profile, 30 Nov 2026)

- §23's allowlist table gains stage 4's 17 pairs (56 in all): the driver's complaints list, create, reference options, one complaint and a reply; the notification list, unread count, mark read and mark all read; and, for the profile screens, profile update (`PATCH`), the contact read, phone change (`PUT`) and verification request, the documents read and person-payee renewal, a vehicle's evidence submission, and the bank list. Each was checked against the backend routes and the website screens that call them; body caps are unchanged (64 KiB; 2 MiB on trip End only). Admin and advertiser complaint routes, advertiser notification preferences, admin phone-verification and document routes, WhatsApp consent, feedback and `analytics-summary` stay off the list; stage 5's pre-account calls are not added.
- The app's Help page, support conversation and notification bell are described in §23 ("Stage 4"). The website's complaint rules, complaint read states, Help pay line and notification paging rules were split into `frontend/src/lib` so the app imports them; web behaviour and its existing tests are unchanged.
- The app's Profile (details, document renewals with uploads and the bank list, phone change and verification, cars, native Change password) is described in §23 ("Stage 4"). The website's document upload core (`lib/files/document-upload.ts`), renewal rules (`lib/driver/document-renewals.ts`) and profile labels, schema and phone rules (`lib/driver/profile-views.ts`) were split into `frontend/src/lib`, and `lib/driver-agreement.ts` is now shared, so the app imports them; web behaviour and its existing tests are unchanged. Real-stack round trips of a document renewal (real MinIO and ClamAV) and of a phone change and verification run on the native route in the backend tests.
- §9 baselines are unchanged: no route or response schema changed. Launch gates are unchanged.

## Amendment / changelog 1.184 - REQ-343 / D177 (standalone Android driver app, stage 5: apply, onboarding and account setup, 30 Nov 2026)

- The app's Apply page and onboarding (application, new link, pasted application link, details with the bank check and uploads, car with uploads, the application states) are described in §23 ("Stage 5"). The website's application and new-link rules (`lib/apply/application-rules.ts`) were split into `frontend/src/lib` and `lib/apply/continuation.ts` is now shared, so the app imports them; web behaviour and its existing tests are unchanged. The driver agreement opens inside the app on Apply and Profile, replacing the interim website links. A real-stack round trip of the application and onboarding with captured mail (real MinIO and ClamAV) runs on the native route in the backend tests.
- The app's account setup (pasted set-up link, the website's set-password form, then sign in) and Android App Links for `/apply` and `/driver-account-setup` only are described in §23 ("Stage 5"). The website's account-setup rules and wording were split into `frontend/src/lib/auth/account-setup-rules.ts`; web behaviour and its existing tests are unchanged. The website gains `/.well-known/assetlinks.json`, which answers `404` until `ANDROID_APP_LINK_SHA256_FINGERPRINT` is set (blank in both env templates and the production Compose file); the app's intent filter is emitted only when the build sets `CARDVERT_ANDROID_APP_LINK_SHA256_FINGERPRINT`.
- §23's allowlist table gains stage 5's 11 pre-account pairs (67 in all): `register-driver`, `driver-onboarding-access/request`, the eight `driver-onboarding` calls (`continue`, `vehicles`, `account-name`, `person-payee`, `vehicle`, `files/uploads`, `files/uploads/{id}/confirm`, `files/{id}/status`, all `POST`) and `driver-account-setup/complete`. Each was checked against `app/api/v1/auth.py` and the website's call; body caps are unchanged. Near misses, malformed ids, alternate verbs, the other auth routes, admin, feedback and `analytics-summary` still go to the website (`tests/test_preprod_operations.py`).
- Registration rate limits trust the edge's fixed `/32` only (`DRIVER_REGISTRATION_RATE_LIMIT_TRUST_CLIENT_IP_HEADER=true`, `DRIVER_REGISTRATION_RATE_LIMIT_TRUSTED_PROXY_CIDRS=10.255.254.20/32`) in `docker-compose.production.yml`, `production.env.example` and `staging.env.example`; the frontend stays untrusted, so website applicants keep today's shared bucket. `scripts/release_contract.py` now requires exactly those values in the release environment and the rendered Compose model. No backend code changed: `registration_client_ip` already honoured these settings.
- §9 baselines are unchanged: no route or response schema changed. Launch gates are unchanged.

## Amendment / changelog 1.185 - REQ-344 / D178 (street map back to OpenFreeMap, 27 Nov 2026)

- D178 supersedes D174 and restores D170: the street map uses the keyless OpenFreeMap `liberty` style drawn with MapLibre. The CSP allows only `https://tiles.openfreemap.org` for fetches and images, and the release contract accepts only `https://tiles.openfreemap.org/styles/<name>` (`<name>` matching `[a-z0-9_-]+`) over https, with no port, userinfo, query or fragment. MapTiler is removed. The style's OpenFreeMap, OpenMapTiles and OpenStreetMap credit stays visible; a blank or failing style still shows the schematic map.
- Launch gates are unchanged.

## Amendment / changelog 1.186 - REQ-348 / D179 (driver app permanent signing key, 2 Dec 2026)

- D179: the real Android app (`com.terraxmedia.cardvert.driver`) is signed with one permanent key, held by the client's Expo account (project `cardvert-driver`) with copies in GitHub Actions secrets `ANDROID_RELEASE_*`. Builds stay in GitHub Actions; no EAS Build.
- New manual workflow `.github/workflows/driver-app-release.yml` (master only) builds the release package with App Links on, checks the signer against the pinned certificate fingerprint and the manifest's package and App Links, and uploads the APK. The pull-request `android_apk` job and its test key are unchanged.
- §23's App Links text: the website's `assetlinks.json` serves the permanent key's fingerprint for `com.terraxmedia.cardvert.driver`; `staging.env.example` and `production.env.example` carry both values. §9 baselines and launch gates are unchanged.

## Amendment / changelog 1.187 - REQ-349 / D180 (self-hosted Nigeria street map, 2 Dec 2026)

- D180 supersedes D178's provider: the street map is a Nigeria-only PMTiles archive built from the Geofabrik extract with a digest-pinned Planetiler image (`deploy/hetzner/build-nigeria-map.sh`), drawn by MapLibre through the `pmtiles` protocol (package `pmtiles` 4.5.0, registered once in `frontend/src/lib/map/config.ts`). The style is the pinned template `deploy/hetzner/map/style.template.json` (OpenFreeMap Liberty without its shaded-relief layer); fonts and sprites are copied once from OpenFreeMap. Outside Nigeria the map is blank.
- The edge serves `/map/*` from the read-only bind mount `${MAP_DATA_DIR}:/srv/map` (required in Compose and both env templates): `style.json` with `Cache-Control: no-cache`, everything else `public, max-age=86400`. The route sits before the website handler and is not on the native driver list. `scripts/release_contract.py` allows this one extra edge bind mount only read-only, at `/srv/map`, from an absolute directory named `map`.
- The CSP drops `https://tiles.openfreemap.org` from connect-src and img-src; map traffic is same-origin. The release contract accepts only `PUBLIC_ORIGIN + "/map/style.json"`.
- A build validates the archive (PMTiles v3 header, minimum size), fonts (all ranges, not gzip-encoded), sprites and the style's fetch URLs (only `<SITE>/map/`) before swapping `style.json` atomically. A failure leaves the live map untouched. Only the current and previous archives are kept. `/etc/cron.d/cardvert-map` rebuilds monthly; failures are only logged.
- §9 baselines are unchanged: no route or response schema changed. Launch gates are unchanged.

## Amendment / changelog 1.188 - REQ-346 / D181 (staff departments, round 1, 2 Dec 2026)

- D181: staff logins hold departments (Operations, Compliance, Finance, Customer Service, Super Admin) and every staff route and in-transaction staff check names a capability from `app/core/staff_access.py` (39 capabilities). §6.3 gains the model, the route gate, the in-transaction recheck, the seven mixed routes, staff management with the last-Super-Admin rule, and `GET /me`'s `staff` field. §12 adds the department gate, `FORBIDDEN_DEPARTMENT` and `audit_events.actor_departments`; the full activity log is Super Admin only (§6.4.9).
- §16.3: automatic payout alerts belong to Finance, Operations or Super Admin by kind; a payment run stops if its preparer or approver loses Finance before it is sent. §20 and §20.4: staff notices go to the owning department (`notifications.staff_department`), falling back to Super Admin; budget warnings go to all staff; complaints notify Customer Service.
- §27.5: the new staff shell and workspace structure (`/admin` Overview from `GET /admin/overview-summary`, four workspace homes, Administration with Staff, Activity and System), the shared work-source registry `app/services/work_sources.py`, and the removal of `/admin/settings`. §30 adds the placement row.
- Migration `0124_staff_departments` adds `users.staff_departments`, `audit_events.actor_departments` and `notifications.staff_department`, and makes every human staff login Super Admin; the two automatic accounts hold none.
- §9: all three baselines moved together (new `GET /admin/overview-summary` and `GET /admin/users/{user_id}`, the `staff` field on `/me`, `staff_departments` on user reads and writes, `actor_departments` on audit events, new badge source ids); the generated inventory above shows 285 operations under `/api/v1`, 149 of them staff routes. Launch gates are unchanged.

## Amendment / changelog 1.189 - REQ-346 / D182 (Compliance and Operations, round 2, 2 Dec 2026)

- D182: §27.5 gains the Compliance Reviews queue and the Operations workspace (Today, Campaigns, Drivers, Cars), the server list filters behind every count, the work-source changes (`people`, `jobs_to_start`, `changes_funding`; `paused` removed) and the record activity read `GET /admin/activity`.
- §18: accepted jobs with approved installation photos start automatically from the `sweep_ready_assignment_starts` cron through the staff activation transaction (amends D116); offers need an active driver login.
- §23: the set-up link is issued by the approval decision (amends D28); suspend and restore rules; the car approval end date is derived from recorded document expiry when none is entered (amends D31); the application-scoped decision routes are removed.
- §27.5 (D55): the operational staff Resume, `POST /admin/campaigns/{id}/resume` and its service are removed; budget pause and Finance's restart are unchanged.
- §12/§20: GPS-rate and GPS-telemetry alerts move from Operations to Super Admin.
- §23/§27.5: staff add a driver by starting an application (`POST /admin/drivers`, superseding D62); `POST /admin/users` is staff-only, `POST /admin/drivers/{user_id}/profile` is removed and a role change to driver is refused. Staff cancel on an offered job withdraws the offer; offers and recommendations use acceptance's booking rule; photo decisions are refused on closed campaigns and jobs.
- §9: all three baselines moved together (new `GET /admin/activity`, `GET /admin/operations-summary`, `GET /admin/trips` and `POST /admin/drivers`; new list filters and row fields; removed: the campaign resume route, the two application-scoped decision routes and the driver-profile attach route). No migration. Launch gates are unchanged.

## Amendment / changelog 1.190 - REQ-346 / D183 (Finance and Customer Service, round 3, 3 Dec 2026)

- D183: §27.5 gains the Finance workspace (Dashboard, Advertiser payments, Driver payouts), the Customer Service workspace (Inbox, Companies), the rebuilt campaign Money tab, the company page and the work-source changes (`to_pay`, `failed_payments`, `to_invoice`, `to_fund`, `refunds_due`, `cancellation_requests`, `invites`; `batches` removed; `oldest_at` on every source). The REQ-257 Money page and the remaining old staff pages are removed.
- §16.3: Finance pays in one step (`POST /admin/payout-batches/pay`, the confirmed total checked under the reservation locks) and retries a provider-verified failed line once per failure to the current checked account, the same destination included (amends v1.92). The staged run commands and run reads are removed; RM10's per-line state machine and finality are unchanged. A never-sent payment whose payer lost Finance is cancelled instead of left stopped (amends D181(f)). Pay and Retry record a fixed reason (amends D112).
- §15: the invoice is issued automatically on acceptance, with a one-step staff issue as the fallback, replacing the draft and issue routes; recording funding applies waiting changes after revalidation; a funding approval compares the active allocations behind the previous authority; a cancelled job's reservation falls to what its trips earned once each has its pay posted or a definitive zero-pay outcome.
- §20.4: cancellation requests are Operations' to decide (cancel, or Keep running); Customer Service cannot resolve one while Operations holds it; the staff surface is the Inbox.
- §23/§27.5: enquiry conversion sends the login invite in the same step (amends D130); enquiries can be closed. Migration `0125_campaign_enquiry_closed` adds `campaign_enquiries.closed_at`; `0126_automatic_invoice` makes `invoices.created_by_user_id` nullable and lets an automatically issued invoice carry no issuer (audit rows have no actor and `issued_automatically: true`; record activity names actor-less rows "Cardvert", D38), and relaxes the cancellation and refund-settlement checks so a refund-due cancellation before full funding carries no funding time and no eligibility end.
- §9: all three baselines moved together (new and removed routes as listed in D183; new list filters and row fields); the generated inventory above carries the operation counts. Launch gates are unchanged.

## Amendment / changelog 1.191 - REQ-353 / D184 (refused and unconfirmed driver payments, 4 Dec 2026)

- D184: §16 records that a refused payment ends after the provider confirms no transfer exists, the hourly check of payments still sending, and the stored failure reason. Overpayments stay refused; no credit is kept.
- Migration `0127_payment_loose_ends`: `provider_message` on submission observations; `failure_reason` on provider events and reconciliation events; a claimed instruction may be cancelled after a refusal.
- §9: `failure_reason` on payout-line rows and the provider's message on payment alerts; all baselines moved together. The worker gains one hourly cron job.

## Amendment / changelog 1.192 - REQ-354 / D185 (Customer Service screens on a phone, 4 Dec 2026)

- D185: §27.5 moves Enquiries into the Inbox as its fourth tab and makes Companies a directory with a "Needs an invite" block; the `enquiries` work source counts on the Inbox and links to `/admin/customer-service?tab=enquiries`, and `invites` links to `/admin/companies`. `/admin/companies?tab=enquiries` and the Login filter are removed with no redirect. The company page shows one status in words, named buttons and, before its login ever worked and while it has nothing else, only its details.
- §1.2/§23 (amends D130): the advertiser invite lasts 7 days; staff are offered an invite only when the login is none or expired; the server's replacement and revocation of an older invite are unchanged. The invite email states no duration.
- Shared UI: every dialog has a corner Close (X); form controls are 16px on phones; staff phone titles, row text and spacing are set in the staff styles. Desktop layout is unchanged apart from company names shown as links, named buttons on the company page and the X.
- §9: the only contract change is the default `message` of `AdvertiserLoginInviteRead` ("It works once, for 7 days."); `openapi.json`, the snapshot and `schema.d.ts` moved together. No migration, no new endpoint. Launch gates are unchanged.

## Amendment / changelog 1.193 - REQ-355 (every staff department on a phone, 5 Dec 2026)

- §27 staff screens, presentation only (no API, rule, money or access change). Under 640px: staff lists are two-line rows (`DataTable stack="rows"`), the lead name that opens a record is link-coloured with a chevron, filter chips scroll on one line, figure tiles sit two per row, a list's search field and its Search button share the first line, the page header names the department above a title that does not, and the Feedback button on `/admin` is a 44px round button with page padding that lets the last row scroll clear of it.
- Record actions: up to two secondary actions are named buttons and three or more go under More (`lib/staff/named-actions.tsx`), on campaign and driver pages and on a driver's cars; the two answers to an open cancellation request are not counted.
- Customer Service Inbox: each conversation row shows the name with a Driver or Company tag, the age, the topic in words and two lines of the message; every existing filter is kept.
- Finance dashboard "Money out" rows say what kind they are; an alert with no named driver reads "Payouts alert · … on <day>".

## Amendment / changelog 1.194 - REQ-356 (Pay states drivers and payments apart, 7 Dec 2026)

- §16.3 Paying by hand, presentation only: selection, amounts, reservation, approval, submission and replay are unchanged. Each pay entry with cash left after money owed back is one payout line and one bank transfer, so staff now see drivers and payments as separate figures: the confirmation says how many separate payments will be sent when it is not one for each driver, and the result names the drivers paid, the total and the payments.
- §9: `PayableDriverRead` gains `payment_count` (entries of the row with cash left after recovery, counted beside the row total) and `PayoutPaidRead` (Pay and Retry) gains `driver_count` (distinct drivers on the stored lines; 0 when nothing is queued, 1 for a retry). `openapi.json`, the snapshot and `schema.d.ts` moved together. No migration, no new endpoint. Launch gates are unchanged.
