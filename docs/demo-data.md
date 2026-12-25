# Cardvert development data and go-live decisions

## Development inputs

The current development access rule is D56/REQ-072; D57/REQ-094 permits temporary installation/proof values in development and preview configuration only. The complete input inventory and replacement obligations are in this file.

The local seed remains refused in production and staging. Real providers, tenant isolation, aggregation, immutable reporting and money controls remain enforced. Client values remain unanswered until their named requests are answered.

**3 November preview process amendment (REQ-284/285):** Fresh seeded active
campaigns, offers and synthetic approved installation evidence now leave at least
30 days for testing. The live seven-day installation rule is unchanged. Seeding
no longer runs automatic payouts with a fake adapter across the whole historical
ledger. The small manual paid/unsent samples and one linked provider-unavailable
alert remain; the worker must not manufacture dozens of unsendable instructions.
The main synthetic campaign budget is ₦3.5m (previously ₦2.5m) to cover its five longer daily-rate reservations through the existing authority checks. Earlier automatic-batch receipts below describe the earlier seed revision.

1. Restore legal/privacy protections for GPS, ID collection and advertiser results before real users
2. Restore overlap/differencing protection for advertiser analytics

Identical repeat views reveal nothing new. Narrowly differing date windows are the risk to address when restoring protection. Query history and all aggregation limits remain recorded/enforced; no history reset enables ordinary navigation.

Removed controls: legal display/collection authorization and synthetic switches, disclosure/configuration/history approval references, live measurement authorization and report-method approval setting; dynamic advertiser report fallback; legal approval for aggregate CSV export. Reports display a frozen measurement snapshot; CSV/PDF publication uses that same snapshot.

Retained controls: organization membership and roles; aggregation distinct-vehicle floor and resolution limits (D107 removed the trip/day floors and contributor caps); disclosure query recording; report reproducibility, file integrity and conditional ROI inputs/method authority; person-level export rejection; storage/scanning/encryption; payment, payout and email provider controls; blocked live Meta/Google activation. `PRIVACY_LEGAL_APPROVAL_REFERENCE` remains only for actual ad-platform approval and DSR retention exceptions. `MEASUREMENT_ROI_METHOD_REFERENCE` remains for financial ROI, and the calculation method revision stays recorded on each run. Synthetic lineage fields remain where they describe source provenance and protect provider activation, without legal display authority switches.

Owner Batch 2 seed review corrections (REQ-097–REQ-103) were committed in `6879c95` after review and integrated into master. [Full CI](https://github.com/oluwasolaonigbinde/mobility/actions/runs/37433319087) on `b77945d` passed on 6 October 2026, including production build and the controlled coverage receipt. The earlier dated seed and preview receipts below remain historical evidence; this closure includes no application deployment.

## Client inputs to replace

### Current portal seed (REQ-125, REQ-127–132)

Fresh development seeds use Abuja service cities, place names and geometry
(longitude 7.2–7.7, latitude 8.8–9.3). The primary driver starts ready and idle.
Fourteen historical work days use one frozen demo weekly amount (₦72,000 for
40 hours, invented for the demo; the real one is REQ-415), with separate next-day successful
Fake-provider reconciliations. These are synthetic maker/checker payments;
they do not establish live automatic-payment readiness. Notification cleanup
is restricted to the exact demo graph's drivers and preserves curated notices.
Existing credentials, immutable history and unrelated records remain intact.
Every driver with a seeded job has synthetic approved person, bank and vehicle
documents, except the two drivers of the demo fleet, which is paid for them and
holds the bank account. Driver01 and driver02 receive verified synthetic transfers for
eligible finished-campaign days. Amina (driver01) also receives transfers for
past eligible Aster Vale days outside the Finance walkthrough examples.

The demo fleet is Sunrise Cabs, owned by Adaobi Ekwueme
(`fleet@demo.mobility.local`). Fatima Adamu and Chukwudi Agu drive for it; their
pay waits in Finance's To pay until a person makes the first payment.

Golden report contributors and the Wuse workday driver use the canonical
full-workday route and durations of the primary driver, each car shifted a few
metres. Identical GPS from different drivers correctly opens a route-replay
hold, which under D160 keeps that day not ready; the shift changes no paid
amount. Completed-campaign report contributors (driver01 and driver02 on Beryl
Lane, Linden Harbour and Central Area Lunch, 28 paid trips) drive one lap of
the original route on their own nearby path, at a plausible speed, so no
impossible-speed hold keeps their days not ready. REQ-311 changed the demo pay
of exactly those 28 trips, not the pay calculation; the historical pay-parity
hash was updated with a row-level diff. The frozen REQ-335 fixture has
295 pay calculations and 288 ledger entries. Its total is NGN 457,385.23, up
NGN 274.54 from route inputs on the rescheduled Oriole Books trips. The ledger
contains 121 paid entries, 162 available entries and five pending entries.
The two demo live cars stay on the live
map while the local compose worker runs (REQ-312, below). With
`DEMO_LIVE_CAR_REFRESH=true` on the preview worker, each trip rolls over after
12 hours while its campaign and assignment are usable. The production worker
refuses the refresh. This balances synthetic
distance, time, impressions and cost within the existing disclosure limits;
privacy thresholds are not reduced to display the demo report.

Verification uses only isolated branch candidate and test databases. This
change does not reseed the client demo or rehost the client preview. The dated
preview receipts and persisted-content inventory below describe the earlier
seed; their Lagos names are historical evidence, not the current seed design.

No missing client answer is recorded as approved. These records are fictional and must be replaced before onboarding people or accepting real campaigns.

| Temporary input | Current value and location | Replacing answer |
| --- | --- | --- |
| Invoice issuer, bank and number prefix | Synthetic Terrax Media Company Ltd facts from `app/seeds/demo_authority.py` `SYNTHETIC_ISSUER_FACTS`; Moniepoint (Terrax's bank, D165), non-routable account `0000000000`, prefix `TXM`, reference `cardvert-synthetic-issuer`. Local, test and staging may issue with these facts, without a `TEST-` prefix or Test invoice label; one series per prefix is shared with verified profiles (owner, 27–29 Oct 2026, D141 / REQ-263). Built on integrate/req252-264 (`3abcc85b`); full CI and merge pending | REQ-042 and REQ-052 (the real bank details came in REQ-041/D165: Moniepoint 8246017023, Terrax Media Company Ltd); rehearsal and production require verified D42/Q28 facts and remain fail-closed |
| Reach estimates | Abuja weekday: 240 contacts/km, 5/minute, road factor 1.15; Abuja office: 180/km, 4/minute, road factor 1; Abuja weekend: 140/km, 4/minute, road factor 1; morning/midday/evening/night factors 1.2/1/1.3/0.7; target/bonus/exclusion factors 1.2/1.35/0 | EXT-REPORT-METHOD: calculation, labels and limitations |
| Report calculation inputs | Seeded traffic profiles, routes, impression estimates, exposure scores and frozen measurement snapshots; `impressions_v2` / `exposure_v1` identify the existing calculation | EXT-REPORT-METHOD; no revenue or conversion inputs are invented |
| Commercial records | Campaign budgets and quotations, including ₦1,000,000 portal campaigns, ₦3,000,000 scopes for the three additional report contributor histories, ₦1,800,000 for Utako Office Lunch, partial funding of ₦500,000, 7.5% VAT, quotation vehicle counts taken from the campaign's planned cars, and zero production-cost components | EXT-COMMERCIAL-VALUES: approved quotation components, production prices and commissions; each real campaign's accepted quotation replaces its seeded snapshot |
| Complaint handling | Existing categories and fictional replies in the inventory below; no reply target is configured | REQ-020 and REQ-021 |
| Staff roster and contacts | The seven fictional Terrax staff in the inventory, their departmental actors and `@terraxmedia.com` addresses. Every workspace is live (REQ-346 round 3): Hauwa Sani signs in as Finance, Chiamaka Obi as Customer Service, Olumide Fashola as Compliance, Ibrahim Danjuma and Aisha Garba (suspended) as Operations, and Efe Okoro, Temitope Ojo (invited) and `admin@demo.mobility.local` as Super Admin. Seeded actions use the login whose department owns them. Seeded paused campaigns are budget pauses recorded the way budget enforcement records them, so Finance can restart them; there is no operational pause. The two automatic accounts hold no department | Client's actual staff names, departments and sign-in details |
| Driver identity and payment details | Fictional people, plates, licence numbers and document cards; encrypted NIN `00000000000`, non-routable all-zero bank account `0000000000`, bank code `999` | Each applicant's actual documents, identity checks and verified exact bank-account version |
| Advertiser identity and contact details | Fictional business names and contact emails in the inventory | Each advertiser's actual company profile and authorized contact |
| Audience descriptions | Fictional area/time/category descriptions, website sources and aggregate CSV records | Advertiser's actual audience descriptions; legal and platform authority before any live platform delivery |

The eight installation values are an explicit owner-approved development/preview exception to the seed-only rule. They are present in `.env.example`, both API and worker sections of `docker-compose.yml`, and the local client-preview `api.env` / `seed.env`. Numeric code defaults and production/staging templates remain unset. The client preview was freshly seeded on 4 October with its existing c2ab2d9 application image preserved; no application-source deployment is claimed.

Budget thresholds use the owner's fixed 80/95/100 rule (D92 / REQ-190); accepting a quote raises a lower budget to the agreed price, so seeded running campaigns stay within budget and raise no warnings (D104 / REQ-193). Before each cancelled demo campaign is cancelled, its advertiser raises a request to cancel it; Operations then cancels the campaign, which answers and resolves that request (REQ-346 round 3). Each accepted demo campaign's invoice was issued by Cardvert when its quotation was accepted (owner, 3 Dec 2026), so no campaign waits in To issue. For Finance's and Customer Service's round 3 lists the seed adds one bank-returned driver payment and one paid one (no blocked-payment alert), leaves one cancelled campaign's refund unrecorded, raises one open request to cancel a running campaign ("Please cancel this campaign; our shop refit starts next week."), and adds the company Wren Hill Stationers, whose login (`accounts@wrenhill.example`) was never sent a link and so shows under Invite expired. Automatic provider dispatch remains disabled; the illustrated run reserves credits but sends no transfers. Terrax's legal name, address, TIN, RC, phone and email are confirmed REQ-019 facts and are retained.

Installation images are synthetic Marula Kitchens vehicle photographs reused across the fictional fleet. Applicant portraits and documents are illustrated cards. They exercise private storage, scanning and review flows; replace them with each person's own captured documents and each assigned vehicle's actual installation photos before real operations.

## Before real users

In addition to the first two restore items above: replace every unanswered input and fictional identity; confirm report and ROI methods; confirm budget and commercial rules; restore the collection/results operating policy and legal evidence; complete device, pilot and handover evidence; separately authorize provider credentials, transfers, messages and live advertising-platform delivery. None of the recorded staff reviews authorizes a real-world identity or payment.

The brief transfers ownership of the golden-path walkthrough from L2-3 to this change. No matching L2-3 golden-path row exists in the current tracked programme, so no package status was invented or advanced.

Other wording found outside the pages changed here, for owner follow-up: the coverage map's “disclosure-cleared” and “No production basemap configured”; the zone-insight method explanation; the tracker sentence about “every live safety check”; the report activity-score phrases “Synthetic provider-neutral operational index” and “Pilot calibration and live methodology approval remain absent”; and older operator readiness/closeout explanations. These are outside this batch's copy edits.

Finance: Hauwa Sani; Customer Service: Chiamaka Obi; Compliance: Olumide Fashola; Operations: Ibrahim Danjuma; CEO: Efe Okoro. These five logins are active. Temitope Ojo is the invited administrator; Aisha Garba is the suspended Operations login. Each stands in for an unnamed client staff member.

## Batch 2 verification — 2026-10-04

The integrated branch follows batch 1 (`5fdf6ec`) on the owner-selected `c2ab2d9` base. Receipts live in the sibling `batch2-review` folder outside Git. At this 4 October checkpoint, full CI, batch 2 commit, push and merge were not yet claimed. Batch 2 was subsequently committed as `6879c95`; the 6 October full-green integration and closure are recorded above and in requests.md. No new application deployment is claimed.

| Criterion | Actual evidence |
| --- | --- |
| B1 — every portal and applicable state | 261 successful visits (217 admin, 33 advertiser, 11 driver), plus 147 normalized screen/tab count checks; all linked entity details and work drawers opened. Campaigns span nine states; applications unsubmitted/pending/approved/rejected, complaints open/answered/resolved, invoices draft/issued/void, earnings held/released/paid. Three completed campaigns each have an issued report; Marula Kitchens — Wuse Lunch Rush is the only live campaign with its report in progress. WALKTHROUGH.md and its JSON receipts enumerate each screen, tab, section, count and captured state. |
| B2 — natural content and complete inventory | The single table below contains all persisted seeded names and human-written fields, frozen offer/financial text, filenames and artwork text. Eleven businesses own their campaigns and have their own contacts; Marula owns nine campaigns covering the requested states. Created/updated/submitted records span hours, days and weeks. Zone names and descriptions are specific; Apapa explains its heavy port traffic. Invented accounts/NIN use all-zero non-routable values; invented User.phone fields are unset. Confirmed Terrax contacts remain intact. The 28 unchanged images were visually inspected. |
| B3 — staff and actors | Five active departmental logins loaded nonempty work and notification panels; invited and suspended logins were refused. Reviews, complaint replies, corrections and payout actions use the corresponding staff actors. department-walk.json and auth-downloads.json retain actual access results. |
| B4 — ordinary golden path and money authority | Existing guarded services create accepted quotations, funding, reviewed artwork, payout_v4 offers/bindings, installation, activation, trips, frozen issued reports, available credit and an automatic reserved batch. Money problems/holds/earnings belong to active drivers. Specialist SQL checks find no line/ledger/calculation mismatch, payable active hold, funding overflow, tenant/actor error or provider attempt/event. All 29 final installation histories and managed-file stages follow acceptance → capture → upload/scan → submission → review → activation. v20-installation-chronology.txt and final test receipts cover the correction. |
| B5 — aggregation, integrity and reruns | Ordinary Marula overview clears unchanged floors/caps with eight vehicles, 36 trips and nine days; no over-cap metric. Coverage/heatmap and issued reports show nonempty figures. Fresh v20 FULL seed and FULL rerun retain all 18 required immutable table hashes and every business count; only legitimate audit rows grow (207→247) and subject resolutions (424→526). All 190 stored files match streamed bytes, size, SHA-256, MIME and clean scan state; six reports are ready. Final3 preview staging independently repeats those checks. |
| B6 — focused checks and real collection/downloads | All 35 selected backend seed/smoke cases passed across the initial run and corrected affected-case reruns; the final chronology/idempotence/rolling rerun passes three cases. Report scope/revocation passes; 55 unchanged copy/sparse-result tests pass. Build/types and scoped source checks pass. All 34 selected browser cases pass across the initial 28 and corrected six; the strict isolated account-setup write fixture is excluded. Eleven preview-isolation configuration cases pass. Twelve issued CSV/PDF downloads match hashes; the aggregate suggestions CSV is 1,561 bytes. Final GPS records two accepted pings and seals a complete V2 manifest; private ID upload/confirmation/clean scan/read succeeds. |

Seed verification commands: `python -m pytest tests/test_seed_demo.py tests/test_seed_smoke.py`; corrected five-case selection in seed-owner-fix-final-delta.txt; final three-case selection in seed-chronology-final-tests.txt. Other focused commands and exact results are in HANDOVER.md. The initial failures and diagnostic runs are retained and are not counted as passes.

## Client preview and browser-test isolation

The serving `cardvertpreview` database is freshly seeded from final3: 21 campaigns, 11 business organizations, six ready reports, all three completed campaigns with reports, exactly one live report in progress, 190 verified files, 29 valid installation histories and zero overlapping driver trips. Fifteen established account IDs and authentication records are preserved. The extension-preserving atomic restore was first tested on a disposable database; all recorded Tiger/Topology/PostGIS extension identities and table hashes remained unchanged. The serving API returns 21 admin campaigns, nine Marula advertiser campaigns and six driver assignments. The local preview proxy login returns HTTP 200.

The running API/frontend remain pinned to c2ab2d9. Its report endpoint still returns `503 PRIVACY_LIVE_USE_BLOCKED`; the page-unlock source has not been deployed. Browser-accessible storage routing also needs verification before an application deployment; storage/scanning and seeded bytes are verified internally. The recorded public tunnel hostname failed DNS resolution from this host during the final check, so current public reachability is not claimed.

The affected E2E suites used only `mobility_unlock_seed_v21`, a fresh v20 copy, through the owned local API/frontend at ports 3355/3356. Playwright rejects the public tunnel domains, preview service hosts, preview proxy/frontend/relay ports and preview database names/containers. Eleven guard cases pass. The serving preview still contains zero E2E campaigns after those tests; no historical claim about earlier suite targets is inferred.

## REQ-311 reporting verification

D160 replaces the earlier threshold-only reporting examples. Daily reads expose
`released`, `not_ready` or `not_enough_cars`; only released days carry figures.
Report totals sum those days. Area results sum complete, qualifying Lagos weeks
and carry the label **Full weeks only**. The campaign `/report` read contains area
results only; the advertiser dashboard summary, campaign summary, trips,
impressions summary and heatmap reads are retired. Staff analytics and artwork
QR counts remain.

Seed density is not adjusted to obtain area releases. Count qualifying seed weeks
from the real retained GPS and exact area-membership partitions; report zero
honestly if none qualify. Worker and auto-end verification must compare the
financial records before and after the sweep. Local verification evidence lives
in the owner-designated REQ-311 evidence folder; these rules do not claim a fresh
seed run, external deployment or legal approval.

## REQ-312 demo live cars

The seed starts one active `demo-live-v1` trip on the main Abuja campaign and one
on "Marula Kitchens — Wuse Lunch Rush", each on an unbound reporting assignment,
so neither can earn money. Each trip gets 40 minutes of staggered history: one
batch of five fixes per five-minute slot, each received at its slot's end, so
the car shows on the advertiser "On the road now" map from the moment of seeding.

`DEMO_LIVE_CAR_REFRESH` defaults to `false`. Local Compose enables it for the
worker, and the client preview can enable it explicitly in the preview worker
environment. The worker submits a deterministic batch per missed five-minute
slot through the driver ingest path and records the same GPS health counters as
the API. Production refuses the refresh. `ALLOW_DEMO_SEED` controls seed access
independently.

- **Path.** Each car drives a 4.7 km road out and back every 20 minutes at about
  8 m/s, accuracy 8 m. The road lies inside both campaigns' target zones and clear
  of the Three Arms exclusion. Each trip has its own lane, phase and a few metres
  of trip-specific jitter, so the cars never share a fix or form a route-replay
  group. Every 30 minutes the car moves well over 200 m, so the map's parked check
  never hides it. The privacy rules are unchanged: 15-minute delay, five-minute
  bucket, 30-minute window, rounding to three decimals.
- **Cap and volume.** The job feeds a trip for at most 12 hours after it starts:
  60 fixes and 12 batches an hour per car, about 1,500 fixes and 300 batches for
  both cars over a full 12 hours.
- **Worker downtime.** A repeat run in the same slot is a duplicate and adds no
  rows. A single missed five-minute run is caught up with no gap on the map. If
  the worker misses two runs in a row (roughly 5–10 minutes of downtime), the map
  shows a gap until it catches up. After 2 hours with no location the trip
  auto-ends (REQ-264). Rerunning the demo seed starts a fresh trip after an
  automatic end. At the 12-hour cap the worker seals the capped trip through
  the driver's End service and starts a fresh one on the same reporting
  assignment. Rollover stops when the campaign or assignment is no longer
  usable. These unbound assignments earn no pay.
- **Rejected alternative:** future-dated fixes. Ingest refuses a future
  `recorded_at`, and a future `received_at` would claim a receipt that hasn't
  happened.

## Seeded content inventory

This one table lists persisted names and human-written fields, including frozen text and media wording. The established `@demo.mobility.local` sign-ins remain working as the brief requires. The guarded automatic-payout actor and exact approval audit references are existing technical identities rather than invented human notes.

| Record / human-written field | Seeded content |
| --- | --- |
| `advertiser_organizations.billing_contact_name` | Adesola Aderemi<br>Ejiro Oghene<br>Funmilayo Ajayi<br>Halima Mohammed<br>Ijeoma Nwachukwu<br>Kabir Usman<br>Osahon Igbinosa<br>Tamuno Briggs<br>Uche Nnaji<br>Yetunde Akinyemi |
| `advertiser_organizations.billing_email` | accounts@marulakitchens.ng<br>adesola.aderemi@copperfinch.ng<br>ejiro.oghene@dovecrescent.ng<br>funmilayo.ajayi@lindenharbour.ng<br>halima.mohammed@oriolebooks.ng<br>ijeoma.nwachukwu@junipercourt.ng<br>kabir.usman@mangogrove.ng<br>osahon.igbinosa@sableridge.ng<br>tamuno.briggs@beryllane.ng<br>uche.nnaji@cedarbay.ng<br>yetunde.akinyemi@astervale.ng |
| `advertiser_organizations.name` | Aster Vale Foods<br>Beryl Lane Grocers<br>Cedar Bay Furnishings<br>Copper Finch Bakery<br>Dove Crescent Laundry<br>Juniper Court Pharmacy<br>Linden Harbour Clothing<br>Mango Grove Interiors<br>Marula Kitchens<br>Oriole Books<br>Sable Ridge Travel<br>Wren Hill Stationers |
| `advertiser_organizations.operational_contact_email` | adesola.aderemi@copperfinch.ng<br>ejiro.oghene@dovecrescent.ng<br>funmilayo.ajayi@lindenharbour.ng<br>halima.mohammed@oriolebooks.ng<br>ijeoma.nwachukwu@junipercourt.ng<br>kabir.usman@mangogrove.ng<br>osahon.igbinosa@sableridge.ng<br>tamuno.briggs@beryllane.ng<br>uche.nnaji@cedarbay.ng<br>yetunde.akinyemi@astervale.ng |
| `advertiser_organizations.operational_contact_name` | Adesola Aderemi<br>Ejiro Oghene<br>Funmilayo Ajayi<br>Halima Mohammed<br>Ijeoma Nwachukwu<br>Kabir Usman<br>Osahon Igbinosa<br>Tamuno Briggs<br>Uche Nnaji<br>Yetunde Akinyemi |
| `audience_deliveries.adapter_name` | controlled-csv-v1 |
| `audit_events.metadata.after.reason` | Finance has checked the bank advice; transfers can continue.<br>Hold transfers while Finance checks today's bank advice. |
| `audit_events.metadata.before.reason` | Hold transfers while Finance checks today's bank advice. |
| `audit_events.metadata.note` | The upload matches the route recorded that morning.<br>The upload repeats a point already recorded on this route. |
| `audit_events.metadata.purpose` | person_payee_approval |
| `audit_events.metadata.reason` | Finance has checked the bank advice; transfers can continue.<br>Hold transfers while Finance checks today's bank advice.<br>Please hold deliveries while the Wuse showroom is repainted.<br>Please hold lunch deliveries while the Wuse kitchen is renovated.<br>Return the campaign payment after the advertiser's cancellation.<br>person_payee_approval:3641fbe3-1431-44bd-a679-e8397a5f166a<br>vehicle_approval:a6e1ba6d-0f2d-4439-a8da-a02dabea0a35 |
| `audit_events.metadata.rejection_reason` | Please enlarge the phone number before printing. |
| `audit_events.metadata.resolution_note` | The car remained at the depot during the recorded trip.<br>The driver was waiting at the market entrance; the route checks out. |
| `campaign_assignments.notes` | All agreed routes completed by Friday.<br>Collect the catering panels at the Wuse office on Friday.<br>Collect the door panels at the Wuse office.<br>Deliver lunch orders around Wuse II and Wuse.<br>Market deliveries finished on Friday. |
| `campaign_assignments.offer_terms.branding.campaign_name` | Aster Vale Foods — Wuse Deliveries<br>Beryl Lane Grocers — Market Routes<br>Cedar Bay Furnishings — Wuse Showroom<br>Linden Harbour Clothing — Wuse Commute<br>Marula Kitchens — Wuse Office Lunch<br>Marula Kitchens — Wuse II Lunch Deliveries<br>Marula Kitchens — Wuse Lunch Routes<br>Marula Kitchens — Wuse Lunch Rush<br>Marula Kitchens — Wuse Weekend Catering<br>Oriole Books — Wuse Reading Week<br>Sable Ridge Travel — Jabi Travel Enquiries |
| `campaign_assignments.offer_terms.creative.name` | Aster Vale Foods door panel<br>Beryl Lane Grocers door panel<br>Cedar Bay Furnishings door panel<br>Door panel — teal<br>Linden Harbour Clothing door panel<br>Marula Kitchens door panel<br>Oriole Books door panel<br>Sable Ridge Travel door panel |
| `campaign_assignments.offer_terms.service_area.city` | abuja |
| `campaign_assignments.offer_terms.zones.bonus[].name` | Aminu Kano Crescent<br>Wuse shops<br>Wuse II offices |
| `campaign_assignments.offer_terms.zones.exclusion[].name` | Utako motor park access |
| `campaign_assignments.offer_terms.zones.premium[].name` | Jabi Lake Road<br>Wuse offices<br>Wuse bookshops<br>Wuse district<br>Wuse Market Corridor<br>Wuse II offices<br>Wuse II shops |
| `campaign_assignments.offer_terms.zones.target[].name` | Jabi Lake Road<br>Wuse offices<br>Wuse bookshops<br>Wuse district<br>Wuse Market Corridor<br>Wuse II offices<br>Wuse II shops |
| `campaign_cancellation_settlement_revisions.snapshot.reason` | Please cancel the Asokoro launch until the new branch is ready.<br>Please cancel the collection campaign; the van delivery has been delayed. |
| `campaign_cancellations.reason` | Please cancel the Asokoro launch until the new branch is ready.<br>Please cancel the collection campaign; the van delivery has been delayed. |
| `campaign_change_requests.impact_preview.after.campaign_name` | Aster Vale Foods — Wuse Deliveries<br>Marula Kitchens — Wuse Lunch Routes |
| `campaign_change_requests.impact_preview.before.campaign_name` | Aster Vale Foods — Wuse Deliveries<br>Marula Kitchens — Wuse Lunch Routes |
| `campaign_change_requests.impact_preview.request_reason` | Please cover the next week of office deliveries.<br>Please extend the lunch deliveries for another week. |
| `campaign_creatives.name` | Aster Vale Foods door panel<br>Beryl Lane Grocers door panel<br>Cedar Bay Furnishings door panel<br>Copper Finch Bakery door panel<br>Door panel — teal<br>Dove Crescent Laundry door panel<br>Juniper Court Pharmacy door panel<br>Linden Harbour Clothing door panel<br>Mango Grove Interiors door panel<br>Marula Kitchens door panel<br>Oriole Books door panel<br>Sable Ridge Travel door panel |
| `campaign_financial_authorizations.reason` | Full payment received for the agreed routes. |
| `campaign_payout_rule_revisions.reason` | Daily rate agreed for the scheduled routes. |
| `campaign_zones.description` | Deliver lunch orders to offices along Aminu Kano Crescent.<br>Busy junction; avoid during campaigns.<br>Heavy motor park traffic; avoid during campaigns.<br>Invite readers to bookshops along Aminu Kano Crescent.<br>Promote local deliveries around Adetokunbo Ademola Crescent shops.<br>Promote lunch deliveries along Aminu Kano Crescent.<br>Promote the reading week around Wuse bookshops.<br>Promote weekend orders around Aminu Kano Crescent shops.<br>Reach furniture shoppers along Adetokunbo Ademola Crescent.<br>Reach households along the Maitama neighbourhood routes.<br>Reach lunch customers along the Wuse II and Wuse routes.<br>Reach office workers along Aminu Kano Crescent.<br>Reach shops along the Wuse market routes.<br>Reach shops and offices along the Wuse II and Wuse routes.<br>Reach travellers along Jabi Lake Road in Jabi.<br>Reach weekday customers around Area 11 offices. |
| `campaign_zones.name` | Jabi Lake Road<br>Aminu Kano Crescent<br>Utako motor park access<br>Garki offices<br>Wuse offices<br>Wuse bookshops<br>Wuse district<br>Wuse Market Corridor<br>Maitama homes<br>Wuse shops<br>Wuse II offices<br>Wuse II shops<br>Wuse II bookshops |
| `campaigns.description` | Bring weekday lunch deliveries to offices around Garki.<br>Bring weekday lunches to offices along Adetokunbo Ademola Crescent.<br>Bring weekday lunches to offices around Maitama.<br>Deliver lunch orders around Wuse II and Wuse.<br>Deliver weekday lunches around Wuse II offices.<br>Delivery visibility around Abuja offices.<br>Introduce a lunch collection point for Jabi residents.<br>Introduce doorstep laundry collection around Asokoro.<br>Introduce the new furniture collection around Maitama.<br>Invite readers to the weekend book fair around Wuse II.<br>Lunchtime visibility around Wuse II offices.<br>Offer weekend lunch deliveries around Wuse II homes.<br>Promote weekend bread orders around Wuse II.<br>Promote weekend catering orders around Wuse II.<br>Reach households along the Jabi collection route.<br>Visibility along Wuse district commuter routes.<br>Visibility around Garki offices before the shop opens.<br>Visibility around Abuja markets and neighbourhood shops.<br>Visibility around shops and offices in Abuja. |
| `campaigns.name` | Aster Vale Foods — Wuse Deliveries<br>Beryl Lane Grocers — Market Routes<br>Cedar Bay Furnishings — Wuse Showroom<br>Copper Finch Bakery — Weekend Orders<br>Dove Crescent Laundry — Home Collection<br>Dove Crescent Laundry — Asokoro Collection<br>Juniper Court Pharmacy — Garki Opening<br>Linden Harbour Clothing — Wuse Commute<br>Mango Grove Interiors — Maitama Collection<br>Marula Kitchens — Garki Office Lunch<br>Marula Kitchens — Wuse Office Lunch<br>Marula Kitchens — Wuse II Lunch Deliveries<br>Marula Kitchens — Wuse Lunch Routes<br>Marula Kitchens — Jabi Lunch Collection<br>Marula Kitchens — Maitama Office Lunch<br>Marula Kitchens — Wuse Lunch Rush<br>Marula Kitchens — Wuse Weekend Catering<br>Marula Kitchens — Wuse II Weekend Lunch<br>Oriole Books — Wuse Reading Week<br>Oriole Books — Wuse II Book Fair<br>Sable Ridge Travel — Jabi Travel Enquiries |
| `commercial_quotation_revisions.line_items[].description` | Vehicle advertising on the agreed routes |
| `commercial_quotation_revisions.payment_terms.notes` | Payment before printing and installation. |
| `commercial_quote_requests.request_details.notes` | Please quote for weekday visibility around the selected areas.<br>Please quote for weekend bread orders around Wuse II. |
| `commercial_terms.line_items[].description` | Vehicle advertising on the agreed routes |
| `commercial_terms.payment_terms.notes` | Payment before printing and installation. |
| `complaint_messages.body` | Can the cars cover Aminu Kano Crescent before lunch?<br>Could you send the invoice with our Wuse office address?<br>My Tuesday trip ended near Wuse II but the earnings are still pending.<br>Please cancel the Asokoro launch until the new branch is ready.<br>Please cancel the collection campaign; the van delivery has been delayed.<br>Please cancel this campaign; our shop refit starts next week.<br>Please visit the Wuse office tomorrow morning for a replacement.<br>The app stopped recording after I left the fuel station.<br>The campaign has been cancelled.<br>The corrected panel is fitted and the photos are attached.<br>The lunch menu on the back panel needs the new phone number.<br>The rear sticker is lifting at the left corner.<br>Yes, the morning route includes Aminu Kano Crescent.<br>Your route has been checked and the missing section has been corrected. |
| `creative_review_events.rejection_reason` | Please enlarge the phone number before printing. |
| `creative_review_events.reviewed_snapshot.name` | Aster Vale Foods door panel<br>Beryl Lane Grocers door panel<br>Cedar Bay Furnishings door panel<br>Copper Finch Bakery door panel<br>Door panel — teal<br>Dove Crescent Laundry door panel<br>Juniper Court Pharmacy door panel<br>Linden Harbour Clothing door panel<br>Mango Grove Interiors door panel<br>Marula Kitchens door panel<br>Oriole Books door panel<br>Sable Ridge Travel door panel |
| `disclosure_query_decisions.reason` | privacy_floor_passed |
| `driver_applications.email` | abdulrahman.yusuf@mail.ng<br>ayodele.bakare@mail.ng<br>nneka.umeh@mail.ng<br>suleiman.idris@mail.ng |
| `driver_applications.full_name` | Abdulrahman Yusuf<br>Ayodele Bakare<br>Nneka Umeh<br>Suleiman Idris |
| `driver_phone_versions.masked_phone` | 000••••0000 |
| `driver_profiles.license_number` | ABJ-2023-49158<br>LAG-2024-58219<br>LAG-2024-58301<br>LAG-2024-58302<br>LAG-2024-58303<br>LAG-2024-58304<br>LAG-2024-58305<br>LAG-2024-58306<br>LAG-2024-58307<br>LAG-2024-58308<br>LAG-2024-58309 |
| `driver_profiles.usual_areas` | asokoro<br>garki, wuse<br>garki<br>gwarinpa<br>jabi<br>jabi, utako<br>kubwa<br>lugbe<br>maitama<br>utako<br>wuse<br>wuse, wuse_ii<br>wuse_ii |
| `earnings_ledger_entries.description` | No earnings for this route<br>Trip payout |
| `evidence_verifications.result_note` | All panels are secure and the phone number is readable.<br>Meet the driver near Wuse II market after the morning route.<br>Please check the rear panel at the Wuse office.<br>The rear panel is peeling; arrange a replacement before the next route. |
| `exposure_scores.result_snapshot.label` | Exposure score |
| `file_upload_intents.original_filename` | aster-vale-foods.png<br>ayodele-bakare-driver-license.png<br>ayodele-bakare-driver-photo.png<br>ayodele-bakare-insurance.png<br>ayodele-bakare-registration.png<br>ayodele-bakare-signed-agreement.png<br>ayodele-bakare-vehicle-photo.png<br>back.png<br>beryl-lane-grocers.png<br>cedar-bay-furnishings.png<br>close_up.png<br>copper-finch-bakery.png<br>dove-crescent-laundry.png<br>front.png<br>juniper-court-pharmacy.png<br>left.png<br>linden-harbour-clothing.png<br>mango-grove-interiors.png<br>marula-kitchens.png<br>nneka-umeh-driver-license.png<br>nneka-umeh-driver-photo.png<br>nneka-umeh-insurance.png<br>nneka-umeh-registration.png<br>nneka-umeh-signed-agreement.png<br>nneka-umeh-vehicle-photo.png<br>oriole-books.png<br>right.png<br>sable-ridge-travel.png<br>suleiman-idris-driver-license.png<br>suleiman-idris-driver-photo.png<br>suleiman-idris-insurance.png<br>suleiman-idris-registration.png<br>suleiman-idris-signed-agreement.png<br>suleiman-idris-vehicle-photo.png |
| `file_upload_intents.purpose` | creative<br>driver_kyc<br>installation_evidence<br>vehicle_evidence |
| `fraud_flags.description` | A physical display spot check failed and requires staff review.<br>Consecutive location pings had an excessive time gap.<br>Observed speed exceeded configured threshold.<br>Poor GPS accuracy ratio exceeded configured threshold.<br>Stationary time ratio exceeded configured threshold.<br>Trip route ended close to its start after significant distance.<br>Trip route intersected an exclusion zone. |
| `fraud_flags.resolution_note` | The car remained at the depot during the recorded trip.<br>The driver was waiting at the market entrance; the route checks out. |
| `invoice_issuer_profiles.contact_email` | terraxmediacompany@gmail.com |
| `invoice_issuer_profiles.contact_phone` | 07074200080 |
| `invoice_issuer_profiles.invoice_wording` | Vehicle advertising |
| `invoice_issuer_profiles.legal_name` | Terrax Media Company Ltd |
| `invoice_issuer_profiles.registered_address` | 73 Lome Crescent, Wuse Zone 7, Abuja |
| `invoices.customer_snapshot.name` | Aster Vale Foods<br>Beryl Lane Grocers<br>Cedar Bay Furnishings<br>Dove Crescent Laundry<br>Linden Harbour Clothing<br>Marula Kitchens<br>Oriole Books |
| `invoices.issuer_snapshot.bank_account_name` | Terrax Media Company Ltd |
| `invoices.issuer_snapshot.bank_name` | Moniepoint |
| `invoices.issuer_snapshot.legal_name` | Terrax Media Company Ltd |
| `invoices.line_items[].description` | Vehicle advertising on the agreed routes |
| `manual_driver_contact_tasks.completion_note` | Amina can visit the Wuse office on Thursday.<br>Chinedu was driving; call again after six. |
| `manual_driver_contact_tasks.purpose` | Arrange an installation visit |
| `notifications.payload.campaign_name` | Marula Kitchens — Wuse Lunch Routes |
| `payment_receipts.evidence_reference` | Transfer advice received by Finance. |
| `payment_receipts.payer_name` | Aster Vale Foods<br>Beryl Lane Grocers<br>Cedar Bay Furnishings<br>Dove Crescent Laundry<br>Linden Harbour Clothing<br>Marula Kitchens<br>Oriole Books |
| `payout_automatic_controls.reason` | Finance has checked the bank advice; transfers can continue. |
| `payout_submission_intents.provider_name` | fake |
| `quarantined_ping_batches.resolution_note` | The upload matches the route recorded that morning.<br>The upload repeats a point already recorded on this route. |
| `receipt_lifecycle_events.reason` | First instalment received; the balance is due before printing.<br>Return the campaign payment after the advertiser's cancellation.<br>Transfer amount matches the accepted quotation. |
| `refund_settlements.reason` | Returned the full payment before printing began. |
| `report_issuances.snapshot.metrics[].label` | Driver campaign cost<br>Modelled potential contacts<br>Verified vehicle movement |
| `report_issuances.snapshot.metrics[].values[].label` | Active tracking time<br>Distance<br>NGN<br>Trip count<br>Value |
| `stored_files.original_filename` | aster-vale-foods.png<br>ayodele-bakare-driver-license.png<br>ayodele-bakare-driver-photo.png<br>ayodele-bakare-insurance.png<br>ayodele-bakare-registration.png<br>ayodele-bakare-signed-agreement.png<br>ayodele-bakare-vehicle-photo.png<br>back.png<br>beryl-lane-grocers.png<br>cardvert-campaign-performance-analysis-v1.csv<br>cardvert-campaign-performance-analysis-v1.pdf<br>cedar-bay-furnishings.png<br>close_up.png<br>copper-finch-bakery.png<br>dove-crescent-laundry.png<br>front.png<br>juniper-court-pharmacy.png<br>left.png<br>linden-harbour-clothing.png<br>mango-grove-interiors.png<br>marula-kitchens.png<br>nneka-umeh-driver-license.png<br>nneka-umeh-driver-photo.png<br>nneka-umeh-insurance.png<br>nneka-umeh-registration.png<br>nneka-umeh-signed-agreement.png<br>nneka-umeh-vehicle-photo.png<br>oriole-books.png<br>right.png<br>sable-ridge-travel.png<br>suleiman-idris-driver-license.png<br>suleiman-idris-driver-photo.png<br>suleiman-idris-insurance.png<br>suleiman-idris-registration.png<br>suleiman-idris-signed-agreement.png<br>suleiman-idris-vehicle-photo.png |
| `stored_files.purpose` | creative<br>driver_kyc<br>installation_evidence<br>report_export<br>vehicle_evidence |
| `traffic_density_profiles.description` | Weekday traffic around Abuja offices and markets.<br>Weekday traffic around Wuse and Garki offices.<br>Weekend traffic around Abuja shopping streets. |
| `traffic_density_profiles.name` | Abuja office traffic<br>Abuja weekday traffic<br>Abuja weekend traffic |
| `trip_sessions.end_reason` | driver_finished |
| `trip_sessions.seal_reason` | client_complete |
| `users.email` | abdulrahman.yusuf@mail.ng<br>accounts@wrenhill.example<br>adesola.aderemi@copperfinch.ng<br>admin@demo.mobility.local<br>advertiser2@demo.mobility.local<br>advertiser@demo.mobility.local<br>aisha.garba@terraxmedia.com<br>automatic-payouts@cardvert.invalid<br>ayodele.bakare@mail.ng<br>chiamaka.obi@terraxmedia.com<br>chukwudi.agu@mail.ng<br>driver.wuse@demo.mobility.local<br>driver01@demo.mobility.local<br>driver02@demo.mobility.local<br>driver03@demo.mobility.local<br>driver04@demo.mobility.local<br>driver05@demo.mobility.local<br>driver06@demo.mobility.local<br>driver07@demo.mobility.local<br>driver08@demo.mobility.local<br>driver09@demo.mobility.local<br>driver@demo.mobility.local<br>efe.okoro@terraxmedia.com<br>ejiro.oghene@dovecrescent.ng<br>fatima.adamu@mail.ng<br>funmilayo.ajayi@lindenharbour.ng<br>halima.mohammed@oriolebooks.ng<br>hauwa.sani@terraxmedia.com<br>ibrahim.danjuma@terraxmedia.com<br>ijeoma.nwachukwu@junipercourt.ng<br>kabir.usman@mangogrove.ng<br>nneka.umeh@mail.ng<br>obinna.onyekachi@mail.ng<br>olumide.fashola@terraxmedia.com<br>osahon.igbinosa@sableridge.ng<br>suleiman.idris@mail.ng<br>tamuno.briggs@beryllane.ng<br>temitope.ojo@terraxmedia.com<br>uche.nnaji@cedarbay.ng<br>yetunde.akinyemi@astervale.ng<br>yewande.afolabi@mail.ng |
| `users.full_name` | Abdulrahman Yusuf<br>Adesola Aderemi<br>Aisha Garba<br>Amina Bello<br>Ayodele Bakare<br>Babatunde Lawal<br>Bola Adeyemi<br>Cardvert (automatic payouts)<br>Chiamaka Obi<br>Chinedu Okafor<br>Chukwudi Agu<br>Efe Okoro<br>Ejiro Oghene<br>Emeka Nwankwo<br>Fatima Adamu<br>Folashade Akinwale<br>Funmilayo Ajayi<br>Halima Mohammed<br>Hauwa Sani<br>Ibrahim Danjuma<br>Ifeanyi Nwosu<br>Ijeoma Nwachukwu<br>Kabir Usman<br>Kemi Balogun<br>Musa Abdullahi<br>Ngozi Eze<br>Nkiru Chukwu<br>Nneka Umeh<br>Obinna Onyekachi<br>Olumide Fashola<br>Osahon Igbinosa<br>Seyi Ogunleye<br>Suleiman Idris<br>Tamuno Briggs<br>Temitope Ojo<br>Tunde Adebayo<br>Uche Nnaji<br>Yetunde Akinyemi<br>Yewande Afolabi<br>Zainab Musa |
| `vehicles.color` | Black<br>Blue<br>Grey<br>Red<br>Silver<br>White |
| `vehicles.make` | Honda<br>Hyundai<br>Kia<br>Nissan<br>Suzuki<br>Toyota |
| `vehicles.model` | Accord<br>Camry<br>Civic<br>Corolla<br>Elantra<br>Every<br>Rio<br>Sienna<br>Urvan |
| `vehicles.plate_number` | ABC-926-KL<br>ABJ-219-XY<br>ABJ-347-JM<br>ABJ-482-KD<br>ABJ-603-MR<br>ABJ-604-NU<br>ABJ-605-SI<br>ABJ-715-FM<br>ABJ-763-RS<br>BWR-315-HG<br>BWR-528-HP<br>BWR-681-WZ<br>GWA-204-NP<br>GWA-592-TV<br>GWA-824-CN<br>KUJ-637-BD<br>KUJ-916-NB<br>KWL-458-PQ |
| `whatsapp_consents.purpose` | Installation and trip updates |
| Artwork and installation photo text | Marula Kitchens; Lunch delivered.; Good Food Brighter Days; each fictional business name above; Closer to your neighbourhood; Lagos • Abuja |
| Applicant document artwork | Driver licence; Portrait; Vehicle advertising agreement; Vehicle registration; Insurance; Vehicle photo; each applicant's full name above; Abuja; I agree to keep the panels fitted and report any damage promptly.; Signed; ABJ-2024-58219; ABJ-603-MR; Toyota Corolla White 2020 |

## Wave 2 C renewal and phone examples — 7 October 2026

Development/preview drivers use synthetic Nigerian-format +234 numbers.
The deliberately invalid national prefix keeps them distinct from real subscriber numbers.
No WhatsApp/SMS is sent by the application or seed.

| Login | Driver / destination | Fictional saved phone |
| --- | --- | --- |
| driver@demo.mobility.local | Emeka Nwankwo | +2340000000100 |
| driver01@demo.mobility.local | Amina Bello | +2340000000101 |
| driver02@demo.mobility.local | Chinedu Okafor | +2340000000102 |
| driver03@demo.mobility.local | Tunde Adebayo | +2340000000103 |
| driver04@demo.mobility.local | Ngozi Eze | +2340000000104 |
| driver05@demo.mobility.local | Bola Adeyemi | +2340000000105 |
| driver06@demo.mobility.local | Ifeanyi Nwosu | +2340000000106 |
| driver07@demo.mobility.local | Kemi Balogun | +2340000000107 |
| driver08@demo.mobility.local | Seyi Ogunleye | +2340000000108 |
| driver09@demo.mobility.local | Zainab Musa | +2340000000109 |
| abdulrahman.yusuf@mail.ng | Abdulrahman Yusuf | +2340000000110 |
| nneka.umeh@mail.ng | Nneka Umeh | +2340000000111 |
| ayodele.bakare@mail.ng | Ayodele Bakare | +2340000000112 |
| suleiman.idris@mail.ng | Suleiman Idris | +2340000000113 |
| damilola.akinwale@demo.mobility.local | Damilola Akinwale | +2340000000114 |
| driver.wuse@demo.mobility.local | Musa Abdullahi | +2340000000115 |
| Terrax development/preview destination | Owner-authorized demo contact | +2347068369842 |

Abdulrahman Yusuf, Nneka Umeh, Ayodele Bakare and Suleiman Idris are applicant
drivers whose logins are invited, not active. They have a seeded password, but
since D162/REQ-315 (13 Nov 2026) only active users can sign in, so these four
are refused at login. Show their applications from the admin side. Abdulrahman has
sent nothing yet; the other three sent both their details and their car.

Damilola Akinwale (`LagosRoutes2026!`) has an active login, a readable
renewal example with only the driving licence rejected as unreadable, and only
insurance marked expired on 3 October 2026 for ABJ-714-KM. The six clearly fictional
PNG documents are privately stored and scanned through the existing seed
pipeline. The insurance date is an explicit fictional fixture, not a client renewal interval.
Work remains pending until the current complete identity/bank and car revisions
pass the existing review gates. Reruns preserve submitted revisions and decisions.

Use Profile → Your documents to upload replacements; review them in the driver's
Documents section. View each current document; Show NIN and bank View remain
separate audited reads. Bank approval still requires verification authority.
For the phone demonstration, save the driver's fictional number, tap Verify my
phone, then enter the displayed code and that same sender in Phone → Record
phone verification, or Support → Driver contact. Staff never fetch the code.
D117/REQ-216 supersedes the old temporary destination and operator settings:
all default examples use the client Terrax support number +2347074200080
(07074200080). Code expiry, attempt limits and staff audit remain. Approved
message wording remains a controller launch-checklist responsibility.
Preview deployment is a separate owner action; this change provides configuration
and source only.

Historical 7 October checkpoint (superseded for the primary driver by REQ-148
below): existing Start demo drivers retained the trusted no-application/no-KYC baseline.
The seed does not manufacture approved KYC or car snapshots without reviewed
documents. Its existing synthetic payee, encrypted zero-value bank details and
payout verification fixtures remain unchanged and are reused on rerun.

### Abuja geography and temporary demo contact (REQ-125, REQ-145)

Campaigns, routes and GPS use master's canonical Abuja geometry and named districts, including Garki, Central Business District, Wuse, Utako and Maitama. Master governs the idle primary driver, full-workday routes and separate next-day reconciliations. The wave's earlier compact Wuse-coordinate transformation is replaced. Brands are fictional; neighbourhood and street names are real. Fresh isolated development databases exercise this design; immutable financial/trip history is never rewritten on rerun.

Driver numbers +2340000000100 through +2340000000115 are synthetic E.164-shaped fixtures, not Nigerian subscriber numbers (the national prefix begins with zero). They are never sent messages. Terrax’s temporary destination +2347068369842 is the owner’s own number, authorized for local/preview demonstration only; REQ-143 asks the PM for Terrax’s real preview WhatsApp number. Production/staging settings remain blank and their existing operator/wording gates remain binding.

## Primary demo trip documents — 8 October 2026

REQ-148 restores the primary Emeka Nwankwo login's normal current-document
example. Six clearly fictional PNGs belong to that driver and are privately
stored/scanned. Existing submission and review services record person/payee and
ABJ-482-KD approvals, exact NIN/bank/file access audits and accepted document
outcomes. Licence, insurance and car approval use a 90-day demonstration horizon
from initial seeding; this is fixture data, not a client expiry policy. Reseeding
preserves existing submissions, files, reviews and dates. Damilola's rejected
licence and expired insurance remain the renewal examples. Production work
checks and financial history are unchanged.
