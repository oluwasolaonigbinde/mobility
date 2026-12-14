# Cardvert privacy operating model

Status: **draft build-only control — not legal approval and not authority for
live personal-data use**.

The machine-checkable register is `docs/privacy-register.json`. It is the
W3-00A operating artefact for roles, purposes, candidate lawful bases,
retention dispositions, recipients, subprocessors/regions, notices,
withdrawal, breach responsibilities, and DPIA risks. This document explains
how an operator uses it.

## Gate and authority

D56/REQ-072/089 opens built development GPS/ID collection and advertiser results without runtime legal locks; tenant isolation, aggregation limits and query recording remain, and legal/privacy plus advertiser overlap/differencing protections must be restored before real users (`EXT-PRIVACY-RESTORATION`), superseding the runtime-gate wording below without claiming legal approval.

`EXT-LEGAL-PRIVACY` is MISSING. The client has been asked for Q26/Q31 wording,
the named adviser, notices and lawful bases (including driver WhatsApp/phone consent), manual-request deadline/redaction/retention-exception rules, non-KYC GPS/evidence/backup retention, and legal approval; no answer
or evidence has been supplied. The register therefore sets
`live_use_authorized=false`, leaves every legal approval MISSING, and does not
claim that a candidate lawful basis is valid.

Until qualified Nigerian privacy/legal review approves the relevant rows:

- no real-driver GPS or live KYC collection;
- no live advertiser map or issued report without the remaining method/privacy authority;
- no production provider or region is treated as an approved subprocessor;
- no draft notice, checkbox, synthetic fixture, or configured threshold opens
  a live-use gate.

The owner-requested Cardvert document proves these inputs were requested only.
It does not clear `EXT-LEGAL-PRIVACY` or `EXT-REPORT-METHOD`. Retargeting and ad-platform activation were removed from the pilot by D115.

## Controller and processor allocation

Terrax Media is represented as the proposed business-controller role because
it owns the Cardvert business and the confirmed operating direction. The named
accountable person and legal/compliance adviser are MISSING. The developer is
the platform-operator role during initial pilot support and acts under the
business role's documented instructions; this does not turn the developer into
the legal approver.

Every external hosting, storage, scanner, messaging, monitoring, payment,
or disbursement allocation remains MISSING with `live_use=false`.
The register must be updated with the provider, region, agreement/transfer
control, purpose, data classes and approved owner before that processor handles
live data.

## ROPA and purpose rules

The `purposes` collection is the record-of-processing-activities index. Each
row has a stable purpose ID, data classes, accountable organizational role,
candidate basis plus approval state, retention-class link, recipients, and the
effect of withdrawal or objection.

Operators must apply these rules:

1. Use data only for a registered purpose. A new purpose requires an amended
   DPIA/ROPA row before implementation or collection.
2. Treat each basis as a candidate until its `basis_approval` is no longer
   MISSING and the evidence reference is recorded.
3. Give access only to the named recipient roles through the product's existing
   RBAC and purpose-scoped services. A router role alone is not sufficient.
4. Do not copy raw GPS, KYC, financial plaintext, credentials, or identity data
   into notifications, logs, support chat, tickets, reports, exports, or audit
   metadata.
5. Treat aggregate location output as personal data until a documented,
   approved re-identification assessment says otherwise.
6. Raw location remains service-only: existing analytics, fraud and payout
   services plus the admin heatmap and protected advertiser area aggregation readers.
   Operations staff receive only approved non-raw aggregates or incident-state
   evidence; this model creates no staff raw-ping access path.

## Retention and DSR posture

The retention schedule is deliberately complete about what is unknown. Every
registered data class maps to a disposition, but no MISSING period is silently
converted into a live policy. The current 12-month ping setting is synthetic
build configuration, not legal approval. Backup tooling now enforces both a
newest-14 cap and a hard age bound of at most 35 days.

D110 / REQ-211 removes the unrequested in-app data-subject-request workflow.
Terrax staff handle requests manually until a lawyer sets the response and
retention rules. Verify the requester, consider database records, private objects,
devices, logs, backups and processors, and record the actual decision and evidence
outside the removed workflow. Do not claim completion or an approved deadline
without that evidence. Company isolation and the three-car disclosure floor stay.

No erasure may rewrite immutable money, invoice, receipt, payout, fraud-review or
audit facts. Route-replay hashes remain pseudonymous location-linkage data.
D119 / REQ-218 fixes terminal KYC file retention at six calendar months, as the
client requested and owner confirmed on 20 October; D215 counts them from the
rejection or the approval's real end, not from upload. Current-reference checks,
dry-run review and durable deletion evidence remain. This owner-approved value
does not resolve the remaining legal pack or provider decisions.

## Notice, consent, and withdrawal

There are no approved notice versions. A later approved notice record must
contain its immutable version, purposes, data classes, wording hash, effective
time, approver/evidence reference, and replacement/withdrawal relationship.

On withdrawal or objection, the operator follows the ordered procedure in the
register: authenticate proportionately; record purpose/version/time; stop new
dependent processing; preserve only an approved exception; handle the request manually across the affected stores; and provide a safe completion/exception response. If the
system cannot identify an approved notice or exception, live use fails closed.

## Breach register and escalation

Every suspected confidentiality, integrity, availability, misdirection, or
unauthorized-processing event gets a breach-register record even when later
classified as non-reportable. The record contains discovery time/source,
systems, purposes, data classes, subject estimate, regions/processors,
containment, evidence locations, decisions, actors, notifications, recovery,
and closure.

The platform operator contains and preserves evidence. The Terrax business
role is accountable. The named privacy/legal decision-maker is MISSING and
must decide any subject/authority/processor notification with qualified
Nigerian advice. No statutory deadline is invented in this artefact.

## DPIA treatment

The DPIA risk register covers surveillance, sparse-cell re-identification,
route-to-identity function creep, measurement/ROI overclaim, over-retention,
sensitive-data breach, and unapproved cross-border processing. Every residual
risk stays OPEN until its named package control and external approval exist.
Open residual risk blocks live use; it is not a completion claim.

## Rehearsal and change control

The deterministic build rehearsal is recorded in
`docs/privacy-tabletop-w3-00a.md`. It proves that the roles can follow the
draft withdrawal and breach paths without real data. It is not an operator,
client, or counsel sign-off.

Any future approval updates the structured register and this operating model in
the same change, cites the evidence, and reruns the contract tests. Product or
legal changes require the normal decisions/architecture amendment flow; a
provider credential or approval reference never belongs in source control.

## D160 technical restoration

**Owner, 10 Nov 2026 - D160 / REQ-311 (implementation pending verification):** Advertiser figures sum released closed Lagos-day cells. Closure requires the database clock at the next midnight, no active trip with last server batch receipt (or start) before that midnight, every ended trip finally incomplete or sealed with current-formula analytics computed at or after seal, and no active fraud hold. Every analytics status counts as final; payout status is ignored. Closed days with zero or at least three distinct cars release; the others are not_enough_cars, and unclosed days are not_ready. Only released days carry figures. Totals sum released days; any missing released-day views makes period views unavailable. Remove period/per-area distinct cars; Average cars per day is car-days divided by released days. Cars deployed remains assignment data. The single hidden-day note is Some days hidden.

Areas sum complete Monday-Sunday weeks fully inside the range, labelled Full weeks only. All seven days must be closed; trips from released days are partitioned by exact touched-area set including touched none, and each nonempty partition needs three distinct cars. Retention gaps withhold per week. Area figures are trips and estimated views only. No cross-output reservation state. Whole-day windows only; scheduling/re-runs wait for closure and final/cancelled windows end after the terminal Lagos day. Dots use five-minute clock buckets and three-decimal coordinates after clipping, retaining delay, freshness and park-hide.

**History - 10 Nov 2026:** Supersedes D105/D107 threshold-only composition, amends D118 partial-today/cars and D124/D138/D145 dot precision. Threshold stays three. This is D56 technical differencing restoration only, conditional on verification; legal gates stay open. No frozen released cells. Old issued bytes retain numbers; queued reports at renderer upgrade may fail.

## Audit privacy fixes (13 Nov 2026)

**Owner, 13 Nov 2026 - D162/D163 / REQ-315/316:** these technical minimisation fixes come from the audit reconciliation (`docs/audit-findings.md`).

- The anonymous application-status-by-reference route is removed. It used to return a masked NIN and the bank-verification state to anyone holding a URL-path reference.
- Drivers no longer receive staff assignment notes, metadata, or actor and reviewer IDs.
- Reset and account-setup tokens travel in the URL fragment, which keeps them out of server and proxy logs.
- The frontend Sentry scrubber now also redacts emails and phone numbers.

None of this changes the register's purposes or retention. The legal gates stay open.
