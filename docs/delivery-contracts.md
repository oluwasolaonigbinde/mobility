# Live Delivery Contracts

This is the binding detail for the package and checklist entries in [progress.md](progress.md). `progress.md` alone controls execution, status, dependencies and external gates. Update these criteria with the owning package when requirements change.

Closed package cards and checklist specifications (status `DONE`) are kept verbatim in [archive/delivery-contracts-closed.md](archive/delivery-contracts-closed.md); `scripts/validate_progress.py` reads both files.

## Package contracts

## Executable package contracts

Closed cards PKG-01, PKG-02, PKG-04 to PKG-07 and PKG-10: [archive](archive/delivery-contracts-closed.md#closed-package-contracts).

### PKG-03 — commercial contracts and billing

- **Owns:** checklist 19–27. Commercial terms, receipts, invoices, funding,
  payment adapters, corrections and budgets share one canonical money model.
- **Package plan (activated 24 Aug 2026, canonical branch `feat/pkg-03`):**
  the controller serializes W2-00A → W2-00D → W2-00B → W2-01A → W2-01B →
  W2-00C → W2-01C → W2-01D → W2-01E under one campaign/commercial lock
  order and a migration chain beginning after `0031`. Domain work stays behind
  one controlled public-contract integration that moves all three §9 baselines
  in the same commit and reruns the required R14-B fixtures. The controller is
  the only implementation, migration, contract and authority-document writer;
  read-only specialists review the money/tax/concurrency/provider checkpoints.
  Provider-neutral W2-01C and policy-neutral W2-01E seams may build; missing
  provider credentials and production budget values gate live use, not that
  synthetic/configurable implementation. The complete plan
  received one clean-context plan review; all material post-build corrections
  are committed in `f347b37` and `8272b32`, with deterministic browser evidence
  finalized in `86d9934` and a final no-history consolidated review PASS. The
  later Extended-Pro correction range from `a8fa4e0` was implemented in
  `d146140`: receipt/start chronology, allocation-scoped refund conservation,
  correction retry identity, rendered-prefix invoice numbering and
  campaign/terms currency serialization received one consolidated no-history
  review, one focused race correction and final PASS.
- **Closure (24 Aug 2026):** migration head
  `0042_invoice_number_prefix_sequence`; the original 874-backend/193-frontend
  package baseline plus focused PostgreSQL reversal/start, refund, retry,
  numbering, migration and currency-race evidence pass. The single correction
  aggregate exposed only three historical migration/seed harness expectations;
  those were isolated at their owning revisions, corrected and rerun green.
  Ruff, contract drift, lint/typecheck, 193 frontend tests, production build and
  8 fresh-head isolated desktop/mobile billing journeys pass; the final
  independent review verdict is PASS. W2-01C remains
  `BLOCKED — EXT-PAYMENT-PROVIDER`; W2-01E is now complete under a
  configurable/provider-neutral contract. Issuer, production budget policy and
  real commercial values remain fail-closed live-use gates.
- **Owner build-entry correction (26 Aug 2026):** W2-01E was incorrectly
  represented as impossible to build while `EXT-BUDGET-POLICY` is missing.
  The missing live values remain MISSING and cannot be invented, but they do
  not prevent configurable/provider-neutral implementation.
- **W2-01E checkpoint evidence (26 Aug 2026):** migration `0064` expands the
  append-only budget record with policy/revision/source identity, advertiser
  billing-fact basis, thresholds, alert/pause/resume authority and immutable
  campaign transitions. Confirmed unreversed allocations, or the production
  obligation after actual start, are the only spend inputs; payout/driver cost
  is absent. Receipt allocation, reversal, evaluation, pause and audited admin
  resume share one campaign lock order. Exact retries reuse evaluations,
  transitions and outbox keys. Default production configuration persists only
  `EXT-BUDGET-POLICY` blocked evidence; explicit synthetic test policy drives
  alert/pause/reversal/resume tests. Real PostgreSQL migration, autogenerate and
  funding-versus-worker race checks pass. `EXT-BUDGET-POLICY` remains MISSING
  and no live threshold or approval is claimed. With W2-01C still externally
  blocked, PKG-03 has no runnable unfinished row.

### PKG-08 — governed reporting and pilot readiness

- **Owns:** checklist 65–68. Governed map/report output, bounded exports,
  client-owned environment and the full acceptance suite form the launch gate.
- **Package plan (activated 28 Aug 2026, canonical programme line
  `feat/pkg-04-build-first`):** W4-02A first composes existing governed
  measurement runs, disclosure controls, safe map labels and conditional ROI
  into the admin/advertiser report experience. W4-02B then issues bounded,
  reproducible CSV/PDF artifacts from that frozen authority. W4-03A remains a
  client-owned live environment gate after its provider-neutral preparation is
  exhausted; W4-03B assembles the synthetic acceptance machinery while leaving
  real permits, providers, approved methodology and pilot facts fail-closed.
  The production basemap account/licence is a live-release gate and does not
  block provider-neutral/local W4-02A implementation. Each checkpoint receives
  focused verification; Package 8 receives one aggregate gate and one
  consolidated review at honest closure.
- **W4-02A evidence (DONE 28 Aug 2026):** commit `c7d5945` composes advertiser
  Campaign Performance Analysis and governed map output from one immutable
  measurement run/result/score/zone provenance chain. Performance-only runs
  contain no ROI text; a financial result appears only when the frozen run and
  result carry the complete approved method/input decision. Advertiser geometry
  is limited to disclosure-cleared ranked targets, while suppressed, stale,
  empty, unavailable, inconsistent, role and tenant failures expose no map or
  report value. The local MapLibre default is provider-neutral and bounded by a
  fail-closed readiness timeout; no production basemap claim is made. Admin
  monitoring retains purpose-scoped raw-route authority and gains complete
  run/formula/source provenance. The checkpoint passed 21 focused frontend
  tests, typecheck, scoped lint/format and production build; 54 focused PostGIS
  tests and Ruff; a synthetic browser journey spanning performance-only,
  qualified synthetic ROI, unavailable map, cross-tenant 404 and role denial;
  and one clean-context privacy/measurement/maps review PASS after lineage,
  ranking and provenance corrections. No API schema, generated contract,
  database model or migration changed. Evidence is recorded in
  `docs/pkg-08-w4-02a-governed-maps-report.md`; `EXT-BASEMAP`,
  `EXT-REPORT-METHOD` and `EXT-LEGAL-PRIVACY` remain live gates.
- **W4-02B evidence (DONE 28 Aug 2026):** commit `26f5e22` adds migration
  `0071` and one immutable, versioned report-issuance/artifact authority for
  deterministic CSV/PDF generation from a frozen W4-02A measurement decision.
  Request replay, concurrent version allocation, worker lease/recovery,
  partial-object failure, append-only reissue, current authorization and
  privacy/method rechecks, hash/tamper detection, renderer bounds and private
  stored-file download all fail closed. Performance-only artifacts contain no
  ROI wording; conditional financial output requires the qualified frozen
  `INCLUDE` decision, and person/segment export remains disabled. The corrected
  checkpoint passed 86 focused backend/PostgreSQL tests with one skip, a real
  MinIO conditional-write race, 14 report UI/BFF tests, 99 preserved R14-B
  fixtures, typecheck, scoped lint/format, production build, byte-stable
  regeneration of all three synchronized §9 baselines, and structural plus
  rendered visual PDF inspection. One clean-context privacy/measurement/
  security review returned PASS after exact-retry, status-time authority,
  stored-file immutability and provider-boundary corrections. Evidence is in
  `docs/pkg-08-w4-02b-bounded-issuance.md`. `EXT-REPORT-METHOD` and
  `EXT-LEGAL-PRIVACY` continue to gate live issuance.
- **W4-03A provider-neutral preparation evidence (28 Aug 2026):** commits
  `4db90d4` through `2d83d3d` add fail-closed production configuration and edge
  contracts, pinned release dependencies and images, structured redacted
  observability, health/readiness, deterministic release/failure-stop,
  encrypted database/private-object backup, isolated restore and previous-image
  recovery procedures. The exact-tip focused suite passed 65 tests; the
  pre-production gate passed 91 tests; the unsafe-input slice passed 38 tests;
  the production-like rehearsal passed migration, repeated restore,
  object-version cleanup, recovery, bounded load and deliberate traffic
  fail-stop. A narrow final `$minimal-change-review` returned PASS after
  storage-host, proxy-trust, backup-output and multicast corrections. Evidence
  is in `docs/pkg-08-w4-03a-preparation.md` and
  `docs/w4-03a-release-operations.md`. Checklist W4-03A remains TODO for the
  approved client-owned environment, `EXT-STAGING-APPROVAL` and
  `DV-STAGING-LIVE`; no live deployment is claimed.
- **W4-03B-P1 gate-evaluator evidence (28 Aug 2026):** commit `79f7837`
  adds one read-only command that evaluates the six §35.3 gates from committed
  progress/architecture/decision authority plus a bounded runtime-claim
  allowlist. Current authority produces six ordered `BLOCKED` lines and exit
  `1`; a fully complete synthetic fixture produces six `PASS` lines and exit
  `0`; malformed or contradictory claims fail closed with exit `2` and a
  sanitized diagnostic. The focused suite passed 17 tests plus lint,
  compilation and delivery-control validation. A clean-context
  `$minimal-change-review` found no scope defect and requested four additional
  regression cases, which pass at the integrated tip. No authority document,
  runtime business logic, provider state or external/live evidence changed.
- **W4-03B-P2 synthetic-journey evidence (28 Aug 2026):** commits `c68d9a1`
  and `cb77eef` add one correlated Abuja acceptance command spanning synthetic
  advertiser/admin setup, screen-on PWA and GPS simulation, measurement,
  Campaign Performance Analysis, qualified synthetic conditional ROI,
  aggregate contextual activation, a frozen payout instruction and
  incident/recovery conservation. The command passed its backend and
  mobile-Chrome path and accepted only the evaluator's six exact ordered
  `BLOCKED` lines; forged approval, cross-tenant access, provider calls, live
  GPS, report issuance and changed recovery receipts fail closed. Ten focused
  pytest checks, the preserved W4-01C proof and scoped Python/frontend static
  checks passed. One clean-context `$minimal-change-review` requested a single
  bounded correction restoring shared fixture defaults, making advertiser-first
  setup W4-03B-specific and adding missing red evidence. W4-03B remains TODO;
  no external/live gate or provider state changed.
- **W4-03B-P3 target-area coverage evidence (28 Aug 2026):** commits `b65a815`
  and `f99fd73` implement the adopted synthetic/test-only formula as the
  geography area of the union of clipped, disclosure-cleared qualifying fixed
  cells divided by the frozen target-zone area. Immutable provenance binds
  tenant, campaign, complete half-open period, zone/grid revisions, cell
  identity/geometry, disclosure and qualifying references, and a canonical
  hash. The Abuja golden fixture deterministically produces `62.500000%`; 22
  focused PostGIS tests cover union/overlap, clipping, scope, disclosure,
  omission, geometry, replay and the below-target case, while seven existing
  methodology/disclosure tests and scoped static checks pass. One transient
  database-connection timeout passed on its single focused retry. The sole
  clean-context `$minimal-change-review` requested one bounded grid-authority
  and duplicate-evidence correction. No public contract or §9 baseline moved;
  `EXT-REPORT-METHOD` and all privacy/live gates remain MISSING.
- **W4-03B-P4 local load/reproducibility evidence (28 Aug 2026):** commit
  `63beccf` adds one provider-neutral command for the confirmed synthetic Abuja
  cohort (10 vehicles, five advertisers, nominal 92 days compressed to ten
  samples per operation). It records nearest-rank p50/p95 for Campaign
  Performance Analysis, governed heatmap provenance and report-worker artifact
  pairs against explicitly synthetic-only 2,000 ms regression ceilings, plus
  deterministic input/result/CSV/PDF hashes. The stable run passed with all 35
  focused tests and scoped Ruff checks; timeout, threshold, operation, network,
  drift, coverage and renderer failures are fail-closed and sanitized. One
  clean-context `$minimal-change-review` requested a bounded command-level
  sanitized-error correction. The harness preserves the six exact live-gate
  blockers and claims no production SLO, burn-in, provider or external action.
- **Package 8 consolidated review/correction (28 Aug 2026):** the independent
  review of `1e194cf..295cb7d` passed the aggregate synthetic journey, local
  load/reproducibility commands, delivery control and synchronized §9
  baselines, and found no unrelated scope. Its sole P1 was production edge and
  storage acceptance of special-use host authorities. Commit `cc4cd13` rejects
  every edge IP literal and reserved DNS family, applies the DNS rule to
  storage while preserving intentional RFC1918 private storage, reconciles the
  W4-03A evidence record, and passed 42 focused boundary tests, an 80-test
  release-environment selection, scoped Ruff/diff checks and one clean-context
  `$minimal-change-review` PASS. W4-03A/B are now provider-neutral/synthetic
  complete and external/live-only; neither checklist is marked DONE.
- **Closure:** every §35 gate is evidenced; restore, security, load, report
  reproducibility and end-to-end pilot simulation pass.

### PKG-09 — controlled pilot, training and handover

- **Owns:** checklist 69–71. Training is rehearsed before a controlled pilot;
  stabilization evidence then closes support, ownership and roadmap handover.
- **Package plan (activated 28 Aug 2026):** W4-04A-P1 first authors role-task
  inventories and operator procedures from built admin/advertiser/driver
  surfaces. W4-03C-P1 then prepares pilot telemetry, rollback, payout/report
  replay, incident and evidence-capture templates and exercises them only with
  synthetic data. W4-04B-P1 finally assembles the documentation index, RACI
  role skeleton, support/SLA/escalation templates, external/deferred risk
  register and evidence-linked roadmap. These internal preparation checkpoints
  do not satisfy their parent checklist rows: facilitated rehearsal, approved
  users, live pilot telemetry, named owners, credential handover and sign-off
  remain external/live gates. Each checkpoint receives focused verification;
  Package 9 receives one consolidated review after preparation stabilizes.
- **W4-04A-P1 role-training preparation (28 Aug 2026):** commit `c182181`
  adds actual-route admin/advertiser/driver task inventories, six-domain
  operator procedures and a deterministic local-link, command, role, coverage
  and false-live-claim audit. Six focused tests, the documented audit command,
  Python compilation and diff checks pass. The single clean-context
  `$minimal-change-review` found unresolved `python` command references; the
  bounded correction standardizes `python3`, validates interpreter availability
  and reruns the affected evidence. Facilitated rehearsal, user acceptance and
  live operation remain unclaimed; `EXT-RELEASE-ENV`,
  `EXT-STAGING-APPROVAL` and `EXT-OPERATIONS-OWNER` remain missing.
- **W4-03C-P1 pilot-operations preparation (28 Aug 2026):** commit `1ae55da`
  adds a six-domain operations pack for telemetry/readiness, rollback,
  payout/report replay, incident response and evidence capture, plus a
  deterministic synthetic exercise matrix and focused guard. The validator
  CLI, seven validator tests, thirteen synthetic exercises, Python compilation,
  scoped Ruff and diff checks pass; the clean-context
  `$minimal-change-review` returned PASS with no findings or evidence gaps.
  No deployment, payment, provider, physical-device, user or pilot action was
  performed. `EXT-RM2-POLICY` and `EXT-PILOT-FACTS` remain PRESENT; every other
  W4-03C external/live prerequisite remains MISSING.
- **W4-04B-P1 handover preparation (28 Aug 2026):** commit `ddbd576` adds
  an evidence-linked documentation index, placeholder-only role/RACI and
  support/SLA/escalation templates, exact external/deferred risk register,
  credential-custody checklist and evidence-linked post-MVP roadmap. The
  focused audit reports six files, 29 external gates and three deferred
  validations; thirteen focused tests, Python compilation, scoped Ruff and
  diff checks pass. Its single clean-context `$minimal-change-review` returned
  FIX for three bounded audit/coverage findings; those were remediated and the
  affected evidence rerun under the no-loop rule. No credential, account,
  owner, acceptance, handover, deployment or live-pilot claim was created.
- **Package 9 consolidated review/correction (28 Aug 2026):** the independent
  review of `e307b30..803155e` returned FIX only for a missing placeholder-only
  backup schedule, cross-pack role vocabulary drift and training/pilot guards
  that duplicated gate truth. Commit `9095725` adds the indexed backup schedule,
  canonicalizes roles without collapsing incident/security or payout
  maker/checker/reconciler duties, and derives training/pilot gate checks from
  `docs/progress.md`. The correction received `$minimal-change-review` PASS;
  all three validator CLIs and 31 focused tests pass after integration. The
  remaining queue is external/live-only and no EXT/DV state changed.
- **Closure:** accepted operating materials, monitored pilot evidence, known
  risks/deferments and named owners agree with repository truth.

## Checklist item specifications


Every card below is binding at outcome level. Before implementation, the active
agent expands the card into the delivery contract required by root AGENTS.md
and obtains the named independent reviews. Shared public contracts, schemas,
migrations, auth, money state, privacy controls and global lifecycle changes
remain single-owner and serialized.

Legacy names are aliases only: **S2** ≈ MNY-08A/B/C + MNY-09A; **S3** ≈
MNY-03A + MNY-10A/B/C + MNY-11A; **S5** ≈ the W2-01A billing opener. These
names never authorize work or replace the package queue.

Closed specifications: [archive](archive/delivery-contracts-closed.md#closed-checklist-item-specifications).

### W2 commercial and operations

#### W2-01C — gateway adapter and webhook ingestion

- **Scope / authority:** payment provider port, fake/manual adapter, selected
  provider checkout/verify, signed public webhook event log and async worker
  (§13–15.4, Q3, RM13a). The provider is Paystack (client answers item 7,
  D165); its adapter and Test Mode checkout are built. Live use awaits the live
  key, production domain and approval (`EXT-PAYMENT-PROVIDER`).
- **Acceptance:** bad signature rejects; duplicate event is a no-op; request
  path only records/enqueues; retry converges to one receipt/allocation.
- **Verify / review:** signature/replay/enqueue/worker idempotency and sandbox
  simulation when credentials exist; security/money/deployment review.

### W4 production PWA, launch and handover

#### W4-03A — client-owned release environment

- **Scope / authority:** approved client account/domain gets hardened release
  candidate with secrets, object storage, managed PostGIS verification, TLS,
  observability and rollback/recovery (§25/§26, RM17, Q29/Q32).
- **Acceptance:** config/secrets/edge exposure pass; migrations roll; encrypted
  off-host backup restores; release smoke/load/security checks pass.
- **Verify / review:** deployment, rollback, restore, exposure scan and full
  smoke; independent deployment/security/data-loss review.

#### W4-03B — pilot gate and acceptance suite

- **Scope / authority:** Mechanically evaluate G-money, G-GPS, G-commercial, G-advertiser and G-pilot. Keep company/commercial facts, approved live estimate methodology (EXT-REPORT-METHOD), manual-request/legal/privacy rules, restoration, provider/settlement, D19 permits and D18/D20 pilot facts as gates.
- **Acceptance:** Synthetic advertiser → admin → PWA → GPS → measurement → Campaign Performance Analysis → payout instruction → incident/recovery passes or names an explicit blocker. Abuja, ten cars, five paying advertisers, three months and the existing at-least-60% target-area goal remain facts, not execution evidence.
- **Verify / review:** Run whole-system acceptance and gate-contradiction tests; independent privacy/money/security/operations review. Removed display-proof/phone/ad-platform gates, contextual activation and conditional ROI stages by D108/D109/D115/D117/D118 (REQ-210/211/214/216/217).

#### W4-04A — role-based onboarding and training

- **Scope / authority:** admin, advertiser and driver materials cover real
  release-candidate flows; operator rehearses privacy, KYC, fraud, payout,
  reporting and incident procedures (D11, proposal Month 5).
- **Acceptance:** fresh users complete role tasks; every link/command/
  escalation path works and acceptance is recorded.
- **Verify / review:** facilitated usability and operator rehearsal;
  operations/privacy/money review.

#### W4-03C — controlled pilot and stabilization

- **Scope / authority:** only after W4-03B and W4-04A, approved pilot users run
  the D18 three-month Abuja cohort with GPS/battery/queue/report/payout/support
  telemetry, incident and rollback criteria. Developer supports initial pilot
  operations while training Somto's team (Q30/Q31/Q33).
- **Acceptance:** sampled reports reproduce; payouts reconcile; problems do
  not silently change policies/formulas; acceptance/deferment register signed.
- **Verify / review:** burn-in, incident/support records, report replay,
  payout reconciliation and rollback drill; operations/privacy/money review.

#### W4-04B — handover, support and roadmap closure

- **Scope / authority:** system/deployment docs, RACI, credential handover,
  backup schedule, support SLAs/escalation, known risks/deferments and
  evidence-linked post-MVP roadmap (D11, proposal final outcome).
- **Acceptance:** named owners accept artifacts; restore/incident handover is
  rehearsed; proposal/architecture/decisions/progress/repository agree.
- **Verify / review:** documentation link/command audit, ownership sign-off
  and independent architecture/operations closure review.

## Coverage proof

| Source requirement | Complete owning path |
| --- | --- |
| RM1, RM3, RM4, RM5 | Already built; preserved and inherited by R14-B/W4-01B |
| RM2 | FND-02A/B |
| RM6 | MNY-06A/B/C |
| RM7 | FND-07 |
| RM8 | MNY-08A/B/C + MNY-03A |
| RM9 | MNY-09A + W2-03C/D/G + W3-03 + W4-01 |
| RM10 | MNY-10A/B/C |
| RM11 | MNY-11A |
| RM12 | W2-00A/C + W2-03D/E |
| RM13 | W2-00B + W2-01B/C/D + W2-03D/F |
| RM14 | Deferred by D18, then reopened by D177: the standalone Android driver app (REQ-343) is built beside the production PWA, whose proof R14-A/B + W4-01A/B/C/D own |
| RM15 | W3-00A/B/C + W4-02A/B |
| RM16 | W3-00D/E + W3-01/02 + W4-02A/B |
| RM17 | R14-A/B + R17-A + W4-03A/B/C |
| RM18 | MNY-10A + W2-02A/B/D/E + W3-04B/C + W4-01/03 |
| Proposal A — admin | W1 money operations + W2 admin queues + W3 monitoring + W4 reports/training |
| Proposal B — advertiser | W2-00D company profile + W2 commercial/creative/campaign flows + W3 retargeting/analytics + W4 reports |
| Proposal B advertiser registration exclusion | Operator-led advertiser/org onboarding per D1; public advertiser self-serve is proposal §8 post-MVP |
| Proposal C — driver pilot client (D18 override) | W3-03/04A/B/C + W4-01A/B/C/D production PWA; native background client is Phase 2 |
| Proposal D — analytics/impressions | Built engine + W3-00D/E + W3-01C/D + W3-02 |
| Proposal E — driver payouts | Built payout v2 history + MNY-06 (`payout_v3`)/08/03/10/11 + W2 earning gates |
| Proposal F — heatmaps/reporting | W3-00C/D/E + W3-02B + W4-02A/B |
| Proposal G — retargeting | W3-01A/B/C/D + W3-02B + W4-02A/B |
| §30 advertiser/admin password reset | W2-04D |
| §30 WhatsApp opt-in / phone verification | W2-04D; W2-04C consumes only verified active consent |
| §30 driver vehicle-profile ownership | W3-04C backend/review + W4-01C PWA integration |
| Pilot and handover | R17-A + W4-03A/B/C + W4-04A/B |
