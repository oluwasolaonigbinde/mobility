# Deployment templates — Hetzner, self-hosted map, ClamAV and Postmark

**Templates only (D44/D68, REQ-049/117). Not deployed or provider-verified.**
No accounts, servers, buckets, keys or DNS records were created. Every secret
is blank. Applying anything needs separate owner approval in Terrax-owned
accounts (REQ-050); app address remains REQ-033/043 and legal residency REQ-032.

| Artifact | Purpose |
| --- | --- |
| `production.env.example`, `staging.env.example` | Complete release settings; secrets and map key blank; D92 budget alerts use fixed 80/95/100 defaults |
| `docker-compose.production.yml`, `Caddyfile` | Standalone pinned-image release; sole public TLS edge, private API/worker/PostGIS/Redis/ClamAV |
| [Hetzner notes](../deploy/hetzner/README.md) | Provider binding and operational gates |
| [Hetzner S3 CORS](../deploy/hetzner/s3-cors.json) | Exact approved browser origin, GET/POST presigned access |
| `tests/test_deploy_templates.py` | Blank secrets, disabled policies, narrow CSP and scanner contract |

Render Blueprint, AWS IAM/KMS and Mapbox instructions have been removed.
Postmark stays; bank/NIN encryption uses Cardvert's supplied key ring, not a
provider KMS. No region or recurring-spend choice is made here.

## Staging invoice issuer (D141 / REQ-263)

Owner, 27–29 October 2026: local, test and staging may issue invoices from
realistic synthetic issuer facts. Built on integrate/req252-264 (`3abcc85b`);
full CI and merge remain pending. This setup does not authorize a deployment.

1. Set `ENVIRONMENT=staging` and
   `INVOICE_ISSUER_EXTERNAL_INPUT_REFERENCE=cardvert-synthetic-issuer` in the
   staging configuration.
2. An authenticated admin POSTs `/api/v1/admin/invoice-issuer-profiles` with
   the following `SYNTHETIC_ISSUER_FACTS` payload from
   `app/seeds/demo_authority.py`, plus `verification_status=synthetic`:

   ```json
   {
     "legal_name": "Terrax Media Company Ltd",
     "tax_identification_number": "2521515778093",
     "company_registration_number": "8688553",
     "registered_address": "73 Lome Crescent, Wuse Zone 7, Abuja",
     "country_code": "NG",
     "invoice_wording": "Vehicle advertising",
     "numbering_prefix": "TXM",
     "external_input_reference": "cardvert-synthetic-issuer",
     "contact_phone": "07074200080",
     "contact_email": "terraxmediacompany@gmail.com",
     "bank_name": "Moniepoint",
     "bank_account_name": "Terrax Media Company Ltd",
     "bank_account_number": "0000000000",
     "verification_status": "synthetic"
   }
   ```

3. Restart the API with that configuration after the separately authorized
   staging change.
4. As Finance, open Advertiser payments › Invoices › To issue (or a campaign's
   Money tab with accepted terms) and check that **Issue invoice** appears.

Issued invoices use the normal prefix and layout: no `TEST-` prefix or Test
invoice label. Synthetic and verified profiles share one number series per
prefix. Rehearsal and production never permit synthetic issuance and remain
fail-closed until verified D42/Q28 issuer facts and accountant authority exist.
The gate evaluator treats a set issuer reference as the Q28 claim only in
production; staging synthetic setup does not close that external input.

## Disposition of Batch F's 13 gaps

“Falls away” means a superseded template mismatch, never live deployment proof.

| Gap | W1B disposition | Remaining evidence/action |
| --- | --- | --- |
| 1 — no Render security edge | Falls away: existing Caddy sole entry and security/forwarding headers | Approved public-edge security rehearsal |
| 2 — private webhooks/health unreachable | Falls away: existing Caddy health/webhook routes | Public webhook delivery/recovery under W2-01C |
| 3 — Render Redis plaintext/auth mismatch | Falls away: authenticated TLS-only bundled Redis | Certificates, release smoke and restore evidence |
| 4 — generated database URL/PostGIS | Falls away: pinned bundled PostGIS and explicit asyncpg verified TLS | External TLS inputs and deployment proof |
| 5 — Mapbox/MapLibre and CSP | Template mismatch closes: self-hosted Nigeria map served same-origin at `/map/` (D180); the CSP names no map host | Real tile/sprite/glyph browser rehearsal |
| 6 — Render release lifecycle | Falls away: existing standalone Compose release/backup/restore/recovery | Host rehearsal, off-host backup scheduling, restore/compatibility evidence |
| 7 — application keys outside AWS KMS | Still open: D44 key ring remains; no KMS claim | Production custodian, injection, rotation/recovery, EXT-KMS-CUSTODY |
| 8 — long-lived AWS key | AWS-specific mismatch falls away; Hetzner credentials remain long lived | Dedicated project or reviewed per-key bucket policy, injection and rotation |
| 9 — retention | Still open | REQ-032 legal retention/DSR; FILE_KYC_RETENTION_DAYS blank |
| 10 — ClamAV sizing/startup | Partly addressed: private service, 4 GiB, persistent signatures, update egress and health dependencies | Approved image/host capacity, cold start/reload, signature updates and outage/EICAR rehearsal |
| 11 — shared login bucket without edge | Falls away: exact Caddy/BFF trust topology in both examples | Public peer/forgery/limiter rehearsal |
| 12 — personal-data region | Still open | REQ-032 legal decision for server/storage/processors; no Europe/US choice |
| 13 — Render sync:false syntax | Falls away: no Blueprint or environment group |

## Hetzner release binding

Use the **standalone** production Compose file; do not merge local Compose into
it. Copy an env example to a protected file outside Git, inject secrets,
approved image digests, certificates and domain, then validate with
`docker compose -f docker-compose.production.yml --env-file <protected-file> config`.
Blank secrets prevent operational rendering; synthetic stand-ins exist only
in tests. Never start a release from the examples.

Postgres uses `postgresql+asyncpg://...@db:5432/mobility?ssl=verify-full` with the
supplied CA. Redis uses authenticated `rediss://...@redis:6379/0` with
`ssl_ca_certs=/run/secrets/redis_tls_ca&ssl_cert_reqs=required`. Certificate SANs
must match db/redis. Managed data still fails with
`MANAGED_DATA_RELEASE_ADAPTER_REQUIRED`; no managed adapter is introduced.

Supply approved immutable `CLAMAV_IMAGE` from the official image family
supporting `clamdcheck.sh`. The locally inspected 1.4 image metadata confirms
that command and 360-second start period; no registry call/pull was made.
ClamAV has private data-network access, update egress, no host port,
`clamav_signatures` persistence, 4 GiB limit and restart policy. API and worker
await health; upload/readiness scanning remains fail closed. The host needs
**at least 8 GB RAM** because ClamAV alone is capped at 4 GB, with the remaining
memory needed by the database, API, worker, frontend and host. The
[ClamAV Docker guide](https://docs.clamav.net/manual/Installing/Docker.html)
explains memory and signature persistence. Release and recovery scripts wait up to
900 seconds for the scanner and application services to become healthy,
covering the scanner's 360-second start period and health retries. A scanner
that remains unhealthy fails the release before readiness and public edge
startup. Never relax readiness to bypass an unhealthy scanner.

`WEB_CONCURRENCY=2` matches the image default and is passed explicitly to
Uvicorn; operators can configure it. Worker job concurrency is separate.
Only Caddy publishes 80/443. Use existing `scripts/release.sh`,
`backup_release.sh`, `verify_restore.sh`, `recover_release.sh` after separately
approved provisioning, with immutable images built away from the host and
signed compatibility evidence. No migration/automatic seed is added here.

## Private Hetzner Object Storage

Keep the bucket private and verify versioning for backup/restore. Supply both
endpoint settings as `https://<approved-location>.your-objectstorage.com`,
location as region and bucket separately. The existing adapter signs
path-style URLs: do not use bucket-prefixed endpoints.
[Hetzner endpoint documentation](https://docs.hetzner.com/storage/object-storage/overview/)
describes the S3 service.

Replace the exact app origin in CORS, adding an exact staging origin only if
approved. CORS grants no public object access. GET/POST cover existing
presigned downloads/uploads, including checksum metadata.
[Hetzner CORS instructions](https://docs.hetzner.com/storage/object-storage/howto-protect-objects/cors/)
use S3-compatible tools; no configuration is applied in this task.

Keys default to every bucket in their project. Isolate the application in a
dedicated project or review a per-key bucket policy before provisioning;
AWS IAM restrictions do not apply. See
[Hetzner credential controls](https://docs.hetzner.com/storage/object-storage/faq/s3-credentials/).
Actual checksum upload/versioned read/copy/delete, unsigned denial, backup and
isolated restore remain provider adoption checks. No lifecycle expiry is
selected while legal retention remains unresolved.

## Self-hosted Nigeria map with existing MapLibre

D180 serves the street map from our own edge. Set build-time
`NEXT_PUBLIC_MAP_STYLE_URL` to `PUBLIC_ORIGIN` plus `/map/style.json` (for
example `https://terraxmedia.com/map/style.json`); the release contract accepts
nothing else, exactly. Rebuild the frontend image when it changes. Blank keeps
the local schematic.

`MAP_DATA_DIR` (required; `/opt/cardvert/map` on the host) is mounted read-only
into the edge at `/srv/map`, and Caddy serves it at `/map/`. The release
contract allows this one extra edge bind mount only read-only and only from an
absolute directory named `map`, because everything in it is public. Keep
nothing else in that directory.

`deploy/hetzner/build-nigeria-map.sh <SITE>` fills it: a Nigeria-only PMTiles
archive (OpenMapTiles schema, zoom 0-14) built with a digest-pinned Planetiler
image from the Geofabrik extract, the pinned style
`deploy/hetzner/map/style.template.json` (OpenFreeMap Liberty without its
shaded relief), and fonts and sprites copied once from OpenFreeMap. Planetiler's
sources and scratch files live in `MAP_WORK_DIR` (`/opt/cardvert/map-work`),
outside the served directory. The browser loads the archive with the `pmtiles`
protocol, so every map request is same-origin and the CSP names no map host.
Outside Nigeria the map is blank. The map shows the OpenFreeMap, OpenMapTiles
and OpenStreetMap credit. A failing style falls back to the schematic map.
Build, cron and deploy steps are in the runbook.

## Email, key custody and unanswered inputs

Postmark SMTP configuration stays explicit, credentials blank. Verify
support@terraxmedia.com and message copy before delivery. Inject JWT, payout
and trip key rings, email receipt and dedicated release evidence secrets
externally. Key rings map positive versions to base64 32-byte keys; retain
required versions for existing ciphertext/evidence. No rotation or account
reconnection is authorized here.

Budget alerts use the client's fixed 80/95/100 rule (D92); no budget policy or
ratio environment knobs are needed. Publishing/automatic payout switches, invoice issuer
sign-off, retention and unresolved evidence policies stay blank/off. Never
substitute template values for client/legal answers. D43 supplied TIN
2521515778093 and RC 8688553. D165 supplied the bank details for the verified
profile: Moniepoint, account 8246017023, Terrax Media Company Ltd (REQ-327).
Real issuance still needs the accountant's confirmation (D42, REQ-042). External payment, deployment,
legal, device and pilot gates remain unchanged.

W1B identifiers renumbered at merge on 2026-10-06: Compose REQ-108 → REQ-117, wording REQ-112 → REQ-116, D62 → D68, architecture v1.117 → v1.125. Master identifiers retain their meanings.

## Client preview host checklist (REQ-287 / D150)

- Change every seeded password straight after seeding and before sharing the preview link, and update the owner's login list. Re-running the seed restores known passwords, so repeat this step after every seed run.
- Turn off email-provider link tracking so application links are not rewritten.

Before separately authorized deployment, verify ENVIRONMENT=staging with explicit
ALLOW_DEMO_SEED=true, INVOICE_ISSUER_EXTERNAL_INPUT_REFERENCE=cardvert-synthetic-issuer,
and TRIP_EVIDENCE_SIGNING_KEYRING_B64 from the existing templates. Hardened JWT,
SMTP TLS, CORS, PUBLIC_ORIGIN, storage URL/CORS, scanner and worker remain required.
Verify setup/reset/application links and PAYSTACK_CHECKOUT_RETURN_URL, build-time
NEXT_PUBLIC_MAP_STYLE_URL, and both login and registration trusted-client-IP
settings. Seed fresh before sharing; payments remain disconnected unless approved.
Physical-phone testing and a smoke walkthrough on the hosted link remain required.