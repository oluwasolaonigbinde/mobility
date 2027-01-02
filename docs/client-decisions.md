# Client decisions — what the client wants now, and how it changed

Start here when the owner says "the client said…". Each topic states the
**current rule** in plain words, links the questions still open, and keeps a
dated **history** so earlier rules are never lost. Work items live in
[requests.md](requests.md); source documents are listed in
[client-documents/README.md](client-documents/README.md).

## How this file relates to the formal record

This file is the plain-language index. The formal record stays in
[decisions-log.md](decisions-log.md): Part 1 is the append-only log of decisions
(`D1`, `D2`, …) and Part 2 holds the questionnaire items `Q1`–`Q34`. Every
current rule below cites the D-row or Q-row that governs it or, where none
exists yet, the dated client answer it comes from. If this file and
the formal record ever disagree, the newest D-row wins; fix this file in the
same change.

## How to record a change

When the client, the PM or the owner changes or adds a rule:

1. Add a row to [requests.md](requests.md) first (see its rules).
2. Find the topic here. Move its current rule into **History** as a dated line
   (what it was, and when it stopped applying), then write the new current
   rule. Add a topic if none fits. Never delete history.
3. If the change affects product behaviour, money, privacy, eligibility or
   security, also add a new D-row to decisions-log Part 1, update the affected
   Q-row in Part 2 (if there is one), and, when a design rule changes, edit
   that rule in place in `docs/architecture.md` (D186: no changelog or
   amendment entry), all in the same commit.
4. Put open questions in [requests.md](requests.md) as `NEEDS ANSWER` rows and
   link them under **Still open**; do not copy the question text here.
5. When the work merges, add "Built in `<commit>`" to the history line.

Live accepted work is never repriced or silently changed (D14, D21, D80).
There is no live data yet: D80 removes obsolete development payout v1–v3 and
evidence v1 instead of preserving their old formats (REQ-161).

The owner approved a single development database baseline on 13 October 2026
("squash yes", D83/REQ-167/169). There are no live users or customer data.
Current database protections and bootstrap facts are preserved and verified;
disposable old development databases are recreated from the baseline.
Built in `54ddc893`; exact full schema parity, bootstrap, seeds and protection
reviews pass, with full branch verification `38539599622` green.

## Topics

- [Product and brand](#product-and-brand)
- [Staff roles and departments](#staff-roles-and-departments)
- [Pricing and quotations](#pricing-and-quotations)
- [Advertiser payments](#advertiser-payments)
- [Invoices and VAT](#invoices-and-vat)
- [Budgets and alerts](#budgets-and-alerts)
- [Campaign lifecycle and changes](#campaign-lifecycle-and-changes)
- [Cancellation and refunds](#cancellation-and-refunds)
- [Artwork](#artwork)
- [Matching, offers and activity](#matching-offers-and-activity)
- [Drivers and vehicles](#drivers-and-vehicles)
- [Installation photos](#installation-photos)
- [Tracking and stopped time](#tracking-and-stopped-time)
- [Driver pay](#driver-pay)
- [Payout approval and timing](#payout-approval-and-timing)
- [Fraud holds and earnings release](#fraud-holds-and-earnings-release)
- [Complaints and support](#complaints-and-support)
- [Notifications and contact](#notifications-and-contact)
- [Advertiser reporting and privacy](#advertiser-reporting-and-privacy)
- [Retargeting and ad platforms](#retargeting-and-ad-platforms)
- [Pilot shape, permits and launch](#pilot-shape-permits-and-launch)
- [Hosting, accounts and providers](#hosting-accounts-and-providers)
- [Legal, privacy and retention](#legal-privacy-and-retention)
- [File uploads](#file-uploads)
- [Sign-in security and availability](#sign-in-security-and-availability)
- [CI dependency security](#ci-dependency-security)
- [Demo and staging external-input placeholders](#demo-and-staging-external-input-placeholders)
- [Admin portal](#admin-portal)

---

### Product and brand

**20 October orchestrator screenshot review (D129):** Keep the approved direction,
with compact Home cards, whole hero vans and wrapped names, Running/Finished state
words and Dates headings. Refresh belongs inside populated map cards; no Home
campaign selector. Show map/performance before campaign assets, then the unchanged
Booked and Details/Manage. Every asset has an image thumbnail or honest PDF tile,
with one way to change a design. Fill the driver van's panel with the real
image; show a real job area/Avoid map only from existing frozen geometry, without
a new endpoint. Use Cardvert's existing mark in the white admin shell. These are
orchestrator refinements, not new client decisions. Unavailable and privacy-withheld
figures must have distinct, plain explanations; cars say As of about 15 minutes
ago, with D118's Nigeria-day chart and no advertiser UTC wording. Where areas
are drawn (the Map tab since REQ-372), preserve D116's removal of bonus areas
and use the plain intro: Draw the areas where you want your advert seen. Mark any places cars
should avoid. No extra-area legend or pill remains after integration.

**23 October taste round 2 (orchestrator, D129):** Style advertiser and staff
report presentation with the existing shared cards, stacked fields, buttons,
headings and download rows. Keep report logic, dates, validation and accessible
names unchanged; explain charts, spreadsheets and hidden results in plain words.
Refit Home maps after panel-size changes so every real boundary has padding.
Staff section tabs sit directly below the header with an opaque background.

**20 October approved additions (D120, D125–128 / REQ-220/221/226–229):** Use
the approved background-additions look: soft decorative Abuja skyline, faint
Terrax stripes, cream/green backgrounds and white content. Advertiser Home has
a fixed Terrax-van hero and actual artwork alongside the real campaign map;
driver jobs put the actual frozen advert on the same van with Where to drive
and Avoid chips. Figures carry no icon tiles (owner, 27 December 2026, REQ-429);
the menu keeps its megaphone for campaigns. Maps show
actual areas with the existing component and activeMapStyle; no drawn roads or
landmarks for a real campaign. The street map is our self-hosted Nigeria map (D180). Admin is plain white,
minimal and spacious through shared styling, with existing behaviour/drawers.
One Account combines company and sign-in details; invoices live only in Billing,
linked from campaigns; Billing's approved design stays. Campaigns has a simple
date timeline, shown below the list from two campaigns up, and advertiser/staff
campaign pages/rows show Day X of Y while a campaign is running or paused, using
current campaign dates, including extensions, with no new usage/delivery warning.
The per-campaign Booked figure now shows amounts only, with no bar, percentage
or colour (owner, 27–29 October 2026, REQ-253); D103/D104 money authority stays.

**Current rule:** The business is **Terrax Media**; the product and app are
**Cardvert** (Q29). Signed-in screens say "Terrax Media" when a person acts
(reviews, approvals, payments) and "Cardvert" for automatic actions; times read
"Nigeria time (WAT)" (D38a). Advertiser, driver and staff screens never show hashes,
run IDs or fingerprints (D154 supersedes D38c staff presentation). Stored records
and existing issued downloads retain their original data. One white and
brand-green signed-in design replaces the switchable directions and picker
(D98/REQ-181/185). Advertiser and driver screens use friendly sans type and the
Terrax mark beside Cardvert. Advertisers use a side list and a left phone drawer;
campaign sub-pages are tabs. Admin uses the minimal white shared styling approved
on 20 October, retaining its operations and side panels. Operational changes are limited to the owner-approved audit items, including enquiry handling, report re-runs and staff cancellation (D97). The public site's separate styling stays.
The public website uses **Register your company** for `/register/company`
(`/register` offers every way to join, D241), **Ask a
question** for its on-site enquiry, **Apply to drive** for `/apply`, and **Sign
in** for `/login` (D52, REQ-070; D228, REQ-406). The enquiry creates neither an
account nor a campaign. `/` is the only public landing route.
Accepted enquiries are saved for staff in the Inbox's Enquiries tab, and new
ones show in the staff Work queue. Staff can create an advertiser company from
one; the submission itself creates no login or membership (D93, REQ-191). For
a company staff added, the first login comes from a staff-sent invite: staff type the email
when adding the company or on its page, and the person sets their own password
through a one-time link that lasts 7 days (D130, REQ-232; D185, REQ-354).
The enquiry form is always on: there is no deployment switch, and its rate
limits still apply (REQ-208).
The enquiry keeps the notice explaining use of contact details and that no
account or campaign is created; the separate ID/bank warning is removed under
the owner's 8 October review brief (D64, REQ-122). Sign-in welcomes people with
"Welcome to Cardvert". Shared portal controls use readable sentence case and
visible selected states (REQ-120–REQ-124); the driver Home shows current work
and pay, while Profile contains personal details, documents and cars, and
Earnings holds the money totals (REQ-429).
REQ-127/D65 supersedes the earlier driver presentation: Home has one next
action, Jobs shows frozen rate/car/dates and actionable photos, Track owns
the live trip, Earnings lists days with one evidence-based payment status,
and Help alone explains daily pay. The web header keeps the bell and Help;
in the driver app the header keeps the wordmark and the bell, and Help is
the last tab (Home, Jobs, Track, Earnings, Profile, Help). Sign out stays in
Profile. Driver headings and labels use sentence case.
D66/REQ-128–132 refines the review preview: the driver opens ready and idle,
Home leads with the latest payment when today's earnings are zero, badges and
small labels use sans, and past jobs do not repeat their dated status. Demo
work days use realistic qualifying mileage and separate next-day payments.

**History:**
- **2026-12-27** — Owner (REQ-429): the advertiser screens show only what is needed. The icon tiles beside figures, approved on 20 October as "Wallet for money figures; megaphone for campaigns" (D120), are gone, the figures share one panel, the skyline band is lower, the timeline shows only from two campaigns up, and Home's four figures show once a campaign is running. The wallet beside a campaign's budget is gone too, and the Terrax van stands only in Home's hero, as D120 asks: a campaign page's hero holds the campaign's name, dates and next step. The skyline, stripes and colours stay, so don't put the icon tiles or the extra vans back.
- **2026-12-27** — Owner (REQ-429): the driver's Profile no longer counts jobs, paid trips and cars or shows a lifetime total. Before, "Your history" repeated the total that Earnings shows. Profile keeps the free car painting count, and puts the documents first while something about them needs the driver.
- **2026-12-12** — Owner (REQ-376, D197): every password field on the website and in the driver app has the same eye button: sign in, reset password, account setup, change password, and the staff pop-ups that ask for your own password. A shown password stays out of feedback screenshots. Previously only the website's sign-in page had it. Built in `a17cb59a`, `0ee1c598`.
- **2026-12-07** — Client, relayed by the owner (REQ-363): the sign-in page's password field has an eye button that shows or hides what is typed. Built in `dfc1d046`.
- **2026-12-04** — Owner, 4 Dec 2026, after testing the preview on a phone (REQ-354, D185): enquiries are read and handled in the Inbox's Enquiries tab, and an advertiser invite lasts 7 days. Previously enquiries sat under Companies and an invite lasted 24 hours. Invites already sent keep their original deadline. Built in `4ffc0114`.
- **2026-11-04** - REQ-288/289/292/293: the cross-area preview wording and short-name work is Built in `fc041a64`, `e8f22841`, `57d3f94e`, `0ee15135`, `ca5bdbac`, `61d116ce` and `e08561d1` (driver, advertiser, staff money, reviews/jobs, sign-in/application/errors, exports/mail and receipt follow-up respectively). Stored records and historical issued artifacts retain their prior content.
- **2026-10-24** — Owner, after the REQ-209 clean audit: an advertiser's first login comes from a staff-sent invite, including companies made with Add company (D130, REQ-232). Previously enquiry conversion needed an existing owner login, which an empty system did not have, and Add company set a temporary password that staff passed on. Saved enquiries now also appear in the Work queue (REQ-231).
- **2026-10-20** — Orchestrator screenshot review refines compact cards, hierarchy, hero composition, honest withholding, consistent state words, existing-geometry driver map and the admin mark (D129). Shared worker repair verified in production builds. Local taste, privacy/security and consolidated review PASS; [receipt](../issues/testing/req220-client-feedback-2026-10-20.md). Full CI/merge remain pending.
- **2026-10-20** — Client approved the background-additions mockups with the above changes (D120/D125–128); the earlier palette-only admin and separate Company/campaign-invoice surfaces are superseded within this work. Local implementation/reviews PASS on Lane B; full CI/merge remain pending.
- **2026-10-20** — Owner-approved pre-push fix (REQ-208): the website enquiry form no longer needs the `CAMPAIGN_ENQUIRY_ENABLED` switch, which a fresh deployment left off. The staff header reads Terrax Media operations instead of an empty company and currency.
- **2026-10-18** — D93 / REQ-191 replaces email-only website enquiries with saved staff New enquiries and explicit advertiser-company conversion; public submission creates no account.
- **2026-10-18** — Terrax's feedback asks for more white, brand colours, graphics and simpler advertiser/driver navigation; the owner directs implementation now without a further client approval step (REQ-181/185, D98). This supersedes D37's Ivory Ledger default and REQ-071's six switchable candidates. Phase 1 is being implemented on `design/brand-look-mockup`; rollout/merge is not yet claimed.
- **2026-10-10** — Owner review replaces D65's seeded live trip with idle Start and the zero Today headline with latest payment; requires realistic daily amounts and next-day reconciliations, sans labels and nonrepeated job status (REQ-128–132, D66). Earlier D65 demo history had small trips paid together. Built in `b807d341`, with API projections in `affa641c`; final verification in `8f64cdb8` and full branch CI passed on 2026-10-12.
- **2026-10-10** — Owner replaced the text-heavy driver screens with one job per screen (REQ-127, D65), direct safe Start, honest daily payment labels and settled demo history. D39/D40/D43 money and eligibility rules remain. Built in `b807d341`, with API projections in `affa641c`; final verification in `8f64cdb8` and full branch CI passed on 2026-10-12.
- **2026-10-08** — Owner approved one consolidated portal clarity pass (REQ-120–REQ-125), including "Request a Quote", the contact-use notice without the separate ID/bank warning, and simpler sign-in/onboarding copy (D64). Built in `b807d341`, with API projections in `affa641c`; final verification in `8f64cdb8` and full branch CI passed on 2026-10-12.
- **2026-10-06** — Reviewed client-facing report/map/copy polish is integrated (REQ-104). Built in `6eb5ab9`; full CI passed before closure.
- **2026-08-14** — Client confirmed the names (Q29, D18).
- **2026-09-24** — Client rejected seven of eleven visual directions (D37). Built in `d583829`.
- **2026-09-24** — Owner set the naming, time-label and no-hashes rules (D38a, D38c). Built in `7a9ceb0` (REQ-001).
- **2026-10-02** — Owner replaced varied campaign/driver CTA labels and “Open Cardvert” with explicit next steps, approved an on-site enquiry form and removed the obsolete `/landing` redirect (D52, REQ-070). Previously advertiser buttons opened a prepared email. Built in `c2ab2d9`; full CI passed on 2026-10-06. Live email readiness remains a separate setup obligation.
- **2026-10-02** — Owner: the four kept directions look too alike, and the menu text is too small. Added Direction 5 (Route, from the public site) and Direction 6 (Wrap, vehicle-wrap blocks) as candidates, and enlarged the menu text in every direction (REQ-071).

### Staff roles and departments

**Current rule:** There are three roles: advertiser, admin and driver
(REQ-254). Every company member has the same advertiser access; there is no
read-only viewer role. Every Terrax staff login (role admin) belongs to one or more
departments: Operations, Compliance, Finance, Customer Service or Super Admin,
and the server checks the department on every staff action (D181, REQ-346).
Super Admin sees and does everything and is the only department that manages
staff access. Staff may read across departments, but only the owning
department may act. The full NIN and identity files stay with Compliance and
full bank numbers with Finance; Compliance may see the bank number on a person
approval it is deciding. Budget restarts belong to Finance. Staff notices go to
the department that owns them (to Super Admin when that department has no
active member); budget warnings go to all staff.
A department change needs the Super Admin's password and signs the person out
everywhere. The last active Super Admin can't be removed or suspended
(D181). A staff member can't suspend, disable or change the departments
of their own login; another Super Admin must do it (D171, D181).
The Compliance and Operations demo logins hold those departments; the other
demo logins stay Super Admin until their workspaces are built (D182). The two
automatic accounts hold no department.
Each department can read a record's own activity on the driver, campaign and
company pages (who did what, and when), without staff-written text, reveals or
file reads; the full activity log stays with Super Admin. A record waits in
exactly one department's queue at each step. GPS-rate and GPS-check alerts go
to Super Admin; Operations keeps the alert for trips not reporting (D182).
One login completes every driver approval check only if it holds both Finance
(bank check) and Compliance (person and car decisions), or is Super Admin
(D29 as narrowed by D181).
Advertiser logins belong to one company (D29). For now, set up one advertiser
login per company; do not add invitations for additional company staff (D47,
REQ-060). That one login is created by a staff-sent invite, which is offered
only while the company has no login and no invite it can still use (none sent,
or the last one expired); staff never set an advertiser's password (D130,
REQ-232; D185, REQ-354).
The first staff account on a fresh deployment is created from the server shell
(`python -m app.operations.create_staff`); it is an active Super Admin with a
one-time temporary password that must be changed at first sign-in (REQ-208,
D181).
A Super Admin can set a temporary password on another active staff member's
login, confirming with their own password; the person is signed out everywhere
and must choose their own password at the next sign-in. It is not offered on
the Super Admin's own login, on a login that is not active, or on a driver or
advertiser login (D189, REQ-365).
A login's role is set when it is created and can't be changed. A person who
needs a different kind of access gets a new login, with a different email
address (owner, 13 Dec 2026; D218, REQ-392).

The Finance and Customer Service demo logins hold those departments (D183);
no demo login is Super Admin only because its workspace was not built. Every
department can read a driver's payment rows (without bank details), invoices,
payments received and the company record with its login email; only the
owning department acts (D183).

**History:**
- **2026-12-13** — Owner (answers to the pre-production audit decision list, D218 / REQ-392): a login's role can't be changed at all; the user-edit call has no role field. Previously only a company or driver login was refused (D200), so a direct API call by a Super Admin could still turn a login with neither into a staff login; no screen offered it. Built in `8ffe1436`.
- **2026-12-12** — Owner (pre-production audit, D200 / REQ-380): the server refuses turning a login with a company link or a driver record into a staff login. Previously a direct API call by a Super Admin could do it, leaving the company link or driver record on a staff login; no screen offered it. Built in `a498d5cc`.
- **2026-12-08** — Owner (REQ-365, D189): a Super Admin can set a temporary password on another active staff login. Previously a staff member who forgot their password had only the emailed reset link, which does not work while email is not connected, and nobody could reset it for them. Built in `0c8e3cb7`.
- **2026-12-04** — Owner, 4 Dec 2026, after testing the preview on a phone (REQ-354, D185): staff can no longer send an invite while the one already sent is still valid. Previously "Send invite" stayed under More while an invite waited, and sending again replaced it. Built in `4ffc0114`.
- **2026-12-03** — Client, via owner (REQ-346 round 3, D183): the Finance and Customer Service demo logins take their departments, and payment, invoice and company reads open to every department. Previously those two logins were Super Admin, and payment runs and invoices were read on Finance's own screens only. Built in `e7627c9e`.
- **2026-12-02** — Client, via owner (REQ-346 round 2, D182): record activity is readable by every department, GPS alerts move to Super Admin, and the Compliance and Operations demo logins take their departments. Previously only Super Admin could read any activity, GPS alerts sat with Operations with no list behind them, and every demo login was Super Admin. Built in `fe9fc1e3`.
- **2026-12-02** — Client, via owner (REQ-346, D181): departments become access held by each staff login, enforced on the server, with Super Admin over all. Proposal approved 30 Nov; design signed off and delivery cut to three rounds 2 Dec. Previously there was one admin role whose departments were only sections of the shared Work queue (D38e), any admin could do everything, and one admin could complete all driver approval checks (D29); the first shell-created account was a plain admin. Round 1 (the departments, their server checks, staff management) Built in `f4d63d9e`.
- **2026-11-19** — Owner approved the self-change guard after the 18 Nov preview walkthrough found staff could suspend their own login (D171, REQ-335). Previously nothing stopped it.
- **2026-11-03** — Delivery accepted on master. Built in `e9e990c7`; full CI passed on `1a6d563f`. See the [acceptance evidence](../issues/testing/req271-ci-acceptance-2026-11-03.md).
- **2026-09-02** — Owner decision on single-company advertiser logins and one admin for driver checks (D29).
- **2026-10-27–29** — Owner clarified the existing three-role model (REQ-254); the former demo `viewer@demo.mobility.local` name incorrectly suggested read-only access. It was an ordinary advertiser member. Built on integrate/req252-264 (`e9e990c7`).
- **2026-09-24** — Client named its departments; owner mapped them to work-queue sections (D38e). Built in `7a9ceb0` (REQ-001).
- **2026-09-30** — Owner: no named people per department; everyone uses the one admin role (REQ-031).
- **2026-10-01** — Owner kept one advertiser login per company for the admin redesign; the proposed additional-person invitation is omitted (D47, REQ-060). Existing membership history and access constraints remain.
- **2026-10-20** — Owner-approved pre-push fix (REQ-208): a shell command creates the first staff admin, refusing an email that already has an account. Previously a fresh deployment had no way to create its first staff login.
- **2026-10-24** — Owner (D130, REQ-232): the single advertiser login is created by a staff-sent invite. Previously staff created it with a temporary password, and D47 ruled out invitations altogether.

### Pricing and quotations

**Registering and booking follow GetSeen (client, 23 December 2026, and owner,
28 December 2026; D241, REQ-432):** GetSeen is www.trygetseen.com. A person
first chooses to advertise, drive or register a fleet. A booking says how many
cars the advertiser wants and whether to guarantee them; one press sends the
campaign and its artwork for review; approving it asks Finance for the
quotation; accepting the quotation opens the invoice to pay.

**Advertisers register themselves (client, 23 December 2026; D224, D228,
REQ-406):** A visitor gives a company name, their name, email and phone, and
chooses a password from an emailed link that lasts 7 days. Only then do the
company and its login exist, and the person is signed in (D241). Their name and
phone are also the company's billing contact, printed under "Bill to" on its
invoices, until staff change it (D243, REQ-436). No staff
approval step: staff already review every
campaign, artwork and quotation, and still write the quotations. Staff can still
add a company and send an invite. Previously only staff could create an
advertiser account.
Built in `3a9c8775`; the billing contact in `f67a84b4`.

**Guaranteed cars and days (client, 23 December 2026; D224, D238, REQ-412):** a
quotation promises no number of cars or days, and says so, unless the
advertiser chooses a guarantee. The guarantee doubles the whole price before
VAT and shows as its own line. Finance sets the cars, at least 3, and the days,
no more than the quotation's own or the days the campaign has left; if fewer are
left before the quotation is accepted, the page says so and the advertiser asks
Terrax Media for a new one. The
price of a new design covers printing and fitting only, so it carries no
guarantee and says nothing about one. The promise is a total: 10 cars for 20
days is 200 car-days, and a car counts once for each day it drove. If fewer
run, Operations gives free extra time before the campaign ends. The advertiser
sees the promise and how much has run. A day when only one or two cars drove,
or that is still being checked, is left out of their number. The page then says
that some days are hidden and count too, never that the guarantee was met or
missed; Terrax Media can confirm whether it was met, without the number. A
shortfall left when the campaign has ended is settled by hand; the page asks the
advertiser to contact Terrax Media.

**Agreed, not built yet (client, 23 December 2026; D224):** booking without a
staff quotation waits for the client's price list ([REQ-416](requests.md)).

**Current rule:** Every campaign gets its own quotation; there is no fixed
package catalogue. Quote lines, terms and revisions are data, and each accepted
campaign keeps an unchangeable copy of its quotation (Q1, D18). Prices such as
the service fee, printing, installation, permits and design are entered per
campaign by Terrax. Approving a campaign asks for its quotation (D241). The
request shows in the staff Work queue and links to the campaign's money
section, which shows the cars and guarantee the advertiser asked for (Owner, 18
Nov 2026; D167 / REQ-331). Staff can also record an agreement made outside
Cardvert. A quotation is recorded and accepted only once
Terrax has approved the campaign, and only while it is approved, running or
paused and has not finished; the staff queue of quotations to send follows the
same rule. Invoices and payments come only from an accepted quotation, so they
too follow approval (Owner, 13 Dec 2026; D220 / REQ-394).

**History:**
- **2026-12-28** — Client and owner (D241 / REQ-432): approving a campaign asks for its quotation, and choosing a password signs the person in. Previously the advertiser pressed "Request a quotation" after approval, ticked the guarantee there and could add a note, found the invoice in Billing after accepting, and signed in after registering. Built in `c48cb59d`.
- **2026-12-25** — Client (D238 / REQ-412): a quotation promises cars and days only when the advertiser buys the guarantee, at double price. Previously a quotation named a number of cars without saying whether it was a promise. Built in `25658610`.
- **2026-12-13** — Owner (D220 / REQ-394): quotations follow staff approval of the campaign. Previously an advertiser could request, accept and pay a quotation while the campaign was a draft or awaiting review, and a waiting quotation could still be accepted on a cancelled or finished campaign. Built in `307b7d07`.
- **2026-11-18** — Owner (D167 / REQ-331): open quote requests appear in the staff Work queue. Previously they showed only on the admin billing page, and the advertiser's note was not displayed there.
- **2026-08-14** — Client confirmed custom quotations (Q1, D18).
- **2026-09-24** — Client supplied sample figures (10 % service charge, printing and installation ₦100,000, AMAC permit ₦100,000, optional APCON ₦50,000, optional ads ₦300,000/month, optional design ₦70,000, professional services ₦700,000; sample total ₦1,000,000). Treated as Terrax's own quotation inputs, not a price list (client answers item 2).

### Advertiser payments

**Current rule (client, 23 December 2026, and owner, 26 December 2026; D239,
REQ-422):** Every advertiser pays the full price before anything starts. There is
no credit, no due date and no exception for any company. Funding approval,
printing, a car's start and trips all wait until confirmed payments cover the
invoice after its credit and debit notes. A transfer that arrives short is still
recorded and starts nothing; Finance sees what is still owed. If a payment is
reversed or a debit note is added, new work stops until the price is paid in full
again. After a reversed payment, Finance must also approve the funding again,
however small that payment was. An invoice credited to zero counts as unpaid and
starts nothing. Drivers are always paid for work they have done.
While money is owed on a running campaign, the advertiser's page says how much and
that cars can't start new trips until it is paid; staff see the reason, and before
the start date what holds its jobs up; the driver reads only that new trips are
paused for now, and Operations isn't asked to follow up a car that can't drive.
Finance is told when accepted jobs need a higher driver pay limit. The advertiser is told in the app and by email of a payment
received, a charge added or reduced and a payment that never arrived, each with
what is still to pay, and of the money that will be, and was, returned after a
cancellation. An early production start can be agreed only from the full payment
until printing can start by itself, and never on a cancelled campaign.
Advertisers can pay by bank transfer reconciled by an admin or through an
online gateway, in one payment history (Q3). The gateway is **Paystack** in
Terrax Media's name (card and bank transfer), settling to Terrax's Moniepoint
account 8246017023, Terrax Media Company Ltd (D165, REQ-327); refunds are made
by the Finance officer (client answers item 7). The Paystack adapters and local
Test Mode checkout are built and verified; production use stays off until the
public webhook, transfer and production-provider gates pass (REQ-035).
Public payment callbacks are bounded to 1 MiB at the edge and during app
streaming before authentication; original signed bytes remain unchanged (D84,
REQ-171). Payment confirmation still requires canonical verified evidence.
An interrupted online checkout is reconciled using its saved reference under
serialized audited recovery; one ambiguous not-found reply never permits a new
reference (D85, REQ-173).
Permanent payment terms or checkout-binding mismatches stop automatic retries
and remain visible to operators; temporary failures still recover. This changes
no payment amount or allocation authority (D133, REQ-241).
An advertiser who leaves an online payment unfinished can press Pay again:
Cardvert asks Paystack about the earlier attempt and, if it was abandoned or
failed, closes it and opens a new one for the amount owing now. If the earlier
attempt was in fact paid, that payment is applied instead; while a payment is
still in progress, or Paystack cannot answer, no new one is opened. A checkout
that never reached Paystack is replaced when the amount owing has changed. A
confirmed payment is never turned back into a failed one. If both an old and a
new attempt are paid, both payments are recorded and the invoice is credited
only up to what it owes (owner, 13 Dec 2026; D208 / REQ-389).
A payment update that still fails after 20 tries stops being retried, and
Finance sees the alert "An online payment could not be applied. The money has
arrived but is not on the invoice yet. Tell the developer. Do not ask the
company to pay again." A developer fixes the cause and runs it again with a
server command (owner, 13 Dec 2026; D209 / REQ-389).

Money can be recorded only against an issued invoice (owner, 27–29 October
2026, D139 / REQ-255). Draft invoices reject allocation with
`409 INVOICE_NOT_ISSUED`. Built in `6d4d6a95` on master.

The owner reports the Paystack account is approved (15 Nov 2026, REQ-324).
Test Mode was proven through a temporary public link on 16 Nov 2026:
checkout, webhook delivery and replay work. The test payout couldn't run on
the placeholder bank details, so it waits for a real account. Live use still
needs a hosted production domain, the live key and production approval.

Dashboard check, 17 Nov 2026: Paystack already pays out to the Moniepoint
account (next-day settlement), Transfers are available in Live mode, and the
transfer balance is topped up manually. The test webhook URL is cleared.

**Recording and funding (client, via owner, 3 December 2026; D183,
REQ-346 round 3):** Finance records a bank transfer with one amount: the
amount owing, or a smaller amount only when Finance marks it a part payment.
More than is owing is refused on the screen; giving back an overpayment is
open (owner-todos C1). Recording funding applies the campaign's changes that
were waiting for it, oldest first, after checking each again; a change that
no longer fits the campaign is rejected with a fixed reason and the funding
is still saved. A funding approval ends when one of the payments behind it is
reversed, and Finance then approves again, if need be with a lower driver pay
limit that still covers what the campaign's jobs hold (D239). Campaigns with
their full price paid and not yet covered by funding wait in Finance's "Funding
to approve" list (D239).

**Still open:** [REQ-051](requests.md) developer admin access (activation now
reported approved), [REQ-025](requests.md) password, two-step verification,
turning off the per-transfer OTP, who tops up the transfer balance, and the
support/dispute email, [REQ-027](requests.md), [REQ-035](requests.md).

**History:**
- **2026-12-26** — Client and owner (D239 / REQ-422): every campaign is paid in full before anything starts, and company credit is removed. The owner: "If the client said everyone should pay first then it should be that". Previously an admin could approve credit for a trusted company, with an amount and a due date, and its campaign ran before it paid (D166, D198, D207); and Finance could approve funding on a part payment. Built in `46b0176b` and `39d07010`.
- **2026-12-13** — Owner (D209 / REQ-389): a payment update that keeps failing stops after 20 tries, raises a Finance alert and is resumed by a server command. Previously it was retried every five minutes without limit, and 100 such updates would have stopped newer ones from being reached. Built in `512517ed`.
- **2026-12-13** — Owner (D208 / REQ-389): an abandoned online checkout is replaced by a new one after Paystack is asked about it. Previously a checkout left unfinished stayed open for ever: Pay returned the old link at the same amount and refused with "already active" once the amount owing changed, so only bank transfer still worked. A failed answer could also overwrite a payment already confirmed. Built in `512517ed`.
- **2026-12-13** — Owner (D207 / REQ-389): a credit campaign whose invoice is paid in full keeps running past its credit due date. Previously every trip, job and production start was refused from the due date, even when the company had paid, until Finance approved credit again with a later date. Built in `512517ed`.
- **2026-12-12** — Owner (pre-production audit, D198 / REQ-380): the approver of company credit is always the signed-in admin who records it. Previously a direct API call could name any other admin with the right to approve funding as the approver; the website always sent the signed-in person. Built in `b9776d1e`.
- **2026-12-03** — Client, via owner (REQ-346 round 3, D183): recording a transfer takes one amount with a part-payment mark, and recording funding applies the waiting changes. Previously Finance typed the amount received and the expected amount separately, and after funding someone in Operations had to apply each waiting change by hand. Built in `e7627c9e`.
- **2026-11-17** — Owner kept corporate credit and answered the parked COM-008 questions, confirming the built behaviour (D166 / REQ-328). Previously the credit limit, driver liability and approver separation were open.
- **2026-11-17** — Client, relayed by the owner (D165 / REQ-327): Terrax's account is Moniepoint 8246017023, Terrax Media Company Ltd. Previously Paystack was to settle to OPay (client answers item 7). Built in `5798e79b`.
- **2026-11-16** — Test Mode run (REQ-324). Checkout, public webhook delivery and replay passed. The one test transfer was refused because Paystack couldn't verify the placeholder bank account, and Cardvert stopped it safely. The owner chose to prove payouts later. See the [run evidence](../issues/testing/req324-paystack-test-mode-2026-11-16.md).
- **2026-11-15** — Owner: "paystack has been approved now" (REQ-324). Previously the account was still awaiting activation and only test payments were possible.
- **2026-11-04** - REQ-272: online payment availability is computed from the configured gateway and valid return URL before offering checkout. Built in `65a856e8`.
- **2026-11-03** — Delivery accepted on master. Built in `6d4d6a95`; full CI passed on `1a6d563f`. See the [acceptance evidence](../issues/testing/req271-ci-acceptance-2026-11-03.md).
- **2026-08-14** — Client confirmed payment timing and methods (Q2, Q3, D18).
- **2026-10-27–29** — Owner requires an issued invoice before recording money (D139 / REQ-255). Previously allocation could mark a draft invoice Paid. Built on integrate/req252-264 (`6d4d6a95`).
- **2026-10-25** — D133/REQ-241 stops repeated automatic attempts for proven permanent payment-binding failures, retaining operator evidence and transient recovery. Earlier sweeps repeatedly selected those failures. Verification and integration remain pending.
- **2026-10-14** — Owner approved bounded public callback buffering (D84/REQ-171); earlier callbacks authenticated only after an unbounded body read. Local declared/chunked/exact-byte regressions pass; security review and full batch CI passed. Built in `2428011f`.
- **2026-10-14** — D85/REQ-173 recovers saved uncertain checkouts; the earlier implementation refused all initialization retries even after a pre-dispatch interruption. Recovery reuses the exact reference and canonical verification, retaining uncertainty after ambiguous/duplicate responses. Fake-I/O and separate-session checks pass; money review and full batch CI passed. Built in `faa4bb19`.
- **2026-09-24** — Client chose Paystack with OPay settlement (client answers item 7).
- **2026-09-28** — Paystack adapters built from the public docs, disabled without keys. Built in `dbd41e1` (REQ-004).
- **2026-09-29** — Existing test-key access was established and one real ₦101 Test Mode checkout completed, verified and applied once by Cardvert; public webhook, transfer and production approval gates remain open (REQ-027, REQ-035).

### Invoices and VAT

**Current rule:** Cardvert issues numbered invoices; quotations may be made
outside it and recorded (Q14). Customer-facing prices are **VAT-inclusive
(7.5 %)**, while the invoice still shows net, VAT and gross (Q28). Invoice
details: Terrax Media Company Ltd, 73 Lome Crescent, Wuse Zone 7, FCT Abuja,
07074200080, terraxmediacompany@gmail.com, **TIN 2521515778093, RC 8688553**
(D43g); fields include serial number, RC number, client and CEO signature
lines, campaign duration, quantity (the number of advert campaigns) and bank
details (client answers item 6). Advertiser and driver amounts use grouping and two decimal places; VAT shows
its percentage and amount (D71, REQ-142). The invoice leads with the VAT-inclusive
total; staff still enter prices before VAT. On VAT-entry screens, staff enter 0–100% with up to four decimal places. Conversion and saved percentage display use exact decimal strings; storage and calculation remain a rate from 0 to 1 with six places. Each save of a positive percentage below 1% requires one explicit confirmation showing the value, without a minimum tax rate (controller judgement under the owner's 3 Nov 2026 mandate, reported to the owner, REQ-279). Real invoices carry Terrax's bank
details: **Moniepoint, account 8246017023, Terrax Media Company Ltd** (D165,
REQ-327). They go into the production issuer profile at deployment, and a real
invoice still cannot be issued without the accountant's sign-off (D42). Owner, 27–29 October 2026
(D141 / REQ-263), permits local, test and staging issuance from realistic
synthetic issuer facts: Terrax Media Company Ltd and Moniepoint account
`0000000000` (the bank name follows D165; the number stays synthetic).
There is no `TEST-` prefix or "Test invoice" label. Synthetic and verified
profiles share one number series per prefix. Production and rehearsal remain
fail-closed until the D42/Q28 facts exist; synthetic facts never become verified
facts or real payment instructions. Built in `3abcc85b` on master.
**Corrections (Owner, 13 Nov 2026; D161 / REQ-314):**
- Staff enter only the net change for a credit or debit note. Cardvert works out its VAT at the invoice's own rate, rounded half-up, so the corrected invoice's VAT line always equals that rate of its net.
- A credit note that would take the invoice below the cash already confirmed is refused.
- A cancellation never treats a payment reversed before the cancellation as cash to refund.

A payment that bounces *after* a cancellation is handled under [Cancellation and refunds](#cancellation-and-refunds) (D164 / REQ-325).

**Issuing (client, via owner, 3 December 2026; D183, REQ-346 round 3):**
the invoice is issued automatically when the advertiser accepts the terms
(owner, 3 December 2026); staff never see a draft. Acceptance never fails
because of the invoice: a campaign whose invoice could not be issued at that
moment (Terrax's invoice details missing) waits in Finance's "To issue" list
with one line saying so, and Finance issues it in one step once the details
exist.

**Still open:** [REQ-042](requests.md) accountant's confirmation and [REQ-052](requests.md) someone to check the sample invoice.

**History:**
- **2026-12-13** — Owner (D220 / REQ-394): review and approval come before the quotation. Previously the advertiser page led a draft through the quotation and payment before "Review and submit". Built in `307b7d07`.
- **2026-12-03** — Client, via owner (REQ-346 round 3, D183): the invoice is issued automatically on acceptance (owner's answer of 3 Dec). Previously staff created a draft and then issued it as a second action, and nothing listed the campaigns still waiting for an invoice. Built in `e7627c9e`.
- **2026-11-17** — Client, relayed by the owner (D165 / REQ-327, answering REQ-041): invoice bank details are Moniepoint 8246017023, Terrax Media Company Ltd. Previously the bank slots stayed blank awaiting OPay details, and the synthetic demo issuer was named OPay.
- **2026-11-13** — Owner, 13 Nov 2026 (D161 / REQ-314): correction VAT is derived at the invoice rate, and credit notes can't go below confirmed cash. Previously staff typed correction VAT freely; the system checked only that gross = net + VAT. A credit note was capped only at the invoice gross plus debits, so an overpayment could be hidden. Cancellation refundable cash also counted reversed receipts (a defect against RM13). Built in `a16ec79a`.
- **2026-11-04** - REQ-276/281: exact invoice total/balance wording and duplicate-reference conflict handling with retained input are Built in `d98e72b9`. REQ-279: exact VAT percentage entry/confirmation is Built in `ca386df4`; REQ-294 attribution correction is Built in `68cdacfc`.
- **2026-11-03** — Controller judgement under the owner's 3 Nov 2026 mandate, reported to the owner, replaces decimal-rate VAT entry (for example 0.075) with percentage entry (7.5), retaining the existing stored rate and server validation. Accept 0–100% to four decimal places using exact string arithmetic; confirm positive values below 1% once before each save. No minimum rate is introduced (REQ-279).
- **2026-11-03** — Delivery accepted on master. Built in `3abcc85b`; full CI passed on `1a6d563f`. See the [acceptance evidence](../issues/testing/req271-ci-acceptance-2026-11-03.md).
- **2026-10-07** — Owner W2-D brief requires advertiser/driver money grouped with two decimal places and VAT shown as "VAT 7.5% · ₦…"; stored values and issued invoices remain unchanged (D71, REQ-142). Earlier display precision varied by amount. Built in `78ad5580` and real integration `21239a6d`.
- **2026-10-27–29** — Owner extends D42/D46 to actual synthetic invoice issuance in local, test and staging (D141 / REQ-263). Previously synthetic issuance was test-only and synthetic invoices used a `TEST-` prefix and label; demo/staging placeholders alone did not enable staging issuance. Rehearsal/production still require verified facts. Built on integrate/req252-264 (`3abcc85b`).
- **2026-08-14** — Client confirmed in-platform invoices and VAT-inclusive display (Q14, Q28, D18).
- **2026-09-24** — Client supplied company details and invoice fields (client answers item 6).
- **2026-09-29** — Owner approved the invoice layout: bank slots left blank until the real OPay details arrive, prices still entered before VAT (D42, REQ-009). Built in `0b53eab`.
- **2026-10-01** — Client confirmed 2521515778093 is the TIN and gave the RC number 8688553 (D43g, REQ-019).
- **2026-10-01** — Owner's authoritative admin design allows registered bank placeholders only on demo/staging sample invoices (D46, REQ-059); real issuance remains fail closed.

### Budgets and alerts

**Current rule:** A **warning at 80 %** of the campaign budget, an **urgent
alert at 95 %**, and the campaign **pauses at 100 %**. Alerts go to every
member of the advertiser company and to Terrax admins. Only a Terrax admin
raises a budget or restarts a paused campaign, after the increase or payment is
confirmed (client answers item 3). D92 / REQ-190 makes these fixed defaults,
removing deployment ratios, the staff policy panel and external policy approval.
Campaigns are fixed price: accepting the quote raises the budget to the agreed
price when it is lower (a higher budget is kept), and the warnings and pause
only cover charges beyond the agreed price. The pause fires above 100 %, not at
it, and a daily budget is stored but does not pause a campaign (D104, REQ-193).
Warnings and the pause apply only while a campaign can run (approved, active
or paused, and not past its end); drafts, campaigns awaiting review, and
rejected, cancelled or finished campaigns send none (owner, 13 Dec 2026;
D210 / REQ-389).
Resume requires fresh confirmed funding/budget changes and spend at or below
every applicable 100% limit; it is never automatic. The client
also wants fixed costs (printing, installation, permits, design and any other
quoted fixed line) to count towards the budget together with media, for the
80 %, 95 % and 100 % levels (REQ-037). This already worked; W1-B added tests
that prove it. Accepted prices never change. **Current display rule (Owner, 9 Nov 2026; D159 / REQ-310):** Budget remaining counts down evenly by inclusive Nigeria campaign days, in integer minor units, floored to whole currency units on screen. Draft/review/approved/rejected and future or undated campaigns keep the full positive total; active and paused campaigns follow dates; the last day and finished campaigns show zero. Cancelled and budget-paused campaigns show a dash with the budget beneath. Invalid or absent totals show a dash. This is display only: billing and alerts, and REQ-196's open warning rule, do not change. Home sums running campaigns separately per currency and shows remaining / total; malformed or budget-paused included campaigns make that currency unavailable. No total is excluded.

**History:**
- **2026-12-13** — Owner (D220 / REQ-394): the draft budget floor (D161) is removed. A draft can no longer hold an accepted quotation, so the check could never apply. Built in `307b7d07`.
- **2026-12-13** — Owner (D210 / REQ-389): budget warnings and the pause apply only to a campaign that can run. Previously the five-minute check warned every company member and all staff for any budgeted campaign whose charges passed the agreed price, including cancelled, rejected and finished ones (after a late debit note), and paused a finished campaign still stored as active. Built in `512517ed`.
- **2026-11-13** — Owner, 13 Nov 2026 (D161 / REQ-314): budget edits below the accepted quote are refused. Previously a draft campaign's budget could be lowered below the agreed price after acceptance. Built in `a16ec79a`.
- **2026-11-10** - REQ-310 budget display is Built in `0fe8cf9d`. Owner chose a local commit with no push; full CI has not run (owner-directed D41 departure).
- **2026-11-09 — Owner, 9 Nov 2026:** D159 replaces the prior display rule: Advertisers see the booked amount against their budget, for example "₦1,128,750 of your ₦1,128,750 budget" (D103). A warning that follows campaign progress needs the client's rule for how spend builds up (REQ-196). Accepted prices never change. Each advertiser campaign shows **Booked** against its budget rather than driver pay (D103/REQ-193; screen wording D100/REQ-182): "Booked: ₦X of your ₦Y budget" on the campaign page and "₦X of ₦Y" in its row on the campaigns list. Booked is the figure the total-budget alerts use — confirmed funding before production, the invoice with corrections from production onwards — not a spent-so-far meter. It is never added up across campaigns or currencies, so Home shows only running campaigns and cars on the road. A campaign with only a daily budget shows just "Booked: ₦X". No funding or terms shows ₦0 of ₦Y; missing or failed data shows a quiet dash. Accepting a quotation raises the budget to at least the agreed price; budget emails come only when extra charges go past the agreed price (D104). Booked shows amounts only: no bar, percentage or colour. Owner, 27–29 October 2026 (REQ-253): "keep the amounts and drop the bar and percent". Built in `e9e990c7` on master.

- **2026-11-03** — Delivery accepted on master. Built in `e9e990c7`; full CI passed on `1a6d563f`. See the [acceptance evidence](../issues/testing/req271-ci-acceptance-2026-11-03.md).
- **Before 2026-09-24** — One alert level (`budget_alert_ratio`) before the pause.
- **2026-10-27–29** — Owner removes the Booked bar, percent and colour (REQ-253), superseding the presentation retained by D125/D129; previously a normal campaign showed at most 100% with a full green bar. Amounts and D103/D104 budget authority stay. Built on integrate/req252-264 (`e9e990c7`).
- **2026-10-19** — Owner asked for the figure to use a consumed-spend measure shared with the alerts, true ₦0 for no spend, a quiet dash only when missing, and one running total per currency (D100/REQ-182). Worker A then found no consumed-spend measure exists: the alerts use the billing commitment (confirmed funding before production, the full invoice obligation after). The owner then chose option A the same day: show that commitment as "Booked" (D100). Later that day the orchestrator simplified it: no daily figure on screen; a daily-only campaign shows just "Booked: ₦X", and Home shows a budget only when every campaign in that currency has one. Worker A then recorded the backend figure as D103/REQ-193 (never summed across campaigns or currencies) and the alert fix as D104, and on 20 October the owner confirmed Home drops its Booked tile and sum; Booked stays on each campaign's list row and page. Previously (D95) screens said "Spent so far" from recorded total-basis evaluations and showed a sentence when unavailable.
- **2026-10-19** — Campaigns are fixed price, so warnings only cover charges beyond the agreed price. Owner's choice (D104, REQ-193). Previously a fully paid normal campaign reached 100 % of its budget and paused, and a daily budget paused a prepaid campaign. Advertisers now also see the booked amount against their budget (D103). The 80 %/95 % warnings cannot follow campaign progress until the client gives a rule for how spend builds up (REQ-196).
- **2026-10-18** — D92 replaces deployment-configured blank ratios and external policy approval with default 80/95/100 enforcement. Controller delegates removal of that obsolete prerequisite (REQ-190); other gates and programme states remain unchanged.
- **2026-10-18** — Owner accepts audit D5: replace advertiser driver-pay figures with spent so far of the budget (D95/REQ-182). Previous overview/detail screens led with calculated driver payouts. This changes presentation, not prices, financial authority or payout calculation; Phase 2 can add the live spend projection.
- **2026-10-05** — W1-B added tests proving that printing, installation, permits, design and any other quoted fixed line already count towards the budget together with media, for the 80 %, 95 % and 100 % levels. Accepted prices never change (REQ-037). Owner review requested this plain wording (REQ-116 (renumbered at merge from wording REQ-112)). Built in `308f04a8`, with wording in `81de2f54`.
- **2026-09-24** — Client asked for 80 % and 95 % warnings and a pause at 100 %; recipients "everybody" (read as all company members plus Terrax admins); fixed costs to count. The three levels and admin recipients were built in `7a9ceb0` (REQ-001); fixed costs were deferred to a money batch.

### Campaign lifecycle and changes

**A new design on a running campaign (client, 23 December 2026; D224, D236,
REQ-411):** Once production has started, an advertiser can ask to replace one
of the campaign's designs. Compliance reviews the new one, Finance prices its
printing and fitting plus VAT, and the advertiser accepts and pays that invoice
in full. Operations then starts printing. Each car
changes alone and keeps earning on its old design until photos of the new one
are approved. Operations finishes the change when no offer or job is left on
the old design, and only then can the advertiser ask again. Until the price is
accepted, the advertiser can withdraw and Operations can close the request;
afterwards only Operations can, before printing, with no money held and nothing
owed. A design that an ended campaign won't print can't be paid for online.
The charge never touches the campaign's own funding, budget, driver pay
or trips. The advertiser gets a notice when the price is ready, when printing
starts and when Operations closes the request, but is never told which or how
many cars have changed. A car without a wrap yet goes straight to the new
design.
Previously a running campaign's design could change only by asking Terrax.
Built in `99c94ebd`.

**Jobs on an extended campaign (owner, 24 December 2026; D237, REQ-397):**
When a campaign is extended, its accepted and running jobs carry on to the new
end at the same weekly pay. The driver is told the new date and can choose to
stop on the earlier one instead, until that date or for 48 hours after the
message if that is later. They earn nothing from the job after that. The driver
can't undo this; if they change their mind, Operations can only remove the job and
send a new offer, before the job ends. A job stays on its own dates when its
driver stopped it, or its driver or car has another job in the added time. If
approved driver pay can't cover every job, the whole extension waits for
funding, which must come before the campaign ends; after that the change is shown
as not applied. When a campaign is cancelled, each driver with an accepted or
running job is told it has ended and that trips driven before are still paid
(Q24). Operations sees which jobs end early and why; the advertiser is not
told. Previously a job kept its first end date when its campaign was extended,
and its car had to be offered a new job. Built in `3455e3ba`.

**Free extra time and shorter campaigns under a guarantee (client, 23 December
2026; D238, REQ-412):** while a guaranteed campaign is short of its car-days,
Operations can give it a later last day, with a reason. Nothing is charged and
its jobs carry on as in any extension. If approved driver pay can't cover them,
it waits for Finance to raise the limit and then applies by itself. Time given
stands even if the shortfall closes meanwhile; Operations can reject it until
it applies, and can't give more while it waits. A new budget doesn't affect it.
If the campaign's dates change first, it can't be applied and Operations can
give it again. The advertiser's own changes go first: no free time is given or
applied while their change of dates is open. The advertiser sees "Extra time,
free" with the new last day once it is applied, dated that day, never the reason, that it waited or that it was never applied.
An advertiser who shortens the campaign after accepting the quotation is
guaranteed only the days of the shortest period they asked for, at the same
price; making it longer again doesn't raise that. The change form says so, and
its preview and Operations' approval name the new promise.

**Implementation checkpoint (REQ-215):** photo approval runs the full funded
activation check automatically. Staff see a missing prerequisite and may retry
starting the approved job after fixing it; no Accepted jobs queue. The campaign
production-start record locks advertiser artwork changes, except a new design
request (D236). Current artwork is image/PDF, current vehicles are cars,
and the company login has one advertiser role. Issued report files and money
history are unchanged. B4 money and security checkpoints PASS (GPT-6.1-Sol,
high); focused activation, production-race, PDF, tenant, migration, exact-pay
and frontend checks pass. Final integrated reviews remain pending.

**Current rule:** D116 merges Scheduled into Approved, removes bonus zones/unreachable enums and advertiser company roles. Artwork retains PNG/JPEG/WebP images and PDF using explicit image/pdf types; remove video/html/text/other. After production starts, artwork is added or swapped only through a new design request (D236), enforced by a shared production-lock guard. Photo approval activates only after all existing checks. D118 derives Finished from end date. Campaign daily metrics use Nigeria calendar days. D160 / REQ-311 supersedes partial-today figures: today and later are not_ready; only closed days release, with empty closed days zero. Funding, cancellations, D104 budget rules and change approvals remain. Owner-approved 20 October 2026, REQ-210–218; implemented locally. See the REQ-210 verification receipt; full CI and merge remain pending.

**Changes waiting for funding (client, via owner, 3 December 2026; D183,
REQ-346 round 3):** a change waiting for funding is applied when Finance
records the funding, oldest first, if the campaign is still running, has not
changed since the request and the cost worked out from its jobs as they are
now is covered. One that no longer fits a running campaign is rejected with
"The campaign changed after this request. Please send a new request."; one the
campaign's end left waiting stays as not applied. Operations
can reject a change that is waiting for funding. A cancelled job keeps its full reserved amount until each of its trips has its pay posted or a final outcome of no pay, then only what they earned;
the rest is free for other work on the campaign.

**Order of a campaign (Owner, 13 and 28 Dec 2026; D220 / REQ-394, D241 /
REQ-432):** the advertiser sends the campaign and its draft artwork for review
in one press, Terrax approves the campaign, that asks Finance for the
quotation, and only then is it accepted and paid. Review needs start and end
dates, a total budget, the number of cars and at least one main area; artwork
can follow.

**Previous rule (ended 20 October 2026; retained history):** Advertisers create a draft and submit it for admin approval
(Q6). A campaign can be submitted only with start and end dates, a total budget
and at least one target area (D38d). Launch needs funding authority, approved
artwork, assigned eligible vehicles and approved installation photos; an admin
activates it (Q15). Changes that expand a campaign apply at once within funded
headroom; reductions, removals and date changes need admin approval and a
reason (Q9). Campaign changes waiting for approval show "Needs staff review";
changes waiting for funding show "Waiting for funding", reusing the existing
staff status labels without changing their authority (D63, REQ-113).
Editing any change-form field clears its preview; confirmation requires a fresh
preview of those inputs (D71, REQ-140). Completed and cancelled campaigns no
longer offer a new custom-quotation request (D71, REQ-142).

**History:**
- **2026-12-28** — Client and owner (D241 / REQ-432): one press sends the campaign with its draft artwork, and review needs the number of cars. Previously each artwork was sent on its own and a campaign did not say how many cars it wanted. Built in `c48cb59d`.
- **2026-12-03** — Client, via owner (REQ-346 round 3, D183): funding applies waiting changes, Operations can reject one, and a cancelled job frees what it did not earn. Previously a funded change waited for an Operations reviewer to apply it, a change waiting for funding could not be rejected, and a cancelled job kept its whole reservation for the life of the campaign. Built in `e7627c9e`.
- **2026-12-02** — Client, via owner (REQ-346 round 2, D182): a campaign change waiting for funding is counted for Finance and can be applied, once funded, by any Operations reviewer; a change on a cancelled campaign is refused; artwork and changes on cancelled or ended campaigns leave the queues. Previously only the original reviewer could apply a funded change and those items stayed queued. Built in `fe9fc1e3`.
- **2026-11-04** - REQ-278 readable proposal dates/new-draft review and REQ-282 configured area-map styles with a usable schematic fallback are Built in `d98e72b9`.
- **2026-10-07** — Owner W2-D brief replaces retained previews after edits with fresh-preview confirmation, and removes terminal-campaign quotation requests (D71, REQ-140, REQ-142); existing funding and approval rules remain. Built in `78ad5580` and real integration `21239a6d`.
- **2026-08-14** — Client confirmed the lifecycle (Q6, Q9, Q15, D18).
- **2026-09-24** — Owner added the submission requirements (D38d). Built in `7a9ceb0` (REQ-001).
- **2026-10-06** — Owner approved the existing staff labels for advertiser campaign-change states that previously showed "Status unavailable". Reuse the shared labels; funding and reasoned independent staff approval remain unchanged (D63, REQ-113). Built in `1f91b8a`; browser typing alignment in `097382c`.

### Cancellation and refunds

**Waiting for the client (23 December 2026; D224):** he asked for
no cancellation and no refund once a campaign is approved and paid, even when
Cardvert cancels. The rules below stay until he answers ([REQ-421](requests.md)).

**Current rule:** A 24-hour refund window starts when the whole price is paid, by a
payment or by the credit note that completes it. A later debit note starts it again
when it is paid, not when a credit note takes it back. Standard production waits
until it closes. An advertiser may ask for earlier production through a recorded
waiver, which ends refund eligibility once production starts. Cancelling stops
new work at a fixed cutoff, and drivers are paid their verified earnings up to
that moment (Q24, D20b, D153). Earlier-start consent uses version `advertiser-expedited-v2`: "I want production to start early. I understand I can't get a refund once it starts." Advertisers ask Terrax Media to cancel instead of
performing permanent self-service cancellation (D97/REQ-184). A cancellation
request requires their own campaign and a reason; sending or resolving it does
not itself cancel the campaign. Phase 1 removes the old screen control and
prepares the request form; Phase 2 connects the `campaign_cancellation` support
category and removes the old endpoint through Worker A. D7 is not complete yet.
Staff cancel a whole campaign from its page or cancellation-request thread,
with a required reason and confirmation. The same financial cutoff rules apply;
a linked request receives a fixed reply atomically and is not auto-resolved.

**Payments that never arrived (Owner, 15 Nov 2026; D164 / REQ-325):**
- When staff reverse a payment, they say why. "Returning it to the advertiser"
  leads to the normal refund. "Money never arrived or was taken back" covers a
  bounce, a mistaken record or a chargeback.
- If a payment that counted towards a cancellation's refund never arrived, the
  refund still due drops by that payment's share. Other payments can still be
  refunded in full.
- If a refund was already sent from a payment that is later found not to have
  arrived, the advertiser is shown as owing that refund back. Staff recover it
  outside Cardvert.
- After a cancellation where the advertiser is owed a refund, or where
  nothing is held and production never started, the invoice closes with
  nothing owed and Cardvert refuses further payments on that campaign
  (owner, 13 Dec 2026; D206 / REQ-389). A late online payment
  is kept unassigned and shown to staff, who return it outside Cardvert and then
  mark it returned. After a cancellation once work had
  started, the advertiser can still see and pay any remaining balance.

**Who decides a request (client, via owner, 3 December 2026; D183, REQ-346
round 3):** an advertiser's cancellation request belongs to Operations while
the campaign can still be cancelled. Operations cancels the campaign, which
answers and closes every open request for it, or chooses Keep running, which
closes the request with "Your campaign is still running. Reply here if you
still want to cancel it." Customer Service can reply but cannot close it.
Once the campaign is cancelled or finished, an unanswered request is Customer
Service's. Refunds still due on cancelled campaigns are listed for Finance; overpayments are not (owner-todos
C1). Money an advertiser paid on a campaign that is cancelled before it was ever paid in full is refundable in full: the 24-hour window starts at the payment that authorises production, so it had not started. Finance
records a refund from the campaign's Money tab in one step.

**History:**
- **2026-12-26** — Owner (D239 / REQ-422): cancelling follows one set of rules for every campaign. Previously a cancelled campaign on company credit waited for a credit settlement that Finance recorded. Built in `46b0176b` and `39d07010`.
- **2026-12-13** — Owner (D206 / REQ-389): the invoice of a prepaid campaign cancelled with nothing held and production never started closes with nothing owed, including when every payment was reversed first. Previously it stayed owing and payable whenever a quotation had been accepted. Built in `512517ed`.
- **2026-12-03** — Client, via owner (REQ-346 round 3, D183): Operations decides a cancellation request, with Keep running as the second answer, and cancelling answers every open request. Previously the request sat in Customer Service's inbox, staff cancelled from the request thread with one linked request that was not closed, refunds still due appeared in no list, and a part payment on a campaign never paid in full was recorded as not refundable on cancellation, which left it in no list. Built in `e7627c9e`.
- **2026-11-15** — Owner, 15 Nov 2026 (D164 / REQ-325): reversals now record whether the money is being returned or never arrived. Previously every reversal looked the same, so a bounce after a cancellation still left the frozen refund due and staff could record a refund of money never received. Cancelled campaigns could also take new payments. Built in `6299ef5f`, with review fixes in `ab68f4a0`, `c2b3693a` and `ed719ef3`.
- **2026-11-03** — Plain-language preview instruction replaces the version-1 earlier-start consent with `advertiser-expedited-v2` and a new exact-wording hash (D153, REQ-288). The previous wording requested expedited production and described refund eligibility ending when it actually starts. The trigger remains actual production start; no migration or existing receipt rewrite.
- **2026-08-14** — Client confirmed the window and waiver (Q24, D18, D20).
- **2026-10-19** — Owner specifies D97's staff integration: reason1–1000, explicit effect confirmation, same request identity on retry and optional same-campaign cancellation thread; the backend performs the existing cutoff and atomic reply. The request itself and support resolution remain separate from cancellation. Phase 2 source/integration is in progress; no completion or deployment claim.
- **2026-10-18** — Owner accepts audit D7: Ask Terrax to cancel, with recognisable cancellation-request labels and confirmation that the campaign continues until Terrax confirms (D97/REQ-184). Earlier advertiser UI directly executed permanent cancellation. Cutoff, earnings and refund authority remain unchanged; backend/category integration is Phase 2.

### Artwork

**Current rule:** Advertisers upload artwork in Cardvert; an admin approves or
rejects it before production or launch (Q18, D7). Draft artwork goes to review
with its campaign; artwork added later or replacing one sent back is sent on
its own (D241). After production starts, a
[new design](#campaign-lifecycle-and-changes) is the only change (D236).
Owner follow-up under REQ-180 lets an assigned driver preview the exact,
still-approved artwork of their car while an offer or current job remains live,
and the design replacing it once its printing has started (built in `99c94ebd`). The preview
uses the existing clean private file and short signed URL; it exposes no new
advertiser or campaign information. Screens belong to Worker B.

**History:**
- **2026-07** — Adopted as an MVP rule (D7); client confirmed 2026-08-14 (Q18, D18).
- **2026-10-18** — The controller assigns Worker A the missing frozen job-artwork read/API client in Batch 2 (REQ-180), responding to the client's request for more pictures. Previously no driver route could preview the offered advert. Plan review passed; specialist and runtime verification remain pending. No new product decision row is needed for this view of existing offer content.

### Matching, offers and activity

**Where drivers usually drive (client, 23 December 2026; D224, D229,
REQ-405):** Drivers tick the Abuja districts they usually drive in. When staff
look for cars, drivers who usually drive within about 2 km of the campaign's
areas are listed first, then the others; staff can also list one district. It
only orders the list: any eligible driver can still be offered the job, and pay
does not change. A driver with no districts cannot be offered a job. No trial
period. Previously drivers typed a city.
Built in `030e7f7f`.

**Driver current job (owner, 27–29 October 2026, REQ-261):** Two live jobs
show "Two jobs are live on your account. Please contact support so we can fix
it." The one-live-job policy is unchanged; support remains available.
Built in `763465fa` on master.

**History (current-job repair):**
- **2026-11-03** — Delivery accepted on master. Built in `763465fa`; full CI passed on `1a6d563f`. See the [acceptance evidence](../issues/testing/req271-ci-acceptance-2026-11-03.md).
- **2026-10-27–29** — Owner replaces the multiple-live-job server error with a plain support message and a typed 409 (REQ-261). The earlier read returned 500; it did not permit multiple live jobs. Built on integrate/req252-264 (`763465fa`).

**Offers and job start (client, via owner, 2 December 2026, REQ-346 round 2,
D182):** A job can be offered only to a driver whose login is active; others
are left out of the recommendations, as are cars already booked for those
dates. Operations can withdraw an offer the driver has not accepted. An accepted job with approved installation
photos starts automatically once the campaign's start date arrives and every
existing check passes. Operations' "Jobs to start" lists the ones that are
blocked, with the reason. A seven-day inactivity flag on a job that has ended
or been cancelled, or on an ended campaign, is no longer listed or counted.

**Current rule:** D109 removes high-earner/concurrent challenges, weekly hours floor and extra notices. Inspector records passed/failed plus note; failure holds pay. Seven-day inactivity flag self-closes with one staff notice. Owner-approved 20 October 2026, REQ-210–218; implemented locally. See the REQ-210 verification receipt; full CI and merge remain pending.

**Previous rule (ended 20 October 2026; retained history):** Cardvert recommends eligible drivers and vehicles; an admin
approves the assignment (Q7). The driver gets a full offer and accepts or
declines (Q8); accepted terms are frozen. One active campaign per vehicle
(Q16). A configurable minimum of verified hours applies, and a driver is
flagged after seven inactive days (Q20).

**History:**
- **2026-12-02** — Client, via owner (REQ-346 round 2, D182): offers need an active driver login and jobs start automatically at the campaign start. Previously an offer could go to a driver who had not finished account set-up, and a job whose photos were approved before the start date never started. Built in `fe9fc1e3`.
- **2026-10-20** — D109 removes automatic challenges and the weekly floor; inspectors record passed/failed plus a note, and inactivity produces one initial notice per staff recipient then closes on verified activity. Built locally in `be1fc9de` and `c848e5c0` (REQ-211); final specialist reviews and merge pending.
- **2026-08-14** — Client confirmed (Q7, Q8, Q16, Q20, D18).

### Drivers and vehicles

**Cars, acceptance and pay (client, 23 December 2026; D226 / REQ-403,
REQ-404):** Only cars from 2010 or newer are accepted, and the year is required.
The acceptance email tells drivers that there is no waiting list and that pay
starts only once a campaign is running on their car. Previously the year was
optional and cars from 1980 were allowed. Built in `91b5b5ea`.
**30 December 2026 (owner; D242 / REQ-434):** the application page no longer
says it too; it asks for the details and puts its other links under the form.

**Everything at once (client, 23 December 2026; D224, D229, REQ-405):** An
applicant sends their ID, bank details and car in one sitting, before staff
check anything. Staff see an application only when it is complete, and can check
its parts in any order. The applicant hears nothing when one part passes; if a
part needs a change, one email gives the reason and a link to send it again.
Renewals and weekly photos are unchanged. Previously the car could be sent only
after the ID and bank details were approved.
Built in `030e7f7f`.

**Fleets (client, 23 December 2026; D224, D235, REQ-409):** A fleet owner
registers their company on the website, sends bank details and accepts the fleet
agreement. Once Finance has checked the account, the owner gets a joining link
for their drivers. Each driver applies with it and passes the same checks as
anyone, but gives no bank details, because the fleet is paid. The registration
papers of a fleet's cars must be in the fleet's name; the owner reads this
beside the joining link and the driver above the papers (D243). The owner sees
each driver's name, standing, car, plate and weekly hours and pay, never papers,
photos, review reasons, trips, routes or disputes. Operations can move a driver between fleets
or out of one when nothing is open; their cars are then added again with new
papers. Suspending a fleet stops new jobs and trips for its drivers; the owner
is emailed, and again when it is restored. Previously
only drivers with their own car could join (Q23). Cardvert owns, fits and
repairs the wraps.
Built in `9fe3e1c7`.

**Free car painting (client, 23 December 2026; D224, D234, REQ-410):** A driver
earns a free car painting for every 12 completed campaigns. A campaign counts
once it or the driver's job on it has ended, if the job started and was not
cancelled. A driver who stops on the agreed date of an extended campaign gets it,
even if the campaign is cancelled after that; a job still going when its campaign
is cancelled earns none (D237). Two jobs in one campaign count once. The driver and staff
see the count. Operations is told at each twelfth campaign and records the date
when the painting is done. Previously campaigns were not counted. Built in
`6b82f819`.

**Approval, set-up and suspension (client, via owner, 2 December 2026, REQ-346
round 2, D182):** When the last required check is approved, the driver's
account set-up link is sent automatically; Operations can send a new one. A
car's approval ends on the earliest document expiry date the reviewer records,
unless the reviewer enters an end date; no default period is assumed. When
staff add a driver they start
an application for that person: the driver gets the normal application link and
goes through the same checks, with no temporary password (this replaces the
staff-created driver login of D62). Nobody becomes approved without passing
the checks. A car with no submission waits on the driver, not on Compliance.
Renewals appear in Compliance's Reviews.

**Driver standings (owner, 13 December 2026, REQ-393, D221):** A driver has
one of four standings: Waiting (never approved), Active, Suspended, Not
approved. Once approved, a driver is Active or Suspended and never returns to
Waiting. When a document or a car's approval lapses, or a renewal is being
checked, the driver stays Active but cannot take jobs until it is current
again; staff and the driver see the reason, and staff can list the drivers who
need renewal ("Needs renewal"). Suspending is for Active drivers; restoring
returns the driver to Active. An approved driver cannot be turned down, only
suspended. An Active driver who has not set up their login can always do so,
and staff can resend the link, even after their approvals lapse, so they can
sign in to renew; a suspended or not-approved driver cannot.

**Restoring a car (owner, 13 December 2026, REQ-392, D219):** Staff can
restore a suspended or retired car from Cars or the driver's record. It
returns to Active when its documents are currently approved, otherwise to
Waiting for documents.

**Still open:** [REQ-352](requests.md) what a finally rejected applicant is told.

**Bank verification update (D89, REQ-187, 18 October):** When automatic account-name
checking is unavailable, staff confirm the new driver's account with a small test
transfer and type its bank reference. Any trimmed nonempty reference up to 512
characters is accepted, with internal spaces/Unicode and no entropy rule;
control characters are refused. Only the normalized hash is retained. Exact
bank-version verification, audited staff approval and first manual payout remain.

**7 Oct owner correction (D72, REQ-144):** Renewals show each document’s own result and ask only for replacements; retained NIN/bank details and accepted documents are reused. Bank choice uses names, uploads match the app, and copy describes the actual new-trip pause while existing trips may finish.



**Current rule:** Drivers self-register through Apply (`/apply`), or staff start
an application for them on `/admin/drivers/new` (D182, replacing D62). Drivers upload documents and are
approved by an admin before working (Q13); approved accounts are activated by
the driver after admin authorisation (D28). Required: licence, vehicle
registration, insurance, NIN, vehicle photos, a verified bank account and a
legally approved driver agreement and consent (Q26); a fleet's driver gives no
bank account. The driver reads the agreement and gives one required in-app acceptance, replacing the signed-file upload (D77, REQ-158). The application records its version and acceptance time; staff see the version/date. The displayed wording (version 2, D235) is internally a draft awaiting Terrax's lawyer under REQ-032; screens use normal agreement wording. Apply and renewals share one searchable bank picker, with popular banks first and provider bank codes or a built-in fallback (D78, REQ-159). Apply checks the account name through the adapter and asks the driver to confirm it; an unavailable provider permits a typed name. Staff bank verification and the first-payout-to-a-new-account rule (D40b) remain. The car is
registered to its driver, or to the fleet they drive for (Q23, D235), and a
fleet's driver and owner are told so where the papers are asked for (D243). Vehicle
approval ends on an admin-entered date (D31). The **pilot is car-only;
motorcycles deferred** until the owner or client raises them again (Q19, D88,
REQ-179). Existing roadworthiness and documentation requirements remain.
Driver Home and Jobs list the agreed job's frozen paying-area names, with
exclusions separate, until the map account exists (D99/REQ-186/REQ-050). Phase 1
uses a local vehicle illustration; scoped real artwork follows in Phase 2.

Application emails use a 24-hour continuation link to the current details/car
step, replacing the pasted code. Expiry, revocation, current approval and
application ownership remain authoritative (D94, REQ-192). The link opens the
part to send next, the part that needs a change with a plain reason (REQ-195),
or a note that the application is being checked. When the ID and bank details
need a change, the link asks only for what staff marked and keeps the rest as
sent; what staff refused can't be sent back unchanged, and everything is asked
for again when the saved details have been removed (D243, REQ-436; built in
`b25641aa` and `403f551e`). The car is
still sent again whole. When a new link is sent, only
the newest one works (D131, REQ-233); an email asking for a change carries the
link the applicant already has, valid again for 24 hours (D229).
Apply is always open: there is no deployment switch, and the existing rate
limits still apply (REQ-208). An approved driver's account set-up link works
once, for 24 hours (D106).

Signed-in active driver accounts can renew rejected or expired identity, bank
and vehicle documents in Profile, with the same scanned uploads and audited
staff review. Work remains blocked until the current reviews pass. The driver
stays Active throughout (D221). Unknown
renewal periods stay unset (D69, REQ-137). Mark expired retains the recorded outcomes, dates and review history. Actually expired driver or vehicle documents require new clean uploads and audited current approval before work resumes; accepted retained documents remain reusable (D76, REQ-152).

**History:**
- **2026-12-24** — REQ-402 corrects the D221 check, which compared every driver and car with the newest documents of any driver, so one renewal showed the others as Needs renewal. The rule is unchanged. Built in `117b1f94`.
- **2026-12-13** — Owner (REQ-393, D221): an approved driver stays Active or Suspended and never returns to Waiting; a lapsed document or car approval, or a renewal being checked, keeps them Active but unable to take jobs, with the reason shown to staff and the driver and a "Needs renewal" list for staff; restore returns a suspended driver to Active. Previously any lapse or renewal wrote an approved driver back to Waiting: staff saw "Can't take jobs", the driver saw "Being reviewed", they could not be suspended, and one with no application re-entered Applied and could be turned down; a restore was refused while documents were not current. The set-up link no longer needs current approvals, so a driver whose approvals lapse before they set up their login can still sign in to renew. Built in `0feea79c`.
- **2026-12-13** — Owner (answers to the pre-production audit decision list, REQ-392, D219): staff can restore a suspended or retired car of any driver; the car's documents decide whether it returns to Active or waits for documents. Previously a suspended or retired car of a driver who applied could never be restored (D187's screen rule, matching the server). Built in `8ffe1436`.
- **2026-12-02** — Client, via owner (REQ-346 round 2, D182): staff adding a driver now starts an application for them. Previously staff created a driver login with a temporary password and attached a profile on `/admin/drivers/new` (D62, REQ-112); the real-stack walk showed such a driver either became Available with no checks or could not submit first documents. Built in `fe9fc1e3`.
- **2026-12-02** — Client, via owner (REQ-346 round 2, D182): the set-up link goes out on approval, the car approval end date comes from the recorded document expiry dates, and suspension applies to approved drivers only. Previously a staff member sent the set-up link as a separate step (D28), the reviewer always chose the car's end date (D31), a suspended applicant could not be restored, and renewals appeared in no queue. Built in `fe9fc1e3`.
- **2026-11-04** - REQ-277: review-email access rotation is Built in `65a856e8`; replaced/expired-link decision-mail fallback is Built in `10e006fb`. REQ-299 terminal car queue correction is Built in `919c52fd`; REQ-300 presentation and one reviewable seeded car are Built in `c5b784cf`; REQ-301 activation guard is Built in `5d477924`; REQ-302 current unexpired snapshot authority, Profile recovery and scoped staff/driver wording are Built in `ac5fbb8e`. REQ-303 plain bank-check messages and intended-authority CI assertions are Built in `8eff5c0f`.
- **2026-10-24** — Owner (D131, REQ-233): sending a new application link makes the older ones stop working. Previously every link worked until it expired after 24 hours.
- **2026-10-20** — Owner-approved pre-push fixes (REQ-208): the approved-driver account set-up link lasts 24 hours instead of 30 minutes (D106), and Apply no longer needs the `DRIVER_REGISTRATION_ENABLED` switch, which a fresh deployment left off. Rate limits, expiry and single use are unchanged.
- **2026-10-19** — Owner follow-up to audit D8 (REQ-195): the continuation link now returns the step's state (needed, in review or changes needed) and a plain reason from the existing applicant wording. Previously it returned only the step, so a rejected or expired applicant saw no reason. Authority and expiry are unchanged.
- **2026-10-18** — D94 / REQ-192 replaces the pasted application code with a 24-hour link to the current step, preserving capability authority and renewal behavior.
- **2026-10-18** — Owner accepts audit D9: staff may confirm an account by a small test transfer and type any bank reference (D89, REQ-187). Previously the backend demanded 32–512 bytes with no spaces/high-entropy syntax, and the form required 16 characters. New normalized 1–512-character references retain exact-version verification and first manual payout. Local implementation and specialist verification are in progress; no transfer or provider action authorized.

- **2026-10-12** - Owner chose in-app versioned agreement/privacy acceptance in place of a signed-file upload, plus the shared searchable bank picker and confirmed adapter account-name check with unavailable-provider typed-name fallback (D77/D78, REQ-158/159). The previous signed agreement was a required KYC file and Apply asked for a typed 3-digit bank code and account name. Legal wording remains a draft internally (REQ-032); existing payout authority remains. Built in `a349c2e5`, with final repairs/evidence in `9e7f6147`; non-squash master merge `f77870fd`. Final local verification and independent reviews PASS. Under the one-off REQ-160/D79 exception, full CI/source-bound coverage evaluation is deferred until after Waves 3/4; the accepted integrated run failed, not green.
- **2026-10-18** — Owner accepts audit D11: named paying areas from frozen offers replace the proposed driver map until REQ-050 (D99/REQ-186). The earlier Home and Jobs did not show the job geography. Frozen dates/rate/car and existing safe Start/photo blockers remain; no map-provider request is authorised.

- **2026-10-14** — Owner chose a car-only pilot; motorcycles are deferred until the owner or client raises them again (D88, REQ-179). The previous current rule permitted roadworthy cars and motorcycles under D43(h)/REQ-034. This supersedes that motorcycle permission for the pilot; current car-only code and vehicle_type plumbing are unchanged. Built in `e2fdef5b`.

- **2026-10-12** — Owner-delegated orchestrator requires correction of the wave staff-expiry bug: retain original document facts/history and append the expiry event, refuse reuse of an actually expired file, and restore eligibility only after new upload approval (D76, REQ-152). This implements the existing rule; prior staff expiry incorrectly replaced document facts with empty values. Built in `7f374c39`; integrated verification and accepted master CI [38376171034](https://github.com/oluwasolaonigbinde/mobility/actions/runs/38376171034) pass.

- **2026-10-07** — Owner's Wave 2 C brief opens signed-in renewal for rejected/expired current documents (D69, REQ-137), replacing the later-stage deferral recorded on 1 Oct. Approval and activation remain separate; unknown renewal periods remain unset. Built in `2e29b096` and `74cdb314`; integrated verification and accepted master CI [38376171034](https://github.com/oluwasolaonigbinde/mobility/actions/runs/38376171034) pass. Earlier local evidence: `issues/testing/w2c-renewals-phone-2026-10-07.md`.
- **2026-08-14** — Client confirmed self-registration, requirements, owner-drivers and cars (Q13, Q19, Q23, Q26, D18).
- **2026-10-05** — Owner restored staff-created driver logins beside the existing-profile form on `/admin/drivers/new`; self-registration remains `/apply`, and password, document approval and activation rules remain unchanged (D62, REQ-112). D51 removed the obsolete shared `/admin/users/new` page; it is not restored. Built in `1f91b8a`.
- **2026-09-02** — Owner decisions on activation and vehicle approval dates (D28, D31).
- **2026-09-24** — Client's permit answer covers SUVs, sedans and motorcycles (client answers item 19). Recorded as motorcycles allowed on 2026-10-01 (D43h, REQ-034).
- **2026-10-01** — Owner requested Lane 1's guided applicant flow and own-car chooser (D45, REQ-054). Approval, activation and live-use gates remain unchanged; active-driver renewals are later-stage work. Built in `bf2d92c`; CI repairs in `f172ab3` and `e498147`.

### Installation photos

**Fitting within 72 hours (client, 23 December 2026; D224, D233, REQ-413):**
The wrap is fitted within 72 hours of the driver accepting the campaign, and
nothing moves that time. Operations sees the accepted jobs still to be fitted,
late ones first, with what holds each one up; sending the installation photos
counts as fitted. The driver sees the time, that the fitting is late, or that
the campaign isn't ready yet, but never that the advertiser has not paid.
Previously there was no fitting time. Built in `6b82f819`.

**A new design (D236, REQ-411):** each set of photos names the design it shows:
the one on the car, or the one replacing it once printing has started. The car
moves to the new design when photos of it are approved, and photos of the old
one are refused from then on. A car to change has no promised fitting time.

**Current rule:** D108 removes all daily display proof; keep weekly five-view seven-day approved installation photos. D116 auto-activates on approval only when every existing check passes, otherwise show missing checks. Owner-approved 20 October 2026, REQ-210–218; implemented locally. See the REQ-210 verification receipt; full CI and merge remain pending.

**Previous rule (ended 20 October 2026; retained history):** Before campaign hours can earn, installation photos must be
approved by an admin (Q17). Views: **front, back, left, right and close-up**.
The driver or an admin uploads them (there is no installer login); Compliance
reviews; new photos are required **weekly**; Terrax's inspector makes spot
checks on top (client answers item 4). This rule is built into Cardvert, so a
fresh deployment needs no photo settings (REQ-208). The daily display-photo
windows remain deployment values (REQ-039); trips need them.

REQ-039 is superseded by D108/D109: daily proof is removed and inspectors record
passed/failed observations with notes, without challenge windows to configure.

**History:**
- **2026-12-02** — Client, via owner (REQ-346 round 2, D182): approving photos before the campaign's start date no longer strands the job; it starts automatically when the date arrives (amends D116). Photos on cancelled or ended campaigns and finished jobs leave the review queue. Built in `fe9fc1e3`.
- **2026-10-20** — Daily display proof and coupled automatic driver challenges removed under D108/D109 (REQ-211). Weekly approved five-view installation photos remain the trip-start gate. Built in `be1fc9de`; the remaining B1 simplifications are built in `c848e5c0`. Final specialist reviews and merge remain pending.
- **2026-10-20** — Owner-approved pre-push fix (REQ-208): the installation-photo rule (five views, driver or admin, 7 days) is built into the code instead of three `INSTALLATION_EVIDENCE_*` settings that a fresh deployment left empty, which blocked every photo upload. Display-proof windows are unchanged.
- **2026-10-06** — The registered temporary development installation/proof values (REQ-094) are integrated. Built in `6879c95`; unanswered client replacement inputs remain REQ-039.
- **2026-10-02** — Owner authorized temporary installation/proof values in development and preview configuration only (REQ-094); unanswered client values remain REQ-039, with the inventory in `demo-data.md`.
- **2026-08-14** — Client confirmed approved installation evidence (Q17, D18).
- **2026-09-24** — Client named the views, uploaders and weekly or twice-weekly renewal. The owner chose weekly and told the client it can change (2026-09-25). Built in `7a9ceb0` (REQ-001).

### Tracking and stopped time

**Waiting for the client (23 December 2026; D224):** a GPS tracker
in every car besides the driver's app. Nothing is built until he confirms
([REQ-418](requests.md)).

**Current rule:** In the pilot, drivers use a standalone Android driver app
that keeps tracking during an active trip with the screen off or the phone
locked, with Android's ongoing "tracking active" notification. The app covers
the whole driver journey, from applying to earnings and help, so a driver never
needs the website. Drivers need an Android phone; there are no iPhone drivers. The installable web driver app at
`/driver` stays for now (client, via owner, 27 Nov 2026; D177 / REQ-343).
The real Android app is signed with one permanent key held by Expo in the
client's account, with copies in GitHub secrets for builds (owner, 2 Dec 2026;
D179 / REQ-348).
Drivers can continue and end a trip on a new phone while keeping miles already
received; a location gap over 15 minutes holds pay for review (owner,
27–29 October 2026, D142 / REQ-259). End remains available after location
permission is withdrawn. File names wrap on phones and Check bank details
shows its confirmation. Built in `8c95d630` on master.
A trip with no location for a fixed two hours ends automatically, keeps the
miles received and pays only on received evidence (D143 / REQ-264; owner:
"yes end after 2 hours with no gps"). Built in `5df44b39` on master.
When a driver ends a trip and every location upload listed at End has reached
the server, the server finishes the trip itself once the 10-minute closing
window has passed, even if the app's final message never arrives. The server
checks on its first five-minute sweep after the window, so an upload that
arrives before that check still counts. A trip with
an upload still missing at that point is not paid, as before (owner, 13 Dec
2026; D202 / REQ-387).
For daily-rate work, **each stop of up to
5 minutes** (traffic, checkpoints, fuel) counts as driving, and a longer
continuous stop adds no distance (D39b, D43d).

**History:**
- **2027-01-02** — Found by the driver journey: when a one-off location check failed beside a running trip, the website dropped the next position and recorded nothing for up to half a minute. A position that arrives now counts as proof that location works (REQ-440). Built in `cd108e36`.
- **2026-12-13** — Owner: the server finishes an ended trip whose listed uploads have all arrived once the 10-minute closing window has passed, without waiting for the app's final message; trips already waiting in that state are finished by the next sweep (REQ-387, D202). Previously only the app's final message could close such a trip, and if it never came the trip stayed open and unpaid. Built in `ea9e86e2`.
- **2026-12-12** — A second trip on the same day keeps the uploads that arrive after End: the "too late, pay already worked out" rule applies only to data that arrives after its own trip is closed (REQ-383, D201). Built in `b8b49d1c`.
- **2026-12-12** — An upload refused in full no longer blocks a trip from closing (REQ-379, D196). Built in `82609556`.
- **2026-12-02** — Owner: the real Android app is signed with one permanent key held by Expo in the client's account, with copies in GitHub secrets for builds (D179 / REQ-348). The PM tests the real app from a public download link. Previously the signing key was an open owner decision. Built in `668cf0ae`.
- **2026-11-29** — Owner: in the Android app a trip belongs to the phone that started it; another device signed in as the same driver sees it running elsewhere and sends no points or End. No takeover and no per-trip token; the server's existing rules decide what counts, and the web `/driver` device-change continuation (D142) is unchanged (D177 / REQ-343). Stage 1 (tracking core) built in `ab32ff1c`, merged as `dca8cad4`; stage 2 (jobs, installation photos) built in `051eb3ab`, merged as `adae9329`; stage 3 (earnings, trip breakdown, holds, disputes) built in `2d72ef50`, merged as `2a045c1c`; stage 4 (help, notifications, profile, document renewals, phone verification) built in `320cfbb0`, merged as `ebca78a5`; stage 5 (apply, onboarding, account setup) built in `4a6f237d`, merged as `1e19439c`. Built in `4a6f237d` (all five stages merged; REQ-343 done).
- **2026-11-27** — Client, via owner: the driver app becomes its own standalone Android app, needed now for the pilot, with screen-off tracking (D177 / REQ-343). Previously the pilot used the screen-on installable web app and native background tracking was to come after the pilot (Q10, D3).
- **2026-11-04** - REQ-290: raw driver support presentation was removed while Phone check and plain support copy remain. Built in `fc041a64`.
- **2026-11-03** — Delivery accepted on master. Built in `8c95d630`, `5df44b39`; full CI passed on `1a6d563f`. See the [acceptance evidence](../issues/testing/req271-ci-acceptance-2026-11-03.md).
- **2026-08-14** — Client confirmed screen-on tracking with driver Start/End (Q10, D18).
- **2026-10-27–29** — Owner approves device-change continuation (D142 / REQ-259); previously a fresh browser could not reconstruct the recorded evidence to end a trip. Existing received miles and the over-15-minute review hold remain. Built on integrate/req252-264 (`8c95d630`).
- **2026-10-27–29** — Owner amends D25 to end a trip after two hours without GPS (D143 / REQ-264). Previously trips depended on driver End and an exact client manifest; grace expiry alone never sealed an active trip. Only received evidence can earn pay. Built on integrate/req252-264 (`5df44b39`).
- **2026-10-14** — REQ-172 corrects browser-to-server transport failures being mistaken for durable-storage failure. Healthy Flush capture retains current session/offline authority and exact v2 batches; End uncertainty retains its frozen manifest and pauses capture until server reconciliation. Existing genuine queue, identity, visibility and writer-lock failures remain closed. Local tracker tests pass; money and consolidated reviews passed; full batch CI passed. Built in `01dd46ca`.
- **2026-08-20** — Owner chose a parked-time detector for hourly pay (120-second windows, 25-metre threshold; D22).
- **2026-09-25** — Client set the 5-minute stop rule (D39b). Built for daily-rate pay in `e14149d` (REQ-002). Hourly (v1–v3) work keeps D22.
- **2026-09-30** — Client confirmed the 5 minutes apply to **each** stop, not the whole trip or day (D43d).

### Driver pay

**Current rule (client, 23 December 2026; D230, REQ-408):** drivers are paid
by the week for hours driven inside the campaign area. Each campaign has one
weekly amount. Staff can start the first pay terms immediately or on a future date.
Later changes need a future start after the latest saved start (D244).
40 hours earn all of it, fewer earn a share of it, and more earn
nothing extra. The week runs Monday to Sunday, Nigeria time. The 40 hours are
the driver's, across all campaigns and cars. Stops of up to five minutes count.
Miles are recorded and shown but do not set pay. The driver keeps the amount in
the offer they accepted, also when the campaign is extended and the job carries
on. A trip is paid by the end its job had when the trip ended, so an extension or
a stop never changes the pay of a trip already driven. A job that starts late
holds pay from the week it starts, not from the campaign's first week (D237,
REQ-397, built in `3455e3ba`). A guarantee's price doesn't raise driver pay: free extra time is paid
from the limit Finance approved (D238).

**Still open:** the weekly amount ([REQ-415](requests.md)); until it is set, no
offer, job or trip can start. What a driver earns with two different weekly
amounts in one week ([REQ-425](requests.md)); until answered, Cardvert refuses
the second job.

**Corrections and money owed back:** Finance corrects one driver's week at a
time, with a reason and a record. D146 supersedes D113's no-future-recovery direction: take actual overpayments from the next payout(s), while a staff deduction only corrects that trip's pay and never imposes a fine.

Owner, 27 October 2026: "take overpayments from the next payout"; owner,
29 October 2026, rule A (D146 / REQ-260/262): trip worth is
`max(recomputed pay − manual deductions, 0)` and debt is
`max(S − W, 0)` under D147, where `S = cash paid + offsets funded − offsets received`
and `W` is trip worth; payable is `max(released worth − S, 0)`, less reserved and in-flight amounts (floored at zero).
Money taken back by mistake is simply owed to the driver and paid with the next
payout through normal checks, without requiring a staff positive adjustment.
Recomputing pay preserves manual deductions;
deductions beyond a trip's worth cannot create extra debt. Actual overpaid
cash is recovered from subsequent eligible payouts, possibly over several runs.
Credits fully consumed by recovery settle without creating a payout batch.
Offsets are final noncash settlement records; cash paid history is not rewritten.
Built in `98a86547` on master.

**Implementation clarification (REQ-260/262):** a correction records every
trip's corrected hours and pay, also when a trip's amount does not change.
Built in `71ebcd01` on master.

**What the driver reads (REQ-361):** only money that reached the bank is
"Paid". Pay that went towards a debt says "Went to money you owed", and Home
and Earnings say how much is still owed. Money the bank returned says
"Returned by the bank – check your bank details or contact support" until it is
paid again; a review's hold comes first. Pay that goes to a fleet names it: "Paid to Sunrise
Cabs 28 Dec", "Went to money your fleet owed", "Returned by the bank – your
fleet is checking its bank details"; the driver is told to ask the fleet for
their share (D235, REQ-409). A trip with nothing outstanding says "Nothing to
pay". Checked pay that hasn't been sent says "Not paid yet" (REQ-429). The trip
page and its day always say the same. Home shows pay still to
come from weeks before this one.

Owner, 27–29 October 2026 (D140 / REQ-256): a paid day with a later deduction
shows "₦X paid · ₦Y to be deducted" until recovered, then the plain net amount.
Totals stay net and deductions use the Nigeria day they correct. Drivers see
"Deduction", never staff notes or metadata: "I don't want too much text on the
portal". Kept miles remain visible after a deduction. Built on
integrate/req252-264 (`c9e80bdc`, label fix `c63a17bd`); full CI and merge remain
pending. REQ-262 now supplies the D146 recovery settlement; the driver sees
the remaining amount until recovery completes, then the plain net.

**Previous rule (ended 20 October 2026; retained history):** A driver earns a **daily rate of ₦10,000** for covering the
**expected daily miles** (70 in the pilot). A shorter day pays **its share of
the day**: miles counted ÷ expected miles × ₦10,000 (50 of 70 miles =
₦7,143), with **no minimum distance**. **Only miles inside the campaign area
count**. Covering more than the expected miles earns no more than the day rate.
Rates are set per campaign on an audited revision and frozen when the driver
accepts; "on request" areas may have their own rate (D39a, D43a–c). D80 removes the obsolete hourly engines: there is no live accepted hourly work. Switching daily-rate pay
on for real campaigns: [REQ-048](requests.md).
Driver Home shows today's and this week's earnings (Monday to Sunday, Nigeria
time). Earnings shows this week, total earned and, when there is any, money on hold: unpaid money a
review holds, never money that was paid or that the bank returned (REQ-208,
REQ-361).

**History:**
- **2026-12-31** — First driver pay terms can start when staff save them (D244, REQ-437). Built in `03d75174`.
- **2026-12-27** — Owner (REQ-429): the driver's pay screens show only what is needed. Checked pay that hasn't been sent says "Not paid yet"; before it said "Ready", and "Payment pending" until REQ-361. Money on hold shows only when there is any. Earnings lists the last 4 payments and 7 work days, with the rest one tap away and older money that is on hold or came back always listed, and a day held for its one trip links to that trip, where the check is explained. No amount or pay rule changed.
- **2026-12-24** — Client (D230, REQ-408): weekly pay for hours in the campaign area, up to 40 a week. Before, from 20 October 2026 (D111), a driver earned a day rate for the expected in-area miles of that day, a share of it for fewer, and no more than one day rate a day.
- **2026-11-04** - REQ-274: released unsent earnings say Payment pending while still-under-check earnings retain their existing state. Built in `65a856e8`.
- **2026-11-03** — Delivery accepted on master. Built in `98a86547`, `71ebcd01`, `6d2fc593`; full CI passed on `1a6d563f`. See the [acceptance evidence](../issues/testing/req271-ci-acceptance-2026-11-03.md).
- **2026-10-20** — Owner-approved pre-push speed fix (REQ-208): one server read now totals each day and the headline figures, replacing the screens' 2,000-entry paging. Amounts and day statuses are unchanged; Home adds this week and Earnings adds this week, total earned and on hold.
- **2026-10-30** — Money review F3 replaces the rare-over-recovery alert, automatic exclusion and staff positive-adjustment remedy with computed net settlement (D147, clarifying D146); owner informed, no objection. A net amount owed back is paid through normal next-payout checks. Offsets and cash history remain immutable. Built on integrate/req252-264 (`6d2fc593`); full CI and merge pending.
- **2026-10-27; clarified 2026-10-29** — Owner reverses D113's no-future-recovery rule (D146 / REQ-260/262). The 20 October rule used trip-local manual negative adjustments without debt recovery. New rule A limits a deduction to correcting that trip's worth, never a fine; only verified cash above that worth becomes debt for the next payout(s). Recomputes previously could undo a manual deduction. Built on integrate/req252-264 (`98a86547`); full CI and merge pending.
- **2026-10-27–29** — Owner replaces a bare corrected net on a paid day with paid cash plus the remaining deduction, then plain net after recovery (D140 / REQ-256). Previously deductions could hide counted miles, use the posting date and expose internal labels/metadata. Built on integrate/req252-264 (`c9e80bdc`, `c63a17bd`).
- **2026-10-13, completed 14 October** - Owner approved removal of obsolete development payout v1-v3/evidence v1 and SQLite paths, with no live data; current daily-rate and frozen-evidence protections remain (D80, REQ-161). Built in `18192019`, with daily-rate Jobs completion in `8840fc10`.
- **2026-07 to 2026-08-04** — Fixed naira amount **per hour** of verified time, with a daily cap on payable hours (D2, D4); built as `payout_v1` and `payout_v2` (D9, 30 Jul); reconfirmed against the proposal (D12, 4 Aug).
- **2026-08-14** — Client set one platform hourly rate with an admin campaign override, and a higher (premium) hourly rate inside the primary zone (Q4, Q5, D18). Built as `payout_v3`.
- **2026-09-24** — Client's answer gave per-mile figures (₦140 inside the primary zone, ₦50 outside, 70 miles a day) and a ₦10,000 daily rate for special locations (client answers item 2).
- **2026-09-25** — Client moved new work to a **daily rate** for the expected distance, with reduced pay for less (D39a). Built as `payout_v4` in `e14149d` (REQ-002).
- **2026-09-29** — Architecture §16 and PRD §7 amended for daily-rate pay and automatic payouts (REQ-012). Built in `0b53eab`.
- **2026-09-30** — Client confirmed ₦10,000 a day; the per-mile sheet only shows how the figure was derived (D43a, REQ-016).
- **2026-10-01** — Client chose the proportional share for short days with no minimum, and only in-area miles count (D43b–c, REQ-014, REQ-015).

### Payout approval and timing

**Fleets (client, 23 December 2026; D224, D235, REQ-409):** who is paid is fixed
when the driver accepts a job: the driver, or the fleet they drove for then. Pay
goes out weekly as below, one transfer for each driver, and the fleet passes on
the driver's share itself; Cardvert does not record that share. A driver who
changed fleet can have a payment to each payee for one week, within one 40-hour
limit. Money paid too much comes off later pay to the same payee for that
driver. The fleet owner sees each week's hours and pay for each driver, with any
amount the bank returned, and is asked to check the bank details then. Pay that
waits only for a bank account is listed in To pay with that reason, and a driver
whose own pay waits is told why.
Built in `9fe3e1c7`.

**Current rule (client, 23 December 2026; owner, 24 December 2026; D231,
REQ-361, REQ-408):** drivers are paid every week, usually on Monday, for the
week that ended on Sunday, in one bank transfer that lists the trips. A trip is
paid with the week it ends in. If a trip of that week is still being checked,
only that driver waits, for one day at most; then the clean pay goes and the
rest follows later. Finance also pays ended weeks only. An open dispute stops
the driver's pay, by hand too.

A transfer not yet sent is made again without a trip that is flagged or loses
pay. A payment the bank returned goes back to To pay with "The bank refused the
last payment"; there is no Retry button. Finance is told to ask the driver to
check their bank details first, then pays it with whatever else is ready. The
driver sees the returned payment in their Payments. A payment with an unknown
answer waits for the bank's answer.

**Automatic payouts:** they run under Pause and send clean earnings only; the first payment to a new bank account is made by a person. The automatic run never sends a driver more than one weekly amount for one week, across campaigns (D230). D112 permits same admin for manual preparation/approval/reconciliation and corrections with reasons/audit and stale checks. D146 / REQ-262 takes actual overpaid cash from the next eligible payout(s), after computing the corrected trip worth under owner rule A; it supersedes D113's no-carry-forward direction. Fully offset credits settle without a batch, and any remaining cash uses the existing provider and reconciliation controls. Built in `98a86547` on master.

**Refused and unconfirmed payments (owner, 4 December 2026; D184, REQ-353):**
A payment the bank refuses is not sent again: once the bank confirms no
transfer exists, the pay goes back to To pay and Finance sees "Couldn't be
sent" with the bank's message. Payments still sending after an hour are
checked with the bank every hour, with no one pressing a button. When the
bank gives a reason for a failed payment, Finance sees it on Failed payments.
A bank transfer from a company for more than the amount owing is still
refused; Finance returns the extra from the bank and no credit is kept.
A payment Paystack reports as abandoned, blocked or rejected is a failed
payment: Finance sees it on Failed payments, with Paystack's reason
or "Paystack did not send it (abandoned)" (and likewise blocked or rejected).
A payment waiting for a one-time code at Paystack stays "sending" until
Paystack gives a final answer. Condition: before live payouts are switched on,
the owner confirms in Paystack test mode that these three statuses are final
(owner, 13 December 2026; D203, REQ-388).

**Queued payments (owner, 13 December 2026; REQ-388):** when one payment in a
Pay is stopped by a review flag, the other drivers' payments are still sent
(D204). When a
driver's bank account is replaced before a queued payment was ever sent, that
payment goes back to To pay and the next Pay uses the new account; a new
account the driver submitted waits for staff to check it first (D205). A
payment already handed to the bank, or whose send had an unclear answer, is
never changed or cancelled: it keeps the account it was paid to and waits for
the bank's answer. If the bank never received it and the driver is by then owed
less than it, it is cancelled after a day, once the bank has said so again, and
a person pays what is owed (D231). The cut-off for a new bank account is the moment the
system claims the payment to send it, just before it calls the bank; an account
replaced after that claim does not change that payment.

**Paying by hand (client, via owner, 3 December 2026; D183, REQ-346 round
3):** Finance pays drivers in one step from the To pay list, which holds pay
the automatic run will not send for a lasting reason (automatic payouts
paused, first payment to a bank account, a trip that was ever flagged,
adjusted pay, and the like). Finance confirms the total and
the server refuses if the amount has changed since. Pay asks for no typed
reason; who paid whom, how much and when is recorded. A payment the bank
returned is paid again to the driver's current checked account, which may be
the same one. If the bank later reports the first
payment as paid after all, the existing paid-twice alert reports it and the
extra is recovered from later pay (D146). If the person who paid loses
Finance before the payment is sent, it is cancelled and can be paid again.
The owner confirmed on 3 December 2026 that one Finance person pays with no
second approver, that Pay needs no typed reason, and that paying again may go to
the same account (owner-todos A2–A4).

Paystack Transfers are funded from Terrax's Moniepoint account 8246017023,
Terrax Media Company Ltd (D165, REQ-327). How the balance is topped up is still
open ([REQ-025](requests.md)).

**Previous rule (ended 20 October 2026; retained history):** Drivers are paid by **automatic bank transfer** through an
approved provider (Q27; Paystack Transfers funded from OPay, client answers
item 8), **every day** (D43e). **Payouts are approved automatically** for clean
earnings only: no hold, flag or open dispute; a verified bank account that has
**already received a person-approved payment**; at most one full day's rate per
driver per day across campaigns. Everything else goes to an admin. There is
**no run limit**: the setting is at its maximum, so it never binds (D43f).
Admins can pause automatic payouts, get the alerts in the Finance section of
"Waiting for you", and reconcile daily (D39c, D40). The client calls the
person doing this the Finance Officer; in Cardvert it is any admin. Switching
automatic payouts on: [REQ-048](requests.md).

**Terrax pays Paystack's transfer fee** (D67, [REQ-053](requests.md)). Drivers
receive their full earnings. Cardvert neither computes nor stores nor displays
fees, and has no fee setting or fee-setup submission gate. Paystack's own
dashboard and statements show fees. Accepted work and the short-day calculation
remain unchanged. Requested hardening: [REQ-036](requests.md), [REQ-040](requests.md).

**History:**
- **2026-12-25** — Client and owner (D231, REQ-361, REQ-408): one bank transfer per driver a week, and no Retry. Before, the automatic run went out every day (D43e, D111), every pay entry was its own transfer (REQ-356), and Finance pressed Retry on a returned payment (D183). Built in `6920772b`.
- **2026-12-13** — Owner (D205, REQ-388): a queued payment never sent goes back to To pay when the driver's bank account is replaced, and the next Pay uses the new account. Previously a late payment went to the old account. Built in `e26b8cf3`.
- **2026-12-13** — Owner (D204, REQ-388): a payment stopped by a review flag, never sent, goes back to To pay and the rest of its Pay is still sent. Previously one flagged payment held back every unsent payment of the same Pay. Built in `e26b8cf3`.
- **2026-12-13** — Owner (D203, REQ-388): a payment Paystack reports as abandoned, blocked or rejected is a failed payment with Retry, on condition the owner confirms in test mode that these statuses are final. Previously such a payment showed as sending for ever with the pay reserved. Built in `e26b8cf3`.
- **2026-12-07** — Owner (REQ-356): Pay states what it sends. The pop-up says how many separate payments go out when that is not one per driver, and the result names the drivers paid, the total and the separate payments. Previously the result counted payments as if they were drivers' pay ("86 payments" for two drivers); only the chosen drivers were ever paid. One payment is still sent for each pay entry with cash left after money owed back; whether to send one per driver is asked in [REQ-361](requests.md). Built in `fa21fedc`.
- **2026-12-04** — Owner (D184, REQ-353): a payment the bank refuses stops instead of being re-sent every five minutes; unconfirmed payments are checked every hour; the bank's reason for a failure is stored and shown; overpayments stay refused with no credit. Before: a refused payment was retried without end, unconfirmed payments were checked only when Finance pressed "Check now", and Finance saw only "The bank returned it". Built in `c1d21c80`.
- **2026-12-03** — Client, via owner (REQ-346 round 3, D183): one-step Pay and Retry replace payment runs on staff screens. Previously one admin prepared, reserved, approved and sent a payment run in four actions, each with a typed reason (D112), and a returned payment could be sent again only to a different bank account. Built in `e7627c9e`.
- **2026-11-17** — Client, relayed by the owner (D165 / REQ-327): payouts are funded from the Moniepoint account. Previously from OPay (client answers item 8).
- **2026-11-04** - REQ-273/275: unavailable payment sending is hidden with saved/unsent guidance, and reserved closeout amounts have one truthful label. Built in `d98e72b9`. REQ-291 check-specific alert advice is Built in `57d3f94e`.
- **2026-11-03** — Delivery accepted on master. Built in `98a86547`; full CI passed on `1a6d563f`. See the [acceptance evidence](../issues/testing/req271-ci-acceptance-2026-11-03.md).
- **2026-10-05** — Client reversed the 1 Oct driver-deduction rule: Terrax bears the transfer fee and the driver receives full earnings, with no fee calculation, storage, display or setting in Cardvert (D67; REQ-053; owner W1-P brief; renumbered at merge from D59 on 6 Oct 2026). Locally verified on `w1/payouts`; evidence: `issues/testing/w1p-payouts-2026-10-05.md`. Built in `54662367`, with CI corrections in `f4261af4`; combined exact R branch CI and accepted master CI [38376171034](https://github.com/oluwasolaonigbinde/mobility/actions/runs/38376171034) pass. The owner's one-time Wave 1 D41 exception remains historical in REQ-053.
- **2026-10-27; clarified 2026-10-29** — Owner replaces D113's manual-adjustment-only/no-future-recovery rule with actual overpaid-cash recovery from the next payout(s), bounded by trip worth and final audited offsets (D146 / REQ-262). This is not a fee or fine. Built on integrate/req252-264 (`98a86547`); full CI and merge pending.
- **2026-08-14** — Automated bank transfers confirmed (Q27, D18). Every batch was prepared by one person and approved by a different person (maker-checker, architecture §16.3 / RM10).
- **2026-09-25** — Client chose automatic approval with no person approving each batch; Finance monitors and follows up (D39c). Built in `3b6b396` (REQ-003).
- **2026-09-28** — Owner added: the first payment to any new bank account goes to a person (D40b, security review). Built in `3b6b396`.
- **2026-09-30** — Owner: payout alerts go to every admin (as built), not named people (REQ-030).
- **2026-10-01** — Client chose daily payouts and no run limit (D43e–f, REQ-017, REQ-029).
- **2026-10-01** — Client: drivers bear Paystack's transfer fee (REQ-026; build REQ-053).

### Fraud holds and earnings release

**Locking (owner, 27–29 October 2026, D137 / REQ-252):** Per-campaign and
per-driver locks replace the system-wide fraud lock. An in-flight dispute reply
defers the driver's automatic payment to a later run; held pay never becomes
payable merely because a lock is busy. Built in `b62452ca` on master.

**Current rule:** D114 retains only pay-changing flags (speed/stationary/gap/replay/exclusion/failed spot), open to confirmed/dismissed. A speed flag is raised only from location points with reported accuracy of 75 m or better (D214). Never auto-release flagged pay. Uploads that arrive after their own trip is closed (sealed or finally judged) apply before day pay calculation, otherwise audit/drop; an upload a trip's open End record is still waiting for is never dropped this way (D201); corrections remain explicit. D117 fixes seven-day target. Owner-approved 20 October 2026, REQ-210–218; implemented locally. See the REQ-210 verification receipt; full CI and merge remain pending.

**Flags after a campaign closes (owner, 8 December 2026; REQ-366, D190):** A
trip flag on a cancelled or ended campaign stays in Compliance's review queue
and is decided like any other, because the trip's pay is held until it is.
Artwork, installation photos and campaign changes on such campaigns still
leave the queues (D182).

**Previous rule (ended 20 October 2026; retained history):** Earnings from flagged trips are held for admin review, with
reasons and a dispute path; thresholds are configurable (Q21). Clean earnings
become available for the next payout. Flagged earnings stay pending with a
seven-day review target and are never released automatically; unresolved cases
escalate after day seven (Q22).

**History:**
- **2026-12-13** — Owner (pre-production audit, D214 / REQ-390): a speed flag counts only segments whose two points report 75 m accuracy or better, the limit pay already uses. Previously any two points implying more than 198 km/h raised it, whatever their accuracy, so one coarse fix (a tunnel, an indoor start) held the trip's pay. Built in `c667f1ae`.
- **2026-12-08** — Owner (REQ-366, D190): trip flags on cancelled or ended campaigns stay queued and decidable. The 2 Dec rule (D182(k)) said they were not queued and a decision on them was refused; that was never built for trip flags and would have left their held pay undecided. Records only, nothing built.
- **2026-11-03** — Delivery accepted on master. Built in `b62452ca`; full CI passed on `1a6d563f`. See the [acceptance evidence](../issues/testing/req271-ci-acceptance-2026-11-03.md).
- **2026-10-20** — D117 supersedes operator provisioning and signed email receipts, using the client support number and fixed existing security values; REQ-216. The previous rule required a named approved operator and approval reference for live phone verification.
- **2026-10-27–29** — Owner replaces the global fraud reconciliation gate, which serialized unrelated work and caused page lock timeouts, with scoped campaign/driver authority (D137 / REQ-252). Built on integrate/req252-264 (`b62452ca`).
- **2026-10-07** — Owner Claude polish review clarifies the earnings presentation: Ready to pay, Waiting for review and Paid consistently, no repeated page-count summary and one short explanation (REQ-142); amount and payment authority are unchanged. Superseded by the later D65/D66 driver design: Paid with its date, Paying tonight, Being checked and On hold – contact support; the pay explanation lives only in Help. Built in `78ad5580`; the superseding master design is retained by `21239a6d`.
- **2026-07** — Hold-and-review adopted (D5); client confirmed 2026-08-14 (Q21, Q22, D18).

### Complaints and support

**Current rule:** D109 removes named staff assignment and its notification. Existing department handling, messages and cancellation requests stay. Owner-approved 20 October 2026, REQ-210–218; implemented locally. See the REQ-210 verification receipt; full CI and merge remain pending.

**Inbox (owner, 4 December 2026, after testing the preview on a phone; D185,
REQ-354):** Customer Service works from one Inbox with Complaints, Trip
disputes, Driver contact and Enquiries, the conversation beside the list. Each
website enquiry can be read in full (the whole message and how to reach the
person) without acting on it, and has two named buttons: Add as company (which
sends the login invite in the same step) and Close enquiry (with a reason). A
cancellation request shows there marked "With Operations" and Customer Service
can reply to it but not close it. There is still no reply-time target (REQ-021).

**Previous Inbox rule (3 December to 4 December 2026; D183, REQ-346 round 3):**
the Inbox had Complaints, Trip disputes and Driver contact; enquiries were a
tab of the Companies page, with the full message only inside Add company.

**Previous rule (ended 20 October 2026; retained history):** Drivers and advertisers raise complaints in the app, with a
category and an optional reference to one of their own campaigns, trips or
payouts; Customer Service answers in an inbox that also appears under
"Waiting for you" (D39d). Until the client decides: categories are a neutral
default (pay or payout, trip or tracking, campaign or job, billing or invoice,
account, other); no reply-time target; replies notify drivers in-app only;
advertiser complaints are visible to the whole company; complaint text is kept
on erasure requests unless staff decide otherwise.

**Still open:** [REQ-020](requests.md) categories, [REQ-021](requests.md) reply
target, [REQ-022](requests.md) driver email/WhatsApp, [REQ-023](requests.md)
company-wide visibility, [REQ-024](requests.md) erasure.

**History:**
- **2026-12-04** — Owner, 4 Dec 2026, after testing the preview on a phone (REQ-354, D185): enquiries move from the Companies page into the Inbox as a fourth tab, readable in full, with Add as company and Close enquiry as named buttons instead of a three-dots menu. Previously Companies held both companies and enquiries. Built in `4ffc0114`.
- **2026-12-03** — Client, via owner (REQ-346 round 3, D183): the Inbox replaces the separate complaints, disputes and contact pages, and cancellation requests are handed to Operations. Previously each had its own page and Customer Service could close a cancellation request without anyone deciding it. Built in `e7627c9e`.
- **2026-10-20** — D109 removes named complaint assignment; active staff handle the shared queue. Built locally in `c848e5c0` (REQ-211); final specialist reviews and merge pending.
- **2026-09-25** — Client asked for in-app complaints handled by Customer Service (D39d). Built in `7e39c66` (REQ-005).

### Notifications and contact

**Historical 7 Oct demo correction (D73, REQ-145; superseded 20 Oct by D117):** Nigerian-format synthetic driver phones; the owner’s +2347068369842 is the temporary local/preview Terrax destination. The PM’s real preview WhatsApp number is [REQ-143](requests.md). Live operator/wording gates remain.



**Current rule:** In-app notifications always; advertiser transactional email
on by default, which an advertiser company can switch off (D24); drivers are
contacted on WhatsApp by operations staff; automated SMS/WhatsApp after the
pilot (Q34). Support phone/WhatsApp 07074200080, run by Customer Service; the
developer drafts short messages for Terrax to approve (client answers item 15).
The notification panel is an unread inbox: Mark read removes that item and
Mark all read clears current unread items, including older pages. Read records
remain stored; notifications arriving afterward appear normally (D54, REQ-075).
Campaign notices name the campaign and offer Open only when the recipient can
currently access its campaign or driver assignment; inaccessible context stays
generic without a name or link (D71, REQ-139). A weekly or final report that
becomes ready sends one short "report ready" notice (D132, REQ-234).
Outside local and test runs, emails to made-up addresses (reserved domains such
as `.local` and `.example`) are never sent (D222, REQ-399).

For phone verification, only the signed-in driver sees a one-time code and
sends it by WhatsApp or SMS to the configured Terrax number. Customer Service
records the received code and sender number; Cardvert verifies the current
phone once, limits attempts and logs the staff action. No configured number
means no driver button. D117 (20 October, REQ-216) makes the client support
number 07074200080 the only phone setting, stored as +2347074200080 for WhatsApp;
operator-approved/name/reference switches are removed. Code expiry (10 minutes),
five code attempts, three requests per hour and the staff audit remain.

**20 October implementation checkpoint (REQ-216):** the 45 existing numeric
security/tracking/infrastructure limits are fixed at identical defaults; email
uses queued sends and bounded retries with sent/failed outcomes and no signed
receipts. Queue-only durable outbox recovery never sends mail. Advertiser opt-out
and active company/user/membership checks still run before dispatch. The fraud
review target is fixed at seven days and never auto-releases held pay. B5 focused
runtime verification and independent security checkpoint PASS (gpt-6.1-sol/high).
Built locally in `f85ffbb8`; final integrated delivery review and merge remain pending.

**History:**
- **2026-12-21** — Owner (D222, REQ-399): the preview's email moves to Postmark and stops writing to made-up demo addresses. Previously demo driver addresses were mailed and bounced. Built in `5dc3d112`.
- **2026-10-24** — Owner (D132, REQ-234): weekly and final reports send a report-ready notice. Previously reports appeared in the portal with no notice.
- **2026-10-20** — D117 supersedes operator provisioning and signed email receipts, using the client support number and fixed existing security values; REQ-216. The previous rule required a named approved operator and approval reference for live phone verification.
- **2026-10-07** — Owner Claude polish review requires sentence-case notification titles/body in the body font, retaining capitals for small labels (REQ-139); notification content and access checks are unchanged. Built in `78ad5580` and real integration `21239a6d`.
- **2026-10-07** — Owner W2-D brief replaces generic campaign notices with currently authorized campaign names and Open links (D71, REQ-139); immutable notification payloads and delivery channels remain. Built in `78ad5580` and real integration `21239a6d`.
- **2026-10-06** — The earlier Mark read investigation, accessible panel close/focus and simpler company-preference wording are integrated (REQ-073/074/076). Built in `c2ab2d9`; full CI, including the real preference-change browser case, passed. REQ-075 retains its separate unread-inbox walkthrough obligation.
- **2026-08-14** — Client confirmed channels (Q34, D18); **2026-08-24** owner decision on email preferences (D24).
- **2026-09-24** — Client supplied the support number (client answers items 14–15).
- **2026-10-07** — D70 replaces the earlier operator-send/driver-enter verification with driver-send/staff-record. The code is visible only to its driver; live wording and operator gates remain open. Built in `2e29b096` and `74cdb314`; integrated verification and accepted master CI [38376171034](https://github.com/oluwasolaonigbinde/mobility/actions/runs/38376171034) pass. Earlier local evidence: `issues/testing/w2c-renewals-phone-2026-10-07.md`.
- **2026-10-02** — Owner clarified that read notifications must disappear from the panel (D54, REQ-075), replacing its earlier history-list presentation. Built in `c2ab2d9`; the separate unread-inbox browser walkthrough remains open under REQ-075.

### Advertiser reporting and privacy

**QR scans and trip checks (client, 23 December 2026; D227 / REQ-407,
REQ-414):** Only staff see QR scan numbers, per artwork. Advertisers see how
many trips were checked and how many passed, on the performance card and in new
reports, never how trips are checked, why one did not pass or what drivers earn.
Checked counts every ended trip on a released day that has a passing trip.
Previously advertisers saw scan totals per artwork and only "Verified trips".
Built in `91b5b5ea`.

**Waiting for the client (23 December 2026; D224):** counting viewers by
Bluetooth or dash cam; the estimate stays ([REQ-419](requests.md)).

**Owner, 10 Nov 2026 - D160 / REQ-311:** Advertiser figures sum released closed Lagos-day cells. Closure requires the database clock at the next midnight, no active trip with last server batch receipt (or start) before that midnight, every ended trip finally incomplete or sealed with current-formula analytics computed at or after seal, and no open fraud flag on a trip that ended that day. A trip with a confirmed fraud flag is left out of every advertiser figure except trips checked (D227), so its day releases with the other cars' figures (D211). Every analytics status counts as final; payout status is ignored. Closed days with zero or at least three distinct cars release; the others are not_enough_cars, and unclosed days are not_ready. Only released days carry figures. Totals sum released days; any missing released-day views makes period views unavailable. Remove period/per-area distinct cars; Average cars per day is car-days divided by released days. Cars deployed remains assignment data. The single hidden-day note is Some days hidden.

Areas sum complete Monday-Sunday weeks fully inside the range, labelled Full weeks only. All seven days must be closed; trips from released days are partitioned by exact touched-area set including touched none, and each nonempty partition needs three distinct cars. Retention gaps withhold per week. Area figures are trips and estimated views only. No cross-output reservation state. Whole-day windows only; scheduling/re-runs wait for closure and final/cancelled windows end after the terminal Lagos day. Dots use five-minute clock buckets and three-decimal coordinates after clipping, retaining delay, freshness and park-hide.

**Owner, 13 Dec 2026 - D212 / REQ-390:** A report shows a picture of each artwork that fits the report's picture limits (20 MB and 20 megapixels per file, and the report's totals); larger artwork is listed as "<name> - picture too large to show here" with its Open artwork link. Artwork that is too large never stops a report. A report is still refused when a campaign has more than 64 artworks, when an artwork file no longer matches its stored size or checksum, or when an image cannot be read.

**Owner, 13 Dec 2026 - D213 / REQ-390:** Estimated views use the Nigeria-time hour of the trip's start for the night factor (formula `impressions_v2`). Trips already estimated are estimated again under the new version; issued report files keep their numbers. Pay does not use estimated views.

**History - 10 Nov 2026:** Supersedes D105/D107 threshold-only composition, amends D118 partial-today/cars and D124/D138/D145 dot precision. Threshold stays three. This is D56 technical differencing restoration only, conditional on verification; legal gates stay open. No frozen released cells. Old issued bytes retain numbers; queued reports at renderer upgrade may fail. Built in `9dc5c857`.

**History - 13 Dec 2026:** Owner (pre-production audit, D211 / REQ-390): only an open fraud flag hides a day; a confirmed flag leaves just that trip out of the figures, and a weekly or final report checks its days are ready under the same lock that freezes its figures. Previously any open or confirmed flag hid the day for ever, which also stopped every later weekly and final report of that campaign.

**History - 13 Dec 2026:** Owner (pre-production audit, D213 / REQ-390): the night factor of estimated views takes the trip's start hour in Nigeria time. Previously it took the UTC hour (`impressions_v1`), so a trip starting 05:00 to 05:59 Nigeria time counted as night and one starting 21:00 to 21:59 as evening.

**History - 13 Dec 2026:** Owner (pre-production audit, D212 / REQ-390): artwork too large to preview is listed without its picture and the report is still made. Previously one image over 20 MB or 20 megapixels, or artwork over the report's totals (32 MB of files, 40 megapixels), stopped the report, and a scheduled report retried every five minutes, holding up every later weekly and final report.

**20 October pilot additions (D121–124 / REQ-222–225):** Campaign assets show
the current thumbnail, upload date, approval status and rejection reason,
Upload/Replace and See it on a car. Once printed or running, replacement asks
Terrax through existing support; it never swaps the fitted design. Each artwork
may have one validated https website URL with a downloadable QR through a
rate-limited Cardvert short redirect. Count scans per day, for staff only (D227), without retaining IP,
user agent or other personal scan data. **Current campaign performance (Owner, 9 Nov 2026; D159 / REQ-310):** Home has Running campaigns, Cars on the road, Campaign budget and Campaign performance. Performance shows estimated views, distance driven and live cars, with a per-day estimated-views line chart and Daily figures text alternative. Owner screenshot correction, 9 Nov 2026: rounded horizontal gridlines, a dot and date for every day, and the window label in a heading pill; both running Marula demo campaigns must show varied daily results, believable weekly changes (roughly -15% to +35%) and live cars without changing seeded money. Fetch fourteen complete Nigeria days ending yesterday (or the campaign's last day), clamp to the campaign start and use released days only. Sum the latest up-to-seven days; compare only a full valid prior seven with positive sum. Before the first complete day show No results yet. Every fallback, including suppressed/not-ready daily figures, failed loads and cancellation, shows dashes for views and distance, with no total, arrow or chart. The portal does not request whole-campaign totals for these cards. Keep Last 7 days for suppressed/not-ready windows and campaigns with fewer than seven complete days; finished campaigns use Final 7 days, cancelled campaigns use Cancelled, and No results yet remains unchanged. Cars on the road is unchanged. Reporting and live demo trips use dedicated drivers without assignment rule bindings, so worker sweeps and auto-end cannot create pay, invoices or payouts. Home excludes fallback campaigns and shows a dash if none qualifies or campaign loading fails; percent uses the same included set and requires every campaign's valid comparison. QR scans are for staff only (D227). The card also shows trips checked and passed. No CTR, website visits or ROI. A campaign's own page shows the card once it has started (running, paused or finished); before that and after a cancellation it is left out instead of showing dashes (REQ-429, 27 December 2026).

**History - 2026-11-10:** REQ-310 performance is Built in `0fe8cf9d`. Owner chose a local commit with no push; full CI has not run (owner-directed D41 departure).

**History — 2026-11-09, Owner, 9 Nov 2026:** D159 supersedes D123's chart and positive QR clauses. Previous rule: Home/campaign performance shows estimated
views (labelled), cars, a seven-day distance/cars chart and QR scans when positive;
no CTR, website visits or pilot ROI.

**Live map — current rule (owner, 30 October 2026, D144/D145 / REQ-265):** Hide
a car's dot once its delayed (15-minute-old) position has stayed within 200 m
for 30 minutes; show it again when it moves. Only pings with reported accuracy
≤75 m count as movement. Stops under 30 minutes never disappear. The audit
policy is `delayed_in_area_live_dots_v3`. Known limitation: ending and restarting
a trip while parked restarts the clock. Trip tracking and pay are unaffected. Anonymous
in-area dots, exclusions, ≥15-minute delay, ≤30-minute point freshness, campaign
filtering only, no identities/stable IDs/trails, and "on the road" wording remain.
This replaces D138's always-visible live-trip rule after privacy review found
that a car parked at home could keep uploading and stay visible indefinitely.
Built in `7b048586` on master.
D138 / REQ-258's stopped-or-moving dot change is Built in `e9e990c7` on master.
Coverage history remains on the existing map. Privacy and
security review required; no claim of real-use approval. These individual delayed
dots have no three-car minimum, as confirmed by the owner via orchestrator.

**Previous rule (ended 10 Nov 2026):** D118: weekly/final campaign reports with staff Re-run; issued files immutable and old downloads retained (D71). Advertisers choose period and one/all own campaigns, CSV/PDF with charts: dates, three-car areas, cars, verified distance/driving days/trips/time, labelled estimated views, creative previews and status. Measured and estimated sections visibly distinct. No money/budget/CTR/ROI. Fixed estimates; Finished derives from date. D115 removes audience recommendations. Owner-approved 20 October 2026, REQ-210–218; implemented locally. See the REQ-210 verification receipt; full CI and merge remain pending.
When a weekly or final report is ready, the company's active login gets one short notice, in-app and by email unless the company switched email off. It links to the campaign's reports, which need sign-in, and carries no figures, attachment or driver details. Re-runs send no repeat; custom reports send none (D132, REQ-234).

**Previous rule (ended 20 October 2026; retained history):** The standard report is a **Campaign Performance Analysis**:
verified operations, clearly labelled estimated exposure and target-area
coverage. Pilot outputs have no CTR, website visits beyond QR scans, or ROI
(D123, replacing the earlier conditional ROI rule). Advertisers do not see
driver names or profiles.
New CSV/PDF issuances say "Not enough data" for unavailable totals. Existing
issued reports, stored snapshots, bytes and integrity hashes retain their original
wording; the export snapshot version changes for new issuances (D71, REQ-141).
New export v3 freezes governed linked-source follow-up recommendations from the
same issued measurement, with area/time context, uncertainty and disclosure.
Unavailable/stale/suppressed recommendations release no targets (D86, REQ-175).
Under D90/D91 (REQ-188/189), every campaign shows distance, completed trips,
Nigeria driving days and estimated views, including small campaigns. An area
row needs at least three cars; that is the only area rule, and showing areas
never blocks the dashboard, summaries, trips, maps or audience exports (D105).
Three distinct cars is the whole rule for aggregate results, including heatmap and
audience cells: there are no extra trip, day or largest-contributor conditions,
so a three-car campaign shows its areas from its first day (D107, REQ-208).
D124's individual delayed, in-area live dots have no three-car minimum, as
explicitly confirmed by the owner via orchestrator on 20 October.
Reports are prepared weekly and at campaign end; staff can re-run them. New v4
exports freeze the same coarse totals and three-car areas, retaining governed optional
recommendations; D123 excludes ROI from pilot output.

**Still open:** [REQ-018](requests.md) — confirm no driver identity in reports.

**History:**
- **2026-11-04** - REQ-280: safe campaign/date report filenames on downloads are Built in `d98e72b9`. REQ-295 advertiser driver-pay removal is Built in `10e006fb`; staff/internal funding authority remains unchanged.
- **2026-11-03** — Delivery accepted on master. Built in `7b048586`, `e9e990c7`; full CI passed on `1a6d563f`. See the [acceptance evidence](../issues/testing/req271-ci-acceptance-2026-11-03.md).
- **2026-10-24** — Owner (D132, REQ-234): weekly and final reports send a short report-ready notice with a link. Previously there was no notice.
- **2026-10-27–29** — Owner includes stopped cars on live trips and changes the wording to "on the road" (D138 / REQ-258). D124 previously filtered out zero-speed points and said "driving". Anonymous, delayed, fresh in-area evidence and no trails remain. Built on integrate/req252-264 (`e9e990c7`).
- **2026-10-30** — Owner replaces "if a car is live, then the dots should always show" (D138) with hiding after 30 minutes without movement and showing again on movement (D144 / REQ-265). Short traffic stops remain visible, with no trip/pay change. The REQ-258/264 privacy review found an uploading car parked at home could otherwise stay visible indefinitely. Implementation is in progress on `fix/req265-parked-dot`.
- **2026-10-30 (clarification)** — Owner specifies the delayed-position rule: within 200 m for 30 minutes, with only pings of accuracy ≤75 m counting as movement; stops under 30 minutes never disappear (D145 / REQ-265). The earlier D144 wording did not specify distance or accuracy. Audit policy becomes `delayed_in_area_live_dots_v3`; ending/restarting while parked restarts the clock, a known limitation. Implementation remains in progress.
- **2026-10-20** — Client pilot feedback (D123) replaces the earlier conditional ROI rule: ROI was allowed only with advertiser conversion/revenue inputs and an approved method (D20c/Q12/Q30); the pilot now has no CTR, website visits beyond QR scans, or ROI. D124 separately approves individual delayed in-area dots with no three-car minimum, without changing aggregate area rules.
- **2026-10-20** — Owner-approved pre-push fix (REQ-208): three distinct cars now governs every result (D107). Previously areas and map cells also needed several trips, more than one day and no car above a share of the total, so a three-car, one-day campaign showed no areas despite D105.
- **2026-10-19** — Owner decision: area results need only three cars (D105, REQ-197). Previously areas also needed "safe composition with other released detail", which hid areas in common cases and, once a report showed areas, made the advertiser dashboard and other results unavailable. The owner keeps rules simple until the client or legal sets real privacy requirements.
- **2026-10-18** — D90/D91 / REQ-188/189 replace the blanket campaign-total floor with coarse totals for all campaigns and protected three-car areas, plus weekly/final automatic reports and a staff rerun. Earlier reports required manual preparation and small campaigns could have no totals.
- **2026-10-07** — Owner W2-D brief replaces "Omitted - insufficient frozen evidence" in new export snapshots only; old issuance content and verification remain unchanged (D71, REQ-141). Built in `78ad5580` and real integration `21239a6d`.
- **2026-10-14** — D86/REQ-175 completes linked-source context in newly frozen CSV/PDF reports; earlier exports contained exposure score/ranked zones alone. Exact-run fake-storage publication/download, denial/tamper and historical-byte checks pass; privacy review and full batch CI passed. Built in `9bd21ecb` and `dfa5f1c3`.
- **2026-08-14** — Client confirmed the report shape and ROI rule (Q12, Q30, D18, D20).
- **2026-09-24** — Client's answer mentioned "admin officer & driver profile and the car", which conflicts with the privacy boundary; asked to clarify (client answers item 5).

### Retargeting and ad platforms

**Waiting for the client (23 December 2026; D224):** he asked for
online adverts to phones that were near a car. The removed feature stays
removed until he confirms ([REQ-420](requests.md)).

**Current rule:** D115 removes pilot retargeting/audience export, sources/links, screens, services, job, ad adapter, audience privacy cells and ROI mode. Owner approved removal 20 October; Git retains old code. Reports work without recommendations. Owner-approved 20 October 2026, REQ-214; implemented locally with the B2 privacy checkpoint PASS. Issued files retain their exact bytes and authorized downloads. Final integrated review and merge pending.

**Previous rule (ended 20 October 2026; retained history):** Retargeting uses anonymised exposure segments, controlled
export and optional Meta/Google targeting by area, time and context — never
person-level audiences (Q11, D20a). **Off for the pilot**; Meta Business and
Google Ads accounts are to be created in Terrax's name later (client answers
item 18).
Development planning materializes current issued measurements and active links
through a retry-safe monitored sweep with durable fair catch-up. Screens show
governed area/cell, Nigeria-time hours, rationale, uncertainty, provenance and
disclosure without fingerprints; superseded/stale authority is withheld (D86,
REQ-174–176). Live activation remains off under the existing account/legal gates.
Advertisers reach this feature inside each campaign as “Reach these people
again”, rather than a main-menu Retargeting page (D96/REQ-183). Links and
mutations stay within the selected campaign; saved audiences remain company-wide.

**History:**
- **2026-07** — Retargeting entered the MVP (D6); shape confirmed 2026-08-14 (Q11, D18, D20).
- **2026-10-18** — Owner accepts audit D6: move the advanced feature inside the campaign and use plain wording (D96/REQ-183). The previous top-level page combined links for every company campaign. The local view omits company-wide audience deactivation; provider and privacy gates are unchanged.
- **2026-10-14** — D86/REQ-174/176 fixes the missing normal segment producer and host-timezone-dependent planning instants. The earlier ready screen showed ranks/dates without usable area/time context. Unseeded worker, fairness/reissue and midnight tests pass; privacy review and full batch CI passed. Built in `9bd21ecb` (current-head test correction `7e9f18d8`).
- **2026-09-24** — Client: off for the pilot (client answers item 18).

### Pilot shape, permits and launch

**7 Oct demo correction (D73, REQ-125):** Seeded campaigns, routes, zones and GPS use real Abuja areas and consistent geometry.



**Current rule:** Abuja; 10 vehicles; 5 paying advertisers; 3 months (Q30).
Terrax Media owns permit confirmation, and no pilot campaign launches until
permit evidence is recorded and approved (D19). The developer supports early
operations while training Terrax's operations team (Q33).

**Still open:** [REQ-032](requests.md) — permit references, legal pack, pilot
drivers, vehicles and advertisers.

**History:**
- **2026-08-14** — Client confirmed pilot shape, permits ownership and operations (Q30, Q33, D18, D19).
- **2026-09-24** — Client: AMAC permit and APCON approval in progress; installer Kromatiks Ltd (client answers item 19).

### Hosting, accounts and providers

**Current rule:** Terrax owns the cloud accounts and domain, with developer
access (Q32). Hosting, database and file storage on **Hetzner**; email from
**Postmark** (support@terraxmedia.com); **ClamAV** file checking; domain
**terraxmedia.com** (D44, client answers items 9–16). The street map is our own
**Nigeria-only copy**, hosted on our server and drawn with MapLibre, with no
account, key or outside map service. Outside Nigeria the map is blank. It is
rebuilt automatically each month from OpenStreetMap data, and the OpenFreeMap,
OpenMapTiles and OpenStreetMap credit stays on the map (D180, REQ-349). Bank and
NIN encryption keys stay in Cardvert's own key ring, because Hetzner has no
key-management service (D44).
Every process explicitly selects its environment. Outside local/test operation,
email transport verifies the server certificate and hostname; diagnostics remain
useful without Sentry while excluding personal scan data (D133, REQ-239/240).
Website error reports hold the error, where in our code it happened and the
release, and nothing about the visitor. Reporting is off until a Sentry address is
set; switching it on in browsers would let Sentry's servers see visitors' internet
addresses, so that is decided first (D223, REQ-395).
Database work has fixed statement, lock and idle-transaction bounds and bounded
API/worker pools (D134, REQ-242). Replica changes require recalculating the
connection budget; the measured pilot fixtures do not qualify production load.
Existing worker recovery redelivers only proven transient transaction aborts
(`40P01`/`40001`) after rollback and session release, under the existing attempt
ceiling; sanitized driver error codes keep failure diagnosis private.

**Preview host:** the client preview runs only on the Hetzner server at
https://terraxmedia.com. The interim Contabo preview was retired on 2 Dec 2026
(REQ-351): its Cardvert addresses redirect to terraxmedia.com, and it still
serves the homepage mock-ups until the client picks one.

**Still open:** [REQ-050](requests.md) Postmark account (the Hetzner account and the preview server at 23.88.42.94, running since 19 Nov 2026, exist; the street map needs no account);
[REQ-032](requests.md) residency and legal prerequisites. (REQ-033 and REQ-043 closed 7 Dec 2026: terraxmedia.com has served the Hetzner preview since 30 Nov 2026.)

**History:**
- **2026-12-02** — Owner retired the Contabo preview; terraxmedia.com on Hetzner is the only preview (REQ-351). Previously the client preview also ran on the owner's Contabo VPS at https://213-199-54-25.sslip.io (REQ-329). Done on the server only; no repo commit.
- **2026-12-02** — Owner chose a Nigeria-only copy of the map hosted on our own server ("i agree with you, the nigeriaon only copy map is it sth that cant be done now?"), so Cardvert relies on no outside map service; outside Nigeria the map is blank (D180, REQ-349). Previously the map was the free OpenFreeMap style, with viewers' browsers fetching OpenFreeMap's tiles directly (D178). Built in `b0e67bb2`.
- **2026-11-27** — Owner switched the map back to OpenFreeMap ("maptiler p looks expensive", then "Yes go ahead , let's do the openfreemap thing"); MapTiler's free plan is non-commercial and Flex costs $30 a month (D178, REQ-344). Previously the map was MapTiler with a site-restricted key (D174). Built in `0802ce40`.
- **2026-11-20** — Owner switched the map to MapTiler ("lets set up maptiler next") and supplied the MapTiler account (D174, REQ-338). Previously the map was the free OpenFreeMap style, which needed no account or key (D170). Built in `aea85d2d`.
- **2026-11-19** — Owner chose the free OpenFreeMap street map ("Yes, free map", 18 Nov) and approved replacing MapTiler everywhere (D170, REQ-335). Previously maps were to come from MapTiler, which needs an account and a restricted key (D44).
- **2026-11-18** — Preview deployed on the shared Contabo VPS from master `9485d03d` with capped memory. Release-template faults it found are logged as REQ-330, Built in `e7b027de`. Built on the server only; no repo commit.
- **2026-11-17** — Owner: preview on the owner's Contabo VPS until a Hetzner CX33 is available (REQ-329). Previously there was no hosted preview, and Hetzner had no account access.
- **2026-11-04** - REQ-286: process findings and preview prerequisites are recorded in the host/seed amendments Built in `d98e72b9` and specialist trace/corrections Built in `10e006fb`. REQ-287 explicitly opted-in staging seeding is Built in `d98e72b9`. REQ-283 remains a host-only TODO; this records no trusted-IP deployment verification.
- **2026-10-25** — Owner-approved recovery hardening (D133, REQ-239/240): every process must explicitly identify its environment, and nonlocal email transport verifies the server certificate and hostname. Useful bounded diagnostics remain available without an error-tracking account; scan personal data stays excluded. Earlier startup silently selected local mode, SMTP had no explicit verifying context, and local exception diagnostics were absent or unsafe. Implementation/verification is in progress; no external delivery or deployment is authorized.
- **2026-10-26** — Recovery source Built in `72a0f084` (including the preceding integrated commits); exact-head run40309956920 passes all runtime/static/browser/audit jobs, including real HTTPS revocation outage and bounded database recovery. Strict same-artifact D33 refresh/admission passes under D135; independent receipt/final review and master promotion are separate pending gates in the recovery record. No deployment, external delivery or production-load qualification is claimed.
- **2026-10-26, delivery closure** — Built in `72a0f084`, with receipt/policy `2282d892`, merged without squashing at `55122b9b`. Independent specialist, receipt/equivalence and final medium reviews PASS; [full master CI40332705585](https://github.com/oluwasolaonigbinde/mobility/actions/runs/40332705585) passes all12 jobs. External prerequisites and launch queue remain unchanged.
- **2026-10-26** — Within the accepted D133/D134 recovery scope, real PostgreSQL abort/rollback proof qualifies only trusted deadlock/serialization error codes for bounded same-job redelivery. Existing attempt limits, sweep schedule and financial authority are unchanged. Diagnostic codes and bounded caller frames replace unreadable database-wrapper-only failures without exposing SQL, values or messages; historical R59 error classification remains unproven until instrumented execution.
- **2026-10-25** — D134/REQ-242 records parent-confirmed fixed database budgets after the real PostgreSQL capacity/default and representative pilot-workload probe. Earlier processes inherited unbounded PostgreSQL timers and library pool settings. D117, existing worker execution limit and external gates remain unchanged; final verification is pending.
- **2026-08-14** — Client confirmed ownership (Q32, D18).
- **2026-09-24** — Client approved ClamAV, Postmark, Mapbox ("short run", Google Maps later) and terraxmedia.com, and left hosting, storage and region to the developer's recommendation (client answers items 9–16). The recommendation was Render with AWS storage and encryption.
- **2026-09-29** — Deployment templates for Render, AWS and Mapbox written, with every secret blank and nothing applied (REQ-010). Built in `0b53eab`.
- **2026-09-30** — Owner chose Hetzner instead of Render and AWS, and MapTiler instead of Mapbox (D44). The Render, AWS and Mapbox templates are superseded (REQ-049).
- **2026-10-05** — Owner authorized W1B replacement templates using the existing Compose/Caddy release, Hetzner Object Storage and MapTiler, plus private ClamAV and configurable API workers (REQ-049/117). Templates only; secrets and regions remain unset, with residency under REQ-032. Built in `308f04a8` and `81de2f54`, with MapTiler preflight correction in `7f374c39`; consolidated integration review and accepted master CI [38376171034](https://github.com/oluwasolaonigbinde/mobility/actions/runs/38376171034) pass. Templates only; no provider action or deployment is claimed.
- **2026-12-24** — Website error monitoring moved to Sentry 11, which collects visitor data unless told not to; reports are now built from a fixed list of fields (D223, REQ-395). Previously one Sentry setting limited what was sent. Built in `67b2666f` and `031d69cb`.

### Legal, privacy and retention

**Current rule:** D110 removes unrequested DSR workflow/no-op disclosure purge; staff handle requests manually pending legal rules. Company isolation, audited access and three-car rule stay. D119 fixes KYC retention at six months (client item 17, owner confirmed 20 October), so purge runs. The six months run from the day a submission was rejected or its approval really ended, never from upload; files a current approval or another record still uses are kept, and every queued deletion is checked again just before it runs (D215). Owner-approved 20 October 2026, REQ-210–218; implemented locally. See the REQ-210 verification receipt; full CI and merge remain pending.

**Previous rule (ended 20 October 2026; retained history):** Built GPS, ID collection, results and reports are accessible during development without legal approval switches; tenant isolation, aggregation limits and query recording remain, and legal/privacy plus overlap/differencing protections must be restored before real users (D56, REQ-072/089). For driver-application and vehicle-document review, the View click is the staff acknowledgment; each read keeps its application or vehicle purpose-scoped audit and one-minute/leave-page hiding, and NIN has its separate reveal (D58, REQ-105). Complete canonical UUID whole tokens are never phone numbers in any audit field or free text; phones beside them, broken/partial UUIDs and sensitive fields retain redaction (D61, REQ-111, superseding D60).

**Still open:** [REQ-031](requests.md) lawyer's name, [REQ-032](requests.md) legal pack.

**History:**
- **2026-12-13** — Owner (pre-production audit, D215 / REQ-391): the six-month KYC retention period runs from rejection or the approval's real end date. Previously it ran from upload, so a car approved for twelve months lost its documents the morning after its approval lapsed, and anything rejected more than six months after upload lost its files at once. Built in `760d8ddb`.
- **2026-10-20** — D110 replaces the in-app DSR workflow with manual staff handling and removes the no-op history purge. D119 fixes terminal KYC retention at six calendar months with current-reference protection and deletion evidence. Built locally in `c848e5c0` (REQ-211/218); final privacy review and merge pending. The legal pack remains open.
- **2026-10-05 (superseding decision)** — Owner replaced D60's field-specific exception with one whole-token UUID phone-classification rule after a payout audit approver ID was scrubbed. Real phones and sensitive fields remain redacted; privacy/security and money review are required (D61, REQ-111). Built in `1f91b8a`.
- **2026-10-05** — Owner approved exact whole-field stored-file review UUID preservation after phone redaction was shown to corrupt valid review evidence. No broader UUID exemption or phone disclosure is permitted (D60, REQ-109). Built in `69655e2`; replaced by `1f91b8a` under D61.
- **2026-10-04 (vehicle extension)** — Owner extended D58/REQ-105 to driver-page vehicle documents. The earlier separate vehicle purpose/need confirmation ended; each View keeps the existing vehicle-review purpose/reason and individual audit, minute/leave hiding and record isolation. Commit is approved after verification and review. Built in `6eb5ab9`.
- **2026-10-04** — Owner made each driver-application View click the review acknowledgment instead of a separate need checkbox (D58, REQ-105), preserving individual audit and hiding. The prior checkbox control ended for this staff surface; other privacy and launch controls remain. Built in `6eb5ab9`.
- **2026-10-02** — Owner replaced the prior rule gating GPS, documents, reports and retargeting until legal approval with D56 development access and seed-only client-input substitutes; actual legal/retention answers remain open. Built in `5fdf6ec`; complete preview seed states in `6879c95` (REQ-072/089).
- **2026-08-14** — Client confirmed the approval owner (Q31, D18).
- **2026-09-24** — Legal pack in progress; 6-month file retention requested (client answers items 11, 17).

### File uploads

**Current rule:** Limits per purpose: identity documents 10 MB, vehicle photos
20 MB, installation photos 20 MB, artwork 25 MB. File types and sizes follow the
developer's recommendation; files are virus-checked (client answers item 12).
Apply and renewal uploads resume each exact file independently after transport
or scan-poll failure, retaining confirmed siblings and current context fences.
Progress stays in form memory; only owned clean files may be submitted (D87,
REQ-177).

**Still open:** [REQ-038](requests.md) — client confirmation of these limits.

**History:**
- **Before 2026-09-26** — One shared 25 MB limit.
- **2026-10-14** — D87/REQ-177 replaces all-or-nothing browser upload retries with per-file resumable intent/confirmation/scan progress for Apply and renewals. The earlier flow recreated intents after a late failure and discarded successful siblings. Focused retry/fencing checks pass; privacy/security review and full batch CI passed. Built in `13171ea6`.
- **2026-09-24** — Client accepted the developer's recommendation; limits set per purpose and told to the client for information. Built in `7a9ceb0` (REQ-001).

### Sign-in security and availability

**Current rule:** Failed logins may temporarily block an account or IP address;
a rise in failures across the whole platform alerts Terrax instead of locking
everyone out. Redis failure still blocks sign-in safely. Password work runs
outside the API event loop with a four-thread limit per process; same-email
PostgreSQL login attempts queue consistently for known and unknown accounts.
The API image defaults to two configurable workers (D45).
**Account status and links (Owner, 13 Nov 2026; D162–D163 / REQ-315–316):**
- Only active users of any role can sign in or keep using a session. The website treats an inactive account's existing session as signed out, so the sign-in form remains available (D245, REQ-438).
- Staff-created drivers start active.
- Password-reset and driver account-setup links carry their one-time token after `#`, like invite and application links.
- Drivers' assignment screens receive no staff notes or staff IDs.
- Advertisers' review history, change requests and quote requests carry no staff IDs (owner, 12 Dec 2026; D199 / REQ-380).
- The anonymous application-status-by-reference page no longer exists.
- Website driver applications are limited per visitor (owner, 13 Dec 2026; D216 / REQ-391).

**History:**
- **2026-12-31** — A browser with an old session for an inactive account can reach sign-in (D245, REQ-438). Built in `9d858b5e`.
- **2026-12-13** — Owner (pre-production audit, D216 / REQ-391): the ten-an-hour limit on website driver applications, link requests and bank checks counts each visitor's address. Previously every website visitor shared one count, so ten form posts an hour from anyone closed website sign-up for everyone. The three-an-hour limit per email and the sign-in limits are unchanged. Built in `760d8ddb`.
- **2026-12-13** — Owner (pre-production audit, D162 / REQ-385): drivers' installation-photo history now follows D162. Previously a photo set that staff submitted for a driver showed the driver the staff user id, the staff device id and the set's notes data; drivers now receive none of these, and staff reads are unchanged. No screen showed them. Built in `9ee5a4ec`.
- **2026-12-12** — Owner (pre-production audit, D199 / REQ-380): advertiser responses no longer carry staff user ids. Previously an advertiser's campaign and artwork review history named the staff login that approved or rejected, its change requests named the staff reviewer, and a quote request recorded by staff named that staff login. No screen showed them. Built in `56c0d491`.
- **2026-11-13** — Owner, 13 Nov 2026 (D162–D163 / REQ-315–316, audit findings 4, 5, 8, 9, 10, N5, N9, N10). Previously only admins needed active status, so invited drivers with a password could work. Reset and account-setup tokens travelled in the query string. A public reference URL returned the masked NIN. Drivers received staff assignment notes and metadata. BFF path ids and error-banner text were passed through unchecked. Built in `a16ec79a` (REQ-315), `3de1959f` and `7363e7d0` (REQ-316).
- **Before Lane 1 integration** — The global login-failure bucket could block all sign-ins, and password work ran on the request event loop.
- **2026-10-01** — Owner requested integration of Lane 1's availability and password-work controls, preserving automatic-payout account protection (D45, REQ-054). Built in `bf2d92c`; CI repairs in `f172ab3` and `e498147`.

### CI dependency security

**31 December 2026 (REQ-439):** The frontend audit passes with the patched YAML parser and Redocly dependency. Built in `1d08c241`.

**Current rule:** CI fails on every high or critical dependency advisory except exactly the high-severity picomatch advisory GHSA-fc5q-39xc-vjpf, and only where every affected installed package is reached solely through the lint, test or build tooling paths observed on 18 Nov 2026 (the eslint-config-next lint tree, the vite/vitest test tree, and Sentry's build-time Rollup plugin), until 2026-12-18T00:00:00Z (D168, REQ-332). Reason: no picomatch release fixes it, and none of those tools runs in the app users load. A critical rating, any other high advisory, or any other path fails, and so do malformed reports and audit errors; lower-severity advisories never fail this check. It does not change application behaviour or authorise deployment.

The Python audit fails on every advisory except exactly the moderate Pillow
advisory GHSA-rr9w-vmjp-9cg9, until 2027-01-22T00:00:00Z (D225, REQ-423).
Reason: no Pillow release fixes it, and Cardvert never uses the affected
feature, ImageMath.

GitHub CI pins every Python setup location, including composite actions, to
exactly 3.12.14 (owner instruction 2026-10-08, REQ-134). Exact shard and
aggregate runtime provenance and all coverage gates remain unchanged.

CI runs on pull requests and on pushes to `master` only, and a branch is merged
only after its pull request's full CI passes. Backend tests run in ten groups.
Dependabot opens security-fix pull requests only (including major-version
fixes), with no routine version updates (D169, REQ-333). Reason: fewer and
faster CI runs at no cost; security fixes still arrive automatically and every
other check is unchanged.

**History:**
- **2026-10-08** — Owner required the exact 3.12.14 pin after the combined run
  produced Python 3.12.14 and 3.12.15 shard manifests. Previously selectors used
  floating 3.12; the existing mismatch refusal correctly blocked aggregation.
  REQ-134 records this delivery-only correction; no production runtime change. Built in `526acddd`; exact runtime provenance and full CI pass.
- **Before 2026-10-05** — The frontend audit rejected every high or critical advisory without exceptions.
- **2026-10-05** — Owner approved this one expiring advisory exception while finishing REQ-106, preserving all other high/critical checks and prohibiting npm's forced lint-package downgrade (D59, REQ-107). Built in `69655e2`.
- **2026-11-18** — Owner approved a 30-day exception for the unfixed picomatch advisory on lint, test and build tools ("the ci check yes go aheaad"; D168, REQ-332). Previously CI allowed only the D59 braces exception, which expired on 5 Nov 2026; it is now removed.
- **2026-11-18** — Owner approved faster CI ("yes yes, dependabot im neevr paying for anything so its a temporrary fix but sure why not ig"; D169, REQ-333). Previously CI ran on every branch push as well as on pull requests (REQ-108), in six backend groups, and Dependabot also opened weekly version updates. Built in `77b64c31`; PR #43 full CI passed and merged as `42405779`.
- **2026-11-18** — Owner approved merging Dependabot's first security fixes ("the security prs, sure"; REQ-334); the rule is unchanged and the D168 check still passes. Built in `008395ff`; PR #45 full CI passed and merged as `79f21de2`.
- **2026-12-24** — Owner approved an exception for one unfixed Pillow advisory until 22 January 2027 ("Yes"; D225, REQ-423). Previously the Python audit allowed none. Built in `800f3ec0`. Patched vite and parse5 for two new website advisories (REQ-401) Built in `b248c3c5`.

### Money and privacy verification

**Current rule:** D81 adds separate 85% branch-coverage floors for the money
and privacy modules. Existing changed-code and backend/frontend/global gates
remain. D33 refreshes require independent review and strict whole-delivery
measurement with artifact hashes, runtime, candidate, inventory and exact
nonregression proof. D135/REQ-248 permits a final coverage-receipt-only commit
plus necessary delivery/policy record docs to reuse completed CI from
the exact measured source candidate: every noncoverage job passes, and any sole
stale-receipt inventory/policy guard failure is separately replaced by strict
same-artifact D33 qualification and independent receipt review. The raw CI
coverage failure remains recorded as failed, not relabelled green. Reuse also
requires independent proof that runtime,
source, dependencies, tests, build, workflows, instrumentation, coverage policy
and eligible inventory are unchanged. Any such change requires fresh full CI.
Final consolidated review PASS, non-squash merge and post-merge master green
remain mandatory. Receipt-only automatic CI is informational after equivalence
is proved. The shared bank picker remains one implementation under D78.

**History:**
- **2026-11-04** - REQ-303 CI repairs are Built in `8eff5c0f`; REQ-304 deterministic coverage-margin tests are Built in `311bcfc0`. Runs `41802748289` and `41811417478` both failed; the latter failed only the stale-receipt guard after every noncoverage job passed. Strict same-artifact D33 qualification, refresh and admission now pass for measured candidate `311bcfc0` and whole-delivery base `1d8f8ab8`. Receipt/final review, push/merge and post-merge master CI remain separate gates; no current master-CI acceptance is claimed.
- **2026-10-13, completed 14 October** - Owner approved Waves 3/4 and the two-run D33/D41 sequence. The earlier policy had no separate 85% money/privacy floor. Built in `115fc505`, with independently reviewed receipt `40e39f4c` and full green verification [38539599622](https://github.com/oluwasolaonigbinde/mobility/actions/runs/38539599622). Whole-range qualification includes REQ-158/159; shared bank picker retained. Non-squash merge `4bbb689d`. Structural refinement Built in `30eadf27`; progress archive/process trim and hosting-scope verification Built in `0b0be762`.

- **2026-10-14** — Final in-house behavior verification Built in `4f41e895` (REQ-171–177), with independently reviewed D33 receipt Built in `8e509f7f` and full green verification [38571889225](https://github.com/oluwasolaonigbinde/mobility/actions/runs/38571889225). All implementing commits reached GitHub master without squashing at `8e509f7f`. Historical request tidy-up Built in `e2655df1` (REQ-178). R3 PASS (gpt-6.1-sol high, review thread mcp:9ccfc0c9), no findings; the owner supplied the verdict covering `4f41e895` and `8e509f7f`. Closure remains on local master only; the owner prohibits further pushes until more work is ready.

- **2026-10-25** — Owner explicitly removed the mandatory second pre-merge full run for independently proven receipt-only final commits (D135/REQ-248). Previously the current rule required measurement, receipt and a second full green verification run. The exception retains all coverage proof, source-change CI, independent/final review and post-merge master verification; it changes no product or external gate. Implementation is pending with the final recovery receipt.
- **2026-10-26, delivery closure** — D135 Built in `2282d892`; strict whole-range receipt, independent retirement/source-equivalence and final medium reviews PASS. Non-squash master `55122b9b` passes full run40332705585, including the coverage-policy job. No extra pre-merge full run was required solely for the independently qualified receipt.

### Demo and staging external-input placeholders

**Current rule:** Use realistic seed-backed content for missing external inputs
in demo/staging, without sample badges, and list every placeholder, location,
real replacement input and waiting request in `docs/demo-data.md` (D46,
REQ-059). D56 removes legal display/collection switches for development while retaining real provider, money, tenant and aggregation protections.
Owner, 27–29 October 2026 (D141 / REQ-263), explicitly allows synthetic issuer
profiles to issue local, test and staging invoices, without a `TEST-` prefix or
test label. Rehearsal and production still require verified D42/Q28 facts.
Built in `3abcc85b` on master.
Never substitute real accepted legal/consent text, real verified invoice or
payment bank details, or pay/payout values. Missing features are built from
seed-backed functionality or omitted; no hard-coded fake UI or nonworking
buttons. The owner expects the registered demo inputs to be replaced before
launch; replacement is a launch checklist task, with no additional runtime
blocker authorized by that clarification.

**History:**
- **2026-11-04** - REQ-284/285: seed campaigns/offers/evidence leave a useful testing window, and the seed retains a bounded handful of payout samples rather than bulk unsendable automatic instructions. Built in `d98e72b9`.
- **2026-11-03** — Delivery accepted on master. Built in `3abcc85b`; full CI passed on `1a6d563f`. See the [acceptance evidence](../issues/testing/req271-ci-acceptance-2026-11-03.md).
- **2026-10-06** — Reviewed complete preview seed states, fictional-company ownership, chronology, active-driver-only earnings, synthetic contacts, exports and report histories are integrated (REQ-072/090–103). Built in `6879c95`; preserved thresholds, immutable reruns and seed-only values are verified. Historical preview reseeding does not authorize or claim a new application deployment.
- **2026-10-27–29** — Owner replaces the test-only synthetic issuance exception with local/test/staging issuance (D141 / REQ-263), retaining real-input replacement and production/rehearsal fail-closed authority. Built on integrate/req252-264 (`3abcc85b`).
- **2026-10-01** — The earlier L2-1 preview proposed labelled demo cards. The owner's authoritative design section 11 superseded it with realistic registered external-input placeholders (D46, REQ-059).
- **2026-10-01** — Owner clarified that demo inputs will be replaced before launch and questioned a new code gate. Keep the replacement checklist and existing fail-closed checks; no new backend gate is approved.

### Admin portal

**Money page (owner, 27–29 October 2026, REQ-257; ended 3 December 2026,
replaced by the Finance workspace below, D183):** Five tabs: Payment runs
(default), Ready to pay, Automatic, Invoices and Corrections. Payment runs use a
compact table; secondary actions sit behind More. Built in `6d4d6a95` on master.

**Staff portal structure (client, via owner, 30 November and 2 December
2026, REQ-346, D181):** `/admin` is the Super Admin Overview. Each department
has a workspace whose home lists its waiting work: `/admin/operations`,
`/admin/compliance`, `/admin/finance` and `/admin/customer-service`.
Administration (`/admin/administration`) is one menu item with three tabs:
Staff, Activity and System; it is Super Admin's. A person with several
departments switches workspace from the menu; a person with one department
sees no switcher. Any staff member may open an existing record page to read
it; an action they don't own is refused with "This belongs to <department>".
Overview figures come from stored data with stated definitions (active
campaigns, cars that drove today, cash received and paid this month, owed by
advertisers, earned but not yet paid to drivers, waiting work by department,
items needing attention, campaign and driver pipelines); a figure that can't be read shows
"Unavailable", never 0. There are no targets except the seven-day
suspicious-trip review (D117), and cash received and paid are never shown as a
difference or as profit. Every stage keeps the 2 December design conditions:
the least on-screen wording, fewer menu items and pages, only real stored
stages in any progress display, and cross-department flows tested end to end.
The staff look follows that approved design, amending D126.

**Compliance and Operations workspaces (client, via owner, 2 December 2026,
REQ-346 round 2, D182; menus as amended by D188, REQ-359):** Compliance has
Reviews, one queue of driver, car, artwork, installation and trip reviews, plus
Drivers and Cars, the pages it already works in. A review shows the
evidence beside the decision, with one Approve; "Ask for changes" sends the
item back with the reason, and a final rejection is a separate, rarer action.
One Show opens the evidence files and logs each read. Operations has Dashboard,
Campaigns, Drivers and Cars. Driver stages are Applied, Approved, Available,
On a job, Suspended and Not approved. The driver and campaign pages are shared
by every department, each showing the viewer's own main action. A count is a
link only where a list shows exactly that set.

**Finance and Customer Service workspaces (client, via owner, 3 December
2026, REQ-346 round 3, D183; Funding tab D188, REQ-359):** Finance has
Dashboard, Advertiser payments (Quotations, Invoices, Funding, Received,
Refunds) and Driver payouts (To pay, Paid,
Problems, Corrections, Bank checks, with the automatic switch in the header).
Customer Service has Inbox (Complaints, Trip disputes, Driver contact,
Enquiries) and Companies. Staff screens say Companies, not Advertisers
(`/admin/companies`). The campaign page's Money tab is the one place for
advertiser money actions. The money owed, invoices and payment flows are
unchanged. The Money page's five tabs, payment runs, the draft invoice step and
the separate enquiry, complaint and advertiser pages are removed.

**Companies and the company page (owner, 4 December 2026, after testing the
preview on a phone; D185, REQ-354; list and status words D188, REQ-359):**
Companies is one table with a search (company, contact or login), a Status
filter (Needs an invite and each status word) and a sort (name, newest, most
active campaigns); for staff who manage companies, a company with no login and
no usable invite has its own Send invite (or Send invite again, only once the
invite has expired) button in its row. On a phone each company is one tappable row. The list and the company page
show one status word, the company's own state first: Suspended, Disabled, then
its login's (Active, Invite sent, Invite expired, Invite needed). The company
page shows the invite's valid-until date once and named buttons (Edit details,
and the invite button only when none is valid) instead of the three-dots menu; More remains
only where a page has three or more other actions. Until its login has ever
worked, and while it has no campaign, money owed or conversation, a company
page shows only its details and invite: Campaigns, Money, Messages and
Activity appear after that. Every pop-up has an X in its top corner that
closes it without acting. On a phone, form fields are at least 16px so the
iPhone does not zoom in, and staff pages use smaller titles, larger row text
and even spacing.

Previous Customer Service rule (3 December to 4 December 2026, D183): Companies
had two tabs (Companies, Enquiries) and a Login filter, company logins waiting
for an invite showed under an "Invite expired" filter, and the company page
showed Overview, Campaigns, Money, Messages and Activity for every company,
with its actions under a three-dots menu.

**Figures, menus and lists (owner, 7 December 2026; REQ-359, D188):** Each
kind of waiting work belongs to one menu item; a menu number is the sum of its
kinds and a department number the sum of its menu items. Cars on jobs and cars
that drove today count only jobs on a campaign running now (Active, not paused,
not past its end date); offers waiting leave out ended and cancelled campaigns;
a company's active campaigns are its running ones; a trip flag open seven days
is late (D117) and Reviews can show only late trips. A figure opens the records
it counts where one list shows exactly that set, and stays plain where none
does: Owed by advertisers counts naira invoices, so it opens the owing invoices
in naira; Companies' menu number opens the companies that need an invite; a
number that cannot be read opens nothing. An invoice's total in the list is
its amount after credit and debit notes. Failed driver payments are not
retried automatically: a returned transfer waits for a person's Retry; a
refused transfer is itself never sent again, an unknown outcome is checked
under its original reference, and pay still eligible can be sent as a new
payment (D183, D184); automating it is an open question
(REQ-364).

**Staff lists as plain tables (owner, 9 December 2026; REQ-368, D191):** A
status is a column and one Status dropdown, never a row of tabs. Tabs only
separate different kinds of record. Drivers is one table. Campaigns has two
tabs, Campaigns and To decide. Cars has four tabs (Cars, Tracking, Jobs to
start, Offers), and the Cars table's Status dropdown includes Approval ends in
14 days, Approval expired and Inactive 7 days. Reviews and the Inbox are each
one table with a Type column and dropdown; the Inbox with no type chosen lists
everything waiting on Customer Service, oldest first, and a complaint opens on
its own with a back link. On every table the action is the last column, headed
Action. Column names say what the cell holds. Payments and the Payouts tabs
stay tabs. The Cars and Inbox layouts here are amended by the next paragraph.

**Screens that read plainly (owner, 10 December 2026; REQ-369, D192):** Every
screen is judged by one question: what would someone seeing it for the first
time think? A status states a fact and never repeats the button beside it. One
idea has one word everywhere. A page holds only what its name says. A list
shows the event's date, not a count of days. The Inbox uses Open, Waiting and
Closed on every row, one Status dropdown for every type, the day received and
one action, View (on a phone the row itself opens the item, D240); conversations with drivers and companies are called Messages. Cars is only the list of cars; an active car whose approval
has ended shows Approval expired. A job is one car on one campaign: offers,
jobs to start, running jobs, cars not driving for seven days or more and jobs
whose car approval expired are one Jobs page under Operations, and Tracking is
its own Operations menu item. Staff remove a car from a campaign with Remove
from campaign. The seven-day flag stays (Q20, D109) and reads Not driving 7+
days. The shared words are listed in D192.

**Owner's choices of 11 December 2026 (REQ-371 to REQ-374, D193, D194):** The
Finance Dashboard keeps its four figures and shows one table, Waiting for
Finance, with one line per kind of waiting work that opens that kind's list.
The advertiser's Map and Areas tabs are one Map tab. Help is on the driver
app's tab bar. Recalculate a trip is on the driver's Trips tab, not in
Administration. A driver contact task shows the full phone number to staff
who may record the call, while the task may still be called; everyone else
sees the masked number. Cars on a paused campaign are not counted or listed
as Not driving 7+ days.

**What a record offers, and going back (owner, 7 December 2026; REQ-358, D187):** A record's state decides which actions and choices staff are offered, and the server refuses the same cases: a pay correction only for a campaign with calculated trip pay, on a past or current day with such a trip; Offer a job only lists campaigns and artwork an offer can be made with, and no offer is accepted on a campaign paused by its budget; Move to To pay only while automatic payouts are paused; Approve funding only once the full price is paid (D239); Add car and Restore car not for a driver who applied; Reject change also while a change waits for funding; staff logins appear in search and the user list only for Super Admin; one invoice status everywhere, with a Cancelled filter that matches it; and a job on a paused campaign reads "Campaign paused". Every record, review and form page has one Back link to the page the person came from in that tab, as they left it; the trail lives only in the browser tab and is cleared at sign-out, and with none Back opens a page the person may open. The header shows the Nigeria date and time, every item of a menu has an icon or none does, the Overview's departments show their waiting kinds without a total or age, Administration's number opens System, and the words named in the review are made consistent (Approved, Mark followed up, Problem confirmed, Suspicious trip, Last change, Super Admin).

**Current rule:** The authoritative 1 October design governs named search,
driver/campaign/company hubs and section drawers (D48, REQ-058); its
eight-item menu, Work queue home and Settings area are replaced by the
structure above (D181). The latest owner review applies development replacement policy:
remove obsolete admin routes and redirects, and update current callers to the
canonical hubs/work lists (D51, REQ-067). Administration's Staff tab lists Terrax
staff only and hides the two automatic accounts. Driver and advertiser logins
live with their own records; campaign Pay terms belong on the campaign hub.
One advertiser login per company remains the current scope (D47). On a Compliance review one Show opens the documents and the NIN and bank details the decision needs; each read is still logged individually, with no separate need checkbox (D58, REQ-105, D182). The one-minute and leave-page hiding and current-record resets remain. Existing server decisions still govern activation, funding, pay and report issuance.

Staff no longer resume an operational pause: nothing in the product ever created one, so the action is removed (D182). A budget pause is restarted by Finance (D181). Staff list totals, oldest-first paging and row names are approved to bound badges, work lists and Trip checks (D55, REQ-077/078/083/085).

Staff add a driver on `/admin/drivers/new`, which starts an application for
that person (D182, replacing D62's driver login form); company logins are
added from Companies (Add company, D183) and staff logins use Administration. D51 removed the
shared `/admin/users/new` page.

The owner explicitly
authorized starting L2-1b on the incomplete expedited A checkpoint (REQ-064);
A acceptance remains open; the owner authorized the two source commits while tracked acceptance gaps remain. The four specified read additions, the
company-list move and phone search are approved. Staff in-person-check paging,
actual trip dates/campaign names on the pay list, and the held-pay/recorded-route
staff reads are separately approved (REQ-066, REQ-068, REQ-069; D53).
The route read logs each staff view before returning coordinates and permits
no advertiser sharing or caching; held pay reads existing pending ledger facts
without changing releases or decisions. Other additional reads remain
subject to the owner's decision. REQ-062 records the open pay-summary and
campaign-area gap. A data-read failure must never appear as a confirmed empty
list, completed check or zero balance.

**History:**
- **2026-12-27** — Owner (REQ-429, D240): the staff screens say only what is needed. Phone Inbox rows open the item themselves and lose their View button, a driver's bank details must be shown before they can be marked as checked, a country is picked from a list, Fleets are a tab beside Drivers, and normal states such as Active are plain words. Previously every Inbox row had View, the bank check could be marked without showing the account, and a country was typed as a code.
- **2026-12-11** — Owner (REQ-371 to REQ-374, D193, D194), choosing among the open recommendations: the Finance Dashboard's two mixed lists become one table by kind; the advertiser's Map and Areas tabs merge; Help joins the driver app's tab bar; Recalculate a trip moves to the driver's Trips tab; a driver contact task shows the full number to staff who may record the call (previously masked for everyone); cars on a paused campaign leave the Not driving count (previously counted). Built in `1a0868a1`.
- **2026-12-10** — Owner (REQ-369, D192): screens must read plainly to a first-time reader. The Inbox uses Open, Waiting and Closed with one View action; Cars lists only cars; Jobs and Tracking become their own Operations pages; one word per idea across staff, advertiser and driver screens; lists show dates instead of days waiting. Previously the Inbox used different status and button words per type, and Cars held Tracking, Jobs to start and Offers as tabs. Built in `72eb43ac`, `d9dfe210` and `34d8f4f8`.
- **2026-12-09** — Owner (REQ-368, D191): staff lists become plain tables. Status is a column and a Status dropdown; Reviews and the Inbox are each one table with a Type dropdown; the action column is last. Previously Drivers, Campaigns, Cars, Reviews and the Inbox split their lists across rows of tabs. Built in `b5fcd6f5`.
- **2026-12-07** — Owner (REQ-359, D188), second staff portal review, targeted improvements: one numbers rule for menus and departments and one running-job rule for cars on jobs; most figures open the records they count (Owed by advertisers the owing invoices in naira, Companies' menu number the companies needing an invite); Operations' Today becomes Dashboard with a To do table; Compliance gains Drivers and Cars; Advertiser payments gains a Funding tab and Received becomes a plain list; Driver payouts' Problems is one page that says why Retry is not offered; Companies becomes one table with a status word, a Status filter and a sort; Reviews gains a Late filter for trips; the invoice list and System alerts become tables; "owed to drivers" reads "earned, not yet paid". Previously Compliance had only Reviews, funding work sat under Invoices, Companies listed "Needs an invite" above a plain directory with the words "Invited, not signed in yet" and "No login yet", and a department's number on the Overview could differ from its menu's numbers (Customer Service counted invites the Inbox's number left out). Automatic retry of failed payments is not built (REQ-364). Built in `15e750b4`, `0b49715c`, with review corrections in `48d63f3e`.
- **2026-12-07** — Owner (REQ-358, D187), second staff portal review, definite fixes: actions and pickers are offered only for records they can apply to, with the server enforcing the same rule; Back returns to the page the person came from; the header shows date and time, Sign out has an icon, the Overview's departments lose Waiting and Oldest, Administration's number opens System, and misleading or repeated words are renamed. Previously pickers listed records the server refused (or greyed them with wrong words), some buttons were offered where the server always refused, every Back link went to one fixed list, and an offer on a campaign paused by its budget was accepted. Built in `af24a55e`, `c0eb8e68`, with review corrections in `1da10c4d` and `36dc6ee0`.
- **2026-12-07** — Owner (REQ-357): a page-by-page guide to the staff portal as built, [staff-portal-guide.md](staff-portal-guide.md), explains every page, figure, status and action, the rules behind them, the journeys across departments, the answers to the owner's review questions and the known gaps. It changes with the portal: a change to a staff page updates the guide in the same pull request. No client rule changed. Built in `d620cf78`.
- **2026-12-05** — Owner, 5 Dec 2026 (REQ-355), finishing the phone work REQ-354 left open: every staff department reads on a phone as two-line rows with names that open the record, named buttons for up to two actions, the department named above each page title, and the Customer Service Inbox shows who wrote, the topic and two lines of the message. Presentation and wording only; no rule, money or access change. Built in `4e814277`, `6abe89e5`.
- **2026-12-04** — Owner, 4 Dec 2026, after testing the preview on a phone (REQ-354, D185): enquiries move to the Inbox, Companies becomes a directory with "Needs an invite" first, the company page shows one status and named buttons and hides empty tabs before the first sign-in, every pop-up gets a Close (X) button, and phone type and spacing are tidied. Previously Companies held enquiries and a Login filter, the company page used a three-dots menu, and pop-ups closed only from Cancel or Escape. Built in `4ffc0114`.
- **2026-12-03** — Client, via owner (REQ-346 round 3, D183): the Finance and Customer Service workspaces replace the Money page (REQ-257), the payment-run screens, the billing page, and the separate advertiser, enquiry, complaint and dispute pages. Previously Finance worked from five Money tabs built around payment runs, and Customer Service from four separate pages. Company logins are added from Companies; `/admin/advertisers/new` is removed. Built in `e7627c9e`.
- **2026-12-02** — Client, via owner (REQ-346 round 2, D182): the Compliance and Operations workspaces replace the Applicants, Trip checks and separate decision pages, and the operational Resume is removed. One Show replaces a View click per document and a separate Show NIN (D58). Previously staff Resume was permitted only for a recorded operational pause classified on the server, with budget-related and unknown pauses refused (D55, REQ-081); the driver review asked for separate decisions on separate pages. Built in `fe9fc1e3`.
- **2026-12-02** — Client, via owner (REQ-346, D181): the Overview, four department workspaces and Administration replace the eight-item menu, the Work queue home (D50) and the Settings area; `/admin/settings` is removed. The staff side drops D126's plain-white, no-page-rewrites limit for the design approved on 2 Dec. Previously staff logins lived under Settings and the home was the Work queue, grouped by department sections. Round 1 (the shell, Overview and Administration) Built in `f4d63d9e`.
- **2026-11-03** — Delivery accepted on master. Built in `6d4d6a95`; full CI passed on `1a6d563f`. See the [acceptance evidence](../issues/testing/req271-ci-acceptance-2026-11-03.md).
- **2026-10-06** — The development replacement rule (REQ-056) Built in `c2ab2d9`. Work queue naming Built in `39eb49c` and `009947c` (REQ-065); physical-check paging and suspicious-trip route/held-pay reads Built in `009947c` (REQ-066/069). The bounded-read, Trip checks, checklist, Pay terms, Resume, copy, grouped-pay, title and Applicants follow-up Built in `046e0dd` (REQ-077–085). Full CI and D33/D41 coverage verification passed; broader design gaps remain open.
- **2026-10-27–29** — Owner replaces the stacked Payouts tab (automatic payouts, runs and ready-to-pay list together) with five Money tabs and compact payment runs (REQ-257). Built on integrate/req252-264 (`6d4d6a95`).

- **2026-10-05 (superseding decision)** — Owner replaced D60's field-specific exception with one whole-token UUID phone-classification rule after a payout audit approver ID was scrubbed. Real phones and sensitive fields remain redacted; privacy/security and money review are required (D61, REQ-111). Built in `1f91b8a`.
- **2026-10-05** — Owner approved exact whole-field stored-file review UUID preservation after phone redaction was shown to corrupt valid review evidence. No broader UUID exemption or phone disclosure is permitted (D60, REQ-109). Built in `69655e2`; replaced by `1f91b8a` under D61.
- **2026-10-04 (vehicle extension)** — Owner extended D58/REQ-105 to car documents on the driver page and authorized the verified integrated commit. Vehicle View replaces its separate purpose/need confirmation, with existing `kyc_review` + `vehicle_approval:<submission_id>` read auditing and minute/leave hiding. Vehicle approval decisions remain unchanged. Built in `6eb5ab9`.
- **2026-10-05** — Owner restored the existing fixed-role driver login form on `/admin/drivers/new` after D51's removal of `/admin/users/new` left no staff browser entry point. Company/staff provisioning stays in its own canonical area, and driver self-registration remains Apply (D62, REQ-112). Built in `1f91b8a`.
- **2026-10-04** — Owner replaced the separately confirmed document need checkbox with direct audited View for driver-application review (D58, REQ-105). The earlier 3 October polish retained that checkbox under the existing audited-control rule. Timed hiding, record isolation, purpose and the separate NIN action remain. Local implementation verified by `issues/testing/client-polish-2026-10-04.md`; the original person/bank review passed independent reviews. The owner then extended direct View to vehicle documents and approved the integrated commit, Extension verification, consolidated minimal-change review and implemented privacy/security review PASS. Built in `6eb5ab9`.

- **2026-10-02** — Owner confirmed guarded staff Resume and bounded read options (D55); local implementation and verification completed. Built in `046e0dd`; full CI and coverage verification passed on 2026-10-06.
- **2026-10-02** — Owner approved the two staff reads for suspicious-trip
  recorded routes and actual held pay (D53, REQ-069). Built in `009947c`.
- **2026-10-02** — Earlier explicit old-URL preservation ended: the owner
  requires removal of obsolete route pages and redirects under the development
  policy, plus glossary/failure/performance fixes (D51, REQ-067). Read-only
  physical-check paging and trip-date/campaign-name details were approved
  separately (REQ-066, REQ-068). The owner will perform the browser walkthrough.
- **2026-10-02** — The owner renamed the task home/menu Work queue (D50, REQ-065) and explicitly authorized starting the next batch while A gaps remain tracked (REQ-064).
- **2026-10-02** — Deadline exception: target approximately 70% changed-code coverage locally for L2-1a, document unfinished requirements and proceed to the next batch (D49, REQ-063). Existing correctness/access checks and normal CI policy remain.
- **2026-10-01** — The owner replaced the earlier menu/page preview with the authoritative admin design and its two-batch order (D48, REQ-058).
- **2026-10-01** — The owner moved company search to the first batch, kept one company login and required demo inputs to be replaced before launch through the documented checklist (D47).
- **2026-10-01** — Phone-number matching in the existing driver search was separately approved (REQ-061).

- **2026-10-02** — Core admin source Built in `39eb49c` (L2-1a expedited checkpoint); A-only build, 283 tests and source review passed. Full design acceptance and CI/D33 remain open; B source is delivered separately.

Combined Wave 1 merge: payout architecture entry renumbered at merge from lane v1.125 to v1.126 because W1-B retains v1.125. Both original lane approvals remain historical; D67/D68 and request identifiers are unchanged.

### 7 October renewal correction history

Before D72, renewal required the complete identity/bank or vehicle capture and displayed filenames (D69). The owner replaced that presentation and complete-input requirement with partial renewal in REQ-144. D73 replaces UK demonstration phone fixtures and Lagos seed geography with Nigerian-format fixtures and Abuja geography. Built in `74cdb314`; [historical correction verification](../issues/testing/w2c-claude-renewals-correction-2026-10-07.md), final integrated review and accepted master CI [38376171034](https://github.com/oluwasolaonigbinde/mobility/actions/runs/38376171034) pass. Screenshots are historical; live operator, wording and preview-destination gates remain separate.

- **2026-10-13** — Reviewed Wave 1 and 2 integration Built in `21239a6d`, with renewal/expiry and MapTiler corrections in `7f374c39`; canonical receipt in `3a9f8b64` and one-time parent correction in `e1716154`, deterministic privacy-test fixture in `1217e4a1`, and payout recovery lock repair in `31997a67`. Exact R branch CI 38334710143, final repair branch CI [38369572447](https://github.com/oluwasolaonigbinde/mobility/actions/runs/38369572447) and accepted master CI [38376171034](https://github.com/oluwasolaonigbinde/mobility/actions/runs/38376171034) pass. Delivery requests close in the register; external launch prerequisites remain open.

### Feedback button (test versions)

**Current rule:** On a test version where it is switched on, every page shows a
small **Feedback** button. Anyone can send a note about the page they are on,
optionally marking a spot on a screenshot of the screen. Every note is listed on
one review page, `/feedback`, which opens straight from its URL with no password
or login; from there notes can be marked resolved, reopened and exported as a
CSV. Anyone with that URL can read them, so it stays on test versions only. No
email is sent for a new note. It is off by default and refused in production;
how long notes are kept is not decided yet (D172, D173, REQ-336).

**History:**
- **2026-11-19** — Owner removed the review password: "let it have no password,
  the url should open up the feedback" (D173, REQ-336). Previously `/feedback`
  was unlocked by a project password and staff logins could not see the notes
  (D172). Built in `3c981a01`.
- **2026-11-19** — Owner asked for Green Flag's feedback button on Cardvert, on
  the preview "asap", with one page to read every note (D172, REQ-336).
  Previously there was no in-app feedback. Built in `3c981a01`.

## Scheduled operational monitoring

**Current rule (D82 / REQ-164):** Scheduled jobs publish Cron status, and a
five-minute health sweep notifies Finance through the existing active-admin
alert surface. Money/evidence authority is unchanged. Alerts are deduplicated
per check and UTC date; Finance resolves them manually. GPS monitoring keeps
only one-hour aggregate minute counters. The runbook defines the thresholds.

**History:**
- **2026-10-14:** Implements the owner's approved Waves 3/4 operational scope.
  Built in `0b0be762`, with durable privacy-safe counter-failure handling in
  `44ded5ea`. Specialist reviews and full verification `38539599622` pass.
  Earlier jobs exposed logs/errors and partition alarms without a consolidated
  health sweep.

### Preview specialist corrections - 3 November 2026 (REQ-295 / D152)
Advertiser APIs omit driver-pay figures, including report totals and the commercial cap. Staff reads retain them. Review emails retain a plain continuation link if application access expires or is replaced. Funding, ownership and payment authority remain unchanged. Earlier preview wording kept API fields pending privacy review; REQ-295 replaces that rule after the review confirmed disclosure.

- **2026-11-03 — REQ-296:** Controller walkthrough corrections use readable quotation/report dates, print the invoice alone with payment details together, and use map in the drawing empty state. Newly rendered reports use v3; historical issued artifacts are unchanged.

**History:**
- **2026-11-04** - REQ-295 specialist corrections and REQ-296 walkthrough dates, invoice printing, report layout and map copy are Built in `10e006fb`; historical issued artifacts remain unchanged.

### Final preview corrections — 3 November 2026 (REQ-297 / D155)
Sign-in resumes the page someone was on, with its filters, in the signed-in role's own area after any required password change. Health alerts distinguish no tracking work from missing or broken telemetry, and disconnected email from delivery failures or policy refusals. Seed-created emails cannot be delivered, including report-ready notices. Previously an empty GPS window raised an outage and sign-in always went home. Runtime email-dependent flows remain unchanged pending the owner. Presentation fixes follow the controller's screenshot review; F18/F19 require a larger valid evidence/seed correction and are reported without altering money or trip records.

**History:**
- **2026-11-04** - REQ-297 final screenshot/navigation/health corrections are Built in `b46c14e0`; the controller disposition leaving truthful F18/F19 seed data unchanged is Built in `6d9f412b`.

### Email-off preview and recheck corrections — 3 November 2026 (REQ-298 / D156)
The server refuses new driver applications, renewed application links, password resets and staff sign-in invitations while its email adapter is disabled. Replies use fixed text; password reset does not disclose whether an account exists and creates no token or mail. Staff can still create a company and see that its invite was not sent; reviews and saved public enquiries keep working. Connecting email restores the existing behavior without a setting change. Source: controller judgement under the owner's 3 Nov 2026 mandate, reported to the owner, reverts itself once email is connected. This supersedes the earlier decision to leave runtime email entry points unchanged pending the owner.

Empty location counters alone become an outage only for a trip started at least five minutes before the checked window ends. Missing Redis or incomplete counters still alert. Earlier D155 treated a newly started tracked trip as sufficient evidence. F18/F19 are left as they are by controller judgement, seed data is truthful; this closes those two REQ-297 items.
REQ-299 / D157 — 3 November 2026: pending car reviews exclude current terminal evidence revisions. Expired/rejected car evidence requires a fresh submission; the staff form and car details show that state. Immutable decisions and work eligibility remain authoritative. Source: controller recheck additions. Earlier pending work status was also used as review readiness, causing an impossible repeat approval.

REQ-301 / D158 - 4 November 2026: generic car activation and Restore check the highest-version evidence under the existing work-eligibility lock. Current, unexpired approved evidence is required, with matching car details and a current approval decision. REQ-302 keeps staff instructions in staff actions and directs drivers to Profile or Terrax Media; fresh Profile submission is available when approval is no longer current. No-submission staff cars retain active creation and generic approval; approved-evidence staff cars retain Restore. Public-applicant activation still uses the existing evidence review. The Cars control uses the same evidence distinction; trip eligibility and funding authority are unchanged. Source: controller browser-review correction.

**History:**
- **2026-11-04** - REQ-298 email-off entry-point refusals, five-minute GPS alert grace and recheck fixes are Built in `6d9f412b`. This records implementation, not email connection, deployment or hosted/device approval.
