# Role-task inventories

Use one active session for the participant's assigned role. The frontend role
layouts redirect a mismatched role for usability, while the API repeats the
authorization check and remains authoritative. A visible page never grants an
operator a wider purpose, tenant, or data-access right.

The public `/apply` journey is an applicant intake surface, not an authenticated
driver workspace. Driver exercises below begin only after the relevant synthetic
account and onboarding state already exist.

## Admin

Admin means the Cardvert admin/operations role. It is not the privacy adviser,
business approver, provider custodian, or unrestricted raw-data role.

| Role | UI route | Permitted task | Forbidden boundary | Source |
| --- | --- | --- | --- | --- |
| admin | /admin | Review operational counts and queues. | A dashboard count is not acceptance, settlement, or incident closure. | [Admin overview](../../frontend/src/app/admin/page.tsx) |
| admin | /admin/administration | Super Admin only. Manage Terrax staff logins and their departments here; manage driver and advertiser logins from their own hubs. | Do not impersonate a user or share/reset credentials as training evidence. | [Staff page](../../frontend/src/app/admin/administration/%28tabs%29/page.tsx) |
| admin | /admin/compliance/drivers/{driverId} | Compliance: review a synthetic person/payee submission from the Reviews queue (a car is reviewed at /admin/compliance/cars/{vehicleId}), using masked values and governed file reads. | Do not copy NIN, bank, document, filename, or object details into notes; approval needs complete current evidence. | [Driver review](../../frontend/src/app/admin/compliance/drivers/[driverId]/page.tsx) |
| admin | /admin/drivers | Inspect driver records and reach the existing create flow when authorized. | A driver record does not bypass onboarding, KYC, vehicle, or payee gates. | [Drivers page](../../frontend/src/app/admin/drivers/page.tsx) |
| admin | /admin/drivers/{driverId} | Inspect and manage vehicles through the shipped state controls. | A vehicle status does not activate a campaign or prove installation. | [Vehicles page](../../frontend/src/app/admin/drivers/[driverId]/page.tsx) |
| admin | /admin/campaigns/{campaignId} | Create offers, observe acceptance and automatic activation after installation approval, or cancel. | Admin cannot accept an offer for a driver; accepted is not active. | [Assignments page](../../frontend/src/app/admin/campaigns/[campaignId]/page.tsx) |
| admin | /admin/compliance | Compliance: review the artwork and installation-photo queues in Reviews. Operations decides campaigns and mid-flight changes at /admin/campaigns. | Reject incomplete evidence; never infer approval from an empty queue or prior state. | [Reviews](../../frontend/src/app/admin/compliance/page.tsx) |
| admin | /admin/compliance/trips/{flagId} | Compliance: review flags, holds, disputes and pass/fail spot checks with a note, from the Trips tab of Reviews. | Never auto-release an overdue hold or treat location alone as proof of display. | [Trip review](../../frontend/src/app/admin/compliance/trips/[flagId]/page.tsx) |
| admin | /admin/administration | Super Admin only. On the System tab, process a documented synthetic trip calculation when the current pipeline requires it. | Never rewrite historical money or force a stale calculation through. | [System tab](../../frontend/src/app/admin/administration/%28tabs%29/system/page.tsx) |
| admin | /admin/campaigns/{campaignId} | Review immutable revisions, set first pay to start now or later, and schedule subsequent terms. | Never reprice accepted work or invent a production rate. | [Payout rules](../../frontend/src/app/admin/campaigns/[campaignId]/page.tsx) |
| admin | /admin/finance/payouts | Finance: on the Corrections tab, preview a correction and Approve and apply with a reason; the same Finance login may perform both. | Stale changes need fresh review; holds, reasons, audit and immutable lineage remain mandatory. | [Corrections tab](../../frontend/src/app/admin/finance/payouts/corrections.tsx) |
| admin | /admin/finance/payouts | Finance: pay eligible synthetic pay in one confirmed step from To pay, retry a bank-returned payment from Problems, and review add-only manual adjustments (D183). | No settlement-bank detail or paid claim without approved live authority; with payments not connected Pay is refused and nothing is saved. | [Driver payouts](../../frontend/src/app/admin/finance/payouts/page.tsx) |
| admin | /admin/finance/payments | Finance: review quotations, invoices, payments received and refunds due; act on one campaign from its Money tab at /admin/campaigns/{campaignId}. The invoice is issued automatically on acceptance (D183). | Never invent statutory issuer facts, payment-provider evidence, or cash receipt. | [Advertiser payments](../../frontend/src/app/admin/finance/payments/page.tsx) |
| admin | /admin/administration/activity | Super Admin only. Filter the append-only audit trail by shipped query fields. | Do not paste sensitive payloads into searches/notes or edit audit history. | [Audit trail](../../frontend/src/app/admin/administration/%28tabs%29/activity/page.tsx) |

## Advertiser

Advertiser access is tenant-scoped. Organization membership remains relevant:
owner/manager authority is required for governed changes such as report
issuance, while visibility never grants another organization's data.

| Role | UI route | Permitted task | Forbidden boundary | Source |
| --- | --- | --- | --- | --- |
| advertiser | /advertiser | Review the tenant's campaign and performance summary. | No other tenant, raw route, driver identity, or operator queue is visible. | [Advertiser overview](../../frontend/src/app/advertiser/page.tsx) |
| advertiser | /advertiser/campaigns | List/filter the tenant's campaigns and enter the create flow. | Campaign presence is not admin approval, funding authority, or activation. | [Campaign list](../../frontend/src/app/advertiser/campaigns/page.tsx) |
| advertiser | /advertiser/campaigns/new | Create a draft campaign with the shipped basic fields. | Draft creation does not approve creative, targeting, budget, or launch. | [New campaign](../../frontend/src/app/advertiser/campaigns/new/page.tsx) |
| advertiser | /advertiser/campaigns/{campaignId} | Inspect one authorized campaign, submit governed changes, and manage creatives where offered. | A changed identifier or cross-tenant campaign must remain undisclosed. | [Campaign detail](../../frontend/src/app/advertiser/campaigns/[campaignId]/page.tsx) |
| advertiser | /advertiser/campaigns/{campaignId}/map | Draw/edit permitted target or exclusion zones on the Map tab while the campaign is a draft or rejected. | Geometry does not authorize live tracking or reveal raw driver routes. | [Campaign map](../../frontend/src/app/advertiser/campaigns/[campaignId]/map/page.tsx) |
| advertiser | /advertiser/campaigns/{campaignId}/map | View only disclosure-cleared target-zone geometry from a ready frozen report. | Hidden/suppressed/stale results render no map; the local style is not a production provider. | [Governed map](../../frontend/src/app/advertiser/campaigns/[campaignId]/map/page.tsx) |
| advertiser | /advertiser/campaigns/{campaignId}/report | View verified/modelled results and, for authorized owner/manager membership, request the bounded CSV/PDF pair. | No ROI, financial figures, partial pair, revoked access or raw route may be exposed. | [Campaign report](../../frontend/src/app/advertiser/campaigns/[campaignId]/report/page.tsx) |
| advertiser | /advertiser/billing | Read the tenant's commercial history. | Advertiser cannot reconcile bank transfers, issue receipts, or mutate settlement lineage. | [Billing history](../../frontend/src/app/advertiser/billing/page.tsx) |
| advertiser | /advertiser/account | Maintain allowed company/contact fields and personal sign-in controls. | Profile edits do not supply statutory issuer approval or another tenant's facts. | [Account](../../frontend/src/app/advertiser/account/page.tsx) |

## Driver

Driver access is self-scoped and designed for the screen-on installable PWA.
Previously displayed content is not fresh authority when the app is offline.

| Role | UI route | Permitted task | Forbidden boundary | Source |
| --- | --- | --- | --- | --- |
| driver | /driver | Review the driver's current journey, recent activity, and next available action. | Summary cards do not activate work or prove payout availability. | [Driver home](../../frontend/src/app/driver/%28portal%29/page.tsx) |
| driver | /driver/assignments | Accept/decline the driver's offers, inspect frozen terms/history, and submit installation photos. | Driver cannot activate an assignment, approve their own evidence, or act for another driver. | [Driver jobs](../../frontend/src/app/driver/%28portal%29/assignments/page.tsx) |
| driver | /driver/track | Start, keep visible, reconcile when prompted, and end an authorized trip. | No background/live tracking claim; do not start without fresh server, assignment, evidence, and PWA authority. | [Trip tracking](../../frontend/src/app/driver/%28portal%29/track/page.tsx) |
| driver | /driver/earnings | Review the driver's own pending/available/paid ledger projection. | Displayed earnings do not authorize batch submission, correction, or settlement. | [Driver earnings](../../frontend/src/app/driver/%28portal%29/earnings/page.tsx) |
| driver | /driver/earnings/trips/{tripId} | Inspect a frozen trip breakdown, public hold reason, notices, and submit one dispute where offered. | No internal fraud evidence, another driver's trip, or operator transition is available. | [Trip earnings](../../frontend/src/app/driver/%28portal%29/earnings/trips/[tripId]/page.tsx) |
| driver | /driver/profile | Review/update allowed profile fields and inspect owned vehicles/onboarding status. | Driver cannot mark KYC, payee, vehicle, or onboarding approval. | [Driver profile](../../frontend/src/app/driver/%28portal%29/profile/page.tsx) |
| driver | /driver/capabilities | Run the probe-only PWA capability checks when a facilitator requests them. | The probe requests no trip mutation or location before its explicit buttons and is not physical-device acceptance. | [Capability probe](../../frontend/src/app/driver/%28portal%29/capabilities/page.tsx) |

## Cross-role checks for a later session

- Sign out before changing roles; do not reuse a browser session as evidence of
  role isolation.
- A wrong-role browser path should redirect to that participant's home. The
  backend is the final authority and must still reject a direct cross-role API
  call.
- Cross-tenant identifiers should fail without disclosing existence. Record only
  the synthetic task/reference identifier, status, and expected boundary.
- A network or authority failure must show an unavailable/blocked state, not an
  empty success, inferred approval, or cached action authority.
