# REQ-346 — Departmental staff workspaces and Super Admin: audit and proposal

30 November 2026. Approved by the owner on 30 November with the decisions in
section 8. The build starts once the owner settles the design direction from
three proposed screens.

"Staff portal" below means everything under `/admin`, which the client calls
Super Admin. The benchmark for look and feel is read as the advertiser portal
(Home, campaign pages, Campaigns list).

## 1. Audit: what exists today

### 1.1 Roles and permissions

- Three roles only: `admin`, `advertiser`, `driver` (`app/models/user.py`,
  database check `ck_users_role`).
- Every staff login is the same `admin`. There are no departments, permissions
  or scopes anywhere in the code. The demo data has a login per department
  (Finance, Customer Service, Compliance, Operations, CEO), but all five can do
  everything.
- One gate protects all 147 staff API routes (`AdminUserDependency`), and about
  70 service functions repeat the check inside the transaction
  (`require_active_admin`). The frontend has one check, `requireRole("admin")`.
- The role is read from the database on every request, so an access change
  takes effect on the next click. Creating a staff login asks for the actor's
  password. A staff member can't suspend or re-role their own login (D171).
- Two automatic accounts (automatic payouts, automatic reports) are disabled
  `admin` users whose identity is checked on every run. Renaming or splitting
  the `admin` role would stop automatic payouts.
- Departments exist only as five filters on the Work queue home page
  (Operations, Compliance, Finance, Customer Service, Admin), a decision
  recorded as D38(e): "sections of the work queue, not separate logins".
- One person may do a whole chain today, by recorded decision: driver documents
  and bank check (D29), preparing and approving a payout or correction (D112),
  recording and approving credit (D166).
- Every staff notice (complaints, payout alerts, budget alerts, health alerts)
  goes to every active staff member.
- The activity log records who acted but not their department, and every staff
  member can read all of it, including who revealed a NIN or bank number.

### 1.2 What the staff portal does (by screen)

Sidebar: Work queue, Drivers, Campaigns, Advertisers, Trip checks, Money,
Support, Settings. Enquiries and the trip recalculation tool are not in any
menu.

| Screen | What is on it |
| --- | --- |
| Work queue | Five department boxes, each a list of up to five oldest items from 16 sources. Counts only; no totals, trends, ages or targets. |
| Driver page | One long page with eight sections: details, identity and bank documents (NIN and bank reveal, bank check, approve/reject), car documents, cars, phone check, job offers, trips and pay (with recalculation), reviews, activity. About 13 data reads per load. |
| Campaign page | One long page with nine sections and three drawers: campaign, artwork and change approval; installation photos; job offers and activation; pay terms; ten money actions (quotation, transfer, invoice, correction, reversal, refund, funding approval, production start); cancellation; reports. |
| Trip checks | Suspicious trips (confirm or clear, which keeps or releases held pay), in-person checks, replies to driver disputes. |
| Money | Payment runs, Ready to pay, Automatic payouts and alerts, Invoices, Pay corrections. |
| Support | Complaints inbox (including campaign cancellation), phone verification, driver contact tasks. |
| Advertisers, Enquiries | Company list and page (details, login invite, suspend a login), new website enquiries and conversion to a company. |
| Settings | Staff logins, activity log, trip recalculation. |

### 1.3 Where it falls short

- **Mixed jobs.** The driver page serves four departments at once and the
  campaign page three. Money mixes driver payouts with advertiser invoices.
- **Boxes inside boxes.** Lists are stacks of bordered boxes with no column
  headings; status is plain text; actions are small underlined links. The KPI
  tile and both chart components in the shared kit are used nowhere.
- **No real dashboard.** No page shows a total, an amount, a trend or how long
  the oldest item has waited.
- **Thin states.** One loading skeleton for every page; no staff error page; no
  empty-state design; ten billing actions give no success message; approving a
  payment run, issuing an invoice, recording a refund and deciding a
  suspicious trip have no confirmation step.
- **Search and filters** are missing on Trip checks, Support, payment runs,
  corrections and invoices. There are no date filters anywhere.
- **Leftovers.** Dead routes and files, links that work by accident, three
  different ways of calling the server.

### 1.4 What the client has already said about duties

From the 24–25 September answers: Compliance approves installation photos;
Finance does refunds and monitors, reconciles and follows up payouts; Customer
Service handles complaints, the support line and payout "issues"; only Admin
may raise a budget or restart a paused campaign; Operations runs day-to-day
work. The client has never said who approves drivers, documents, cars,
campaigns or artwork, who reviews suspicious trips, who matches cars, or who
cancels campaigns. Those assignments below are our recommendation.

## 2. Proposed structure

### 2.1 Departments

Four departments and Super Admin: the client's own five, with "Admin" becoming
Super Admin. No other roles are proposed. A separate Sales role, and logins for
the installer or inspector the client once mentioned, would each be a role with
too little work of its own.

| Workspace | Responsibility in one line |
| --- | --- |
| Operations | Get drivers and cars onto campaigns and keep campaigns delivering. |
| Compliance | Verify people, cars, adverts, installations and trips. |
| Finance | Money in from advertisers and money out to drivers. |
| Customer Service | Talk to advertisers and drivers; bring in new advertisers. |
| Super Admin | Oversee all four, manage staff access, and run system tools. |

A staff login can belong to more than one department (Terrax is small; one
person may cover Operations and Compliance without being given everything).
Such a person has the access of both departments together, and the workspace
switcher only changes which menu they are looking at. Super Admin has every
department's access, including every action and every sensitive view, each
still logged with its purpose. The simpler alternative is one department per
login; it costs little to allow several because Super Admin needs the switcher
anyway.

### 2.2 Who owns what

"Owns" means can act. Other departments get a read-only summary where shown.

| Function | Owns | Others |
| --- | --- | --- |
| Driver identity and bank details: one approve/reject decision, with NIN and document views | Compliance | Others see "verified / waiting" only |
| Car documents approve/reject; in-person checks | Compliance | Operations sees result |
| Bank account entry, bank check (test transfer), bank number view | Finance | Compliance may view the bank details of the application it is deciding, logged, because the approval requires the decider to have seen them |
| Driver login and profile, account setup link, approve / suspend driver, add and edit cars | Operations | Compliance may also suspend |
| Job offers, matching, cancel job, activation | Operations | |
| Installation photos: upload for a driver | Operations | |
| Installation photos: approve/reject | Compliance | Operations sees result |
| Suspicious trips: review, route view, confirm/clear | Compliance | Finance sees pay held |
| Replies to drivers who dispute a hold | Customer Service | Sees Compliance's finding and reasons; cannot change the decision |
| Artwork approval | Compliance | |
| Campaign detail approval (dates, areas, cars needed) | Operations | |
| Campaign change requests; resume after an operational pause; production start; report re-run; views and coverage figures | Operations | Finance sees funding effect; Operations sees approved artwork and installation results |
| Cancel a campaign (keeps today's fixed "The campaign has been cancelled" reply on the linked request) | Operations | Finance sees the money outcome: a refund, a balance owed, or neither |
| Quotations, invoices and invoice corrections, Terrax invoice details, transfers, receipts (confirm, reverse, not received), refunds, funding approval, credit and credit settlement | Finance | Operations and Customer Service see "paid / owing" |
| Raise a budget; restart a campaign paused by its budget | Finance (owner, 30 Nov) | Operations sees the pause and the restart |
| Pay terms (daily rate) | Finance | Operations sees them |
| Payment runs, automatic payouts and its pause switch, payment problems, pay corrections, trip pay recalculation | Finance | |
| Complaints inbox, replies, resolve | Customer Service | Each department sees, read-only, the complaints in its own category (pay, trips, cancellation) |
| Website enquiries, create company, send login invite, company details | Customer Service | Finance edits billing details |
| Phone verification, driver contact tasks | Customer Service | Operations sees result |
| Reports: view and download | Operations, Customer Service | |
| Staff logins and departments, suspend any login, full activity log, key re-encryption, retention runs, system health | Super Admin | |

Reading is open, acting is not (owner, 30 Nov). Any staff member can open a
driver, car, campaign, company, invoice, payment or conversation and read what
they need to finish their own task. Only the owning department can change it or
take its actions. Three views stay purpose-recorded, logged before anything is
shown and hidden after a minute, and are offered only where the task needs
them: NIN and identity documents (Compliance), full bank numbers (Finance, and
Compliance while deciding an application), recorded routes (Compliance).

Workload is kept reasonably even: Operations runs supply and delivery
(onboarding, cars, matching, campaign approval, changes, cancellations),
Compliance runs every evidence check (identity, cars, artwork, installation
photos, trips), Finance runs both money flows, and Customer Service runs every
conversation (complaints, enquiries and new companies, driver contact, phone
checks, dispute replies).

The appendix lists every group of server routes with its owner.

### 2.3 Hand-overs

No new workflow machinery. The record's own progress is the hand-over.

- When Finance has checked a driver's bank account, the application moves up
  Compliance's list as ready to decide; when Compliance approves, the driver
  appears in Operations' "Ready to onboard" list. These are the existing
  states, shown to the next department.
- Every driver, campaign and company page carries a short progress strip that
  names who has the next step ("Bank checked · Documents: waiting for
  Compliance · Not yet on a job").
- Complaints already carry a category. Finance sees pay and invoice complaints,
  Compliance sees trip complaints, and Operations sees cancellation requests,
  each read-only in its own workspace. Customer Service alone writes to the
  customer.
- A free "refer to another department with a note" step is left out. It can be
  added later if the categories prove too coarse.

The main chains:

- **New driver:** Finance (bank check) and Compliance (documents, car) →
  Compliance decides → Operations (account setup link, job offer) → Compliance
  (installation photos; approval starts the job automatically, as today) →
  driving → Finance (the first payout to a new bank account is always approved
  by a person).
- **Campaign:** Customer Service (enquiry, company, invite) → Finance
  (quotation, payment) → Compliance (campaign and artwork) → Operations
  (matching, installation, running, changes, report) → Finance (invoice
  corrections, refunds, close-out).
- **Suspicious trip:** Compliance reviews and decides → released pay joins
  Finance's next payment run. Finance sees the amount on hold; Customer Service
  sees the status to answer the driver.
- **Pay complaint:** Customer Service answers; Finance sees it in its list,
  makes the correction if one is due; Customer Service replies.
- **Cancellation request:** arrives in Customer Service; Operations sees it and
  cancels, which posts the fixed reply; Finance sees the money outcome.

### 2.4 Same-person rules

Unchanged. One person may still do a whole chain inside the access they hold
(D29, D112, D166). Departments make it normal for different people to verify a
driver and to pay them, but nothing forces it, and a person in two departments
has both. A second-approver rule is a separate decision if the client asks.

## 3. Navigation and pages for each workspace

Every workspace has the same skeleton: **Dashboard → lists → record pages**,
with its own sidebar. Lists are real tables with search, filters and paging.
A record page has a header (name, status, progress strip, the one main action)
and tabs that are separate pages, not one long scroll. Decisions happen on a
focused review screen: the evidence on one side, the decision on the other,
and the next item offered when done.

### Operations

- **Dashboard.** Cars with a trip today; campaigns running and starting in the
  next seven days; cars still needed; drivers ready to onboard; cars flagged as
  inactive. Then "Needs you now", oldest first.
- **Drivers** (list → driver: Overview, Cars, Jobs, Trips, Activity).
- **Cars** (fleet list by status).
- **Campaigns** (Getting ready, Running, Paused, Ended → campaign: Overview with
  its areas and progress, Cars and jobs, Changes, Results).
- **Matching** (campaigns that need cars → find drivers → send offers).
- **Change requests** and **Cancellation requests.**
- **Inactive cars** (the existing inactivity flags). A live tracking map is not
  proposed: it needs its own privacy rule first.

### Compliance

- **Dashboard.** Waiting by type with the oldest age; documents with a recorded
  expiry in the next 30 days; open suspicious trips against the seven-day
  review target.
- **Driver verification** (queue → review screen for identity and bank
  documents).
- **Car verification.**
- **Campaigns and artwork.**
- **Installation photos.**
- **Trip checks** (Suspicious trips, Disputes, In-person checks → review with
  route map and decision).
- **Expiring documents.**

### Finance

- **Dashboard.** Ready to pay (amount and drivers); paid this week; failed or
  blocked payments; pay on hold; invoices outstanding; transfers to confirm.
  Amounts are in naira and say what they count (for example "issued, not yet
  paid").
- **Advertiser money:** Quotations · Invoices (list → invoice page) · Payments
  received · Refunds and credit notes · Campaign accounts (one campaign's whole
  money story: quotation, funding, invoices, receipts, pay terms, close-out).
- **Driver pay:** Ready to pay · Payment runs (list → run page with its lines) ·
  Automatic payouts · Payment problems · Corrections · Bank checks.

### Customer Service

- **Dashboard.** Needs a reply and the longest wait; new enquiries; driver
  contacts due; waiting on the customer.
- **Inbox** (Needs a reply, Waiting on them, Resolved → conversation page with a
  side panel showing who the person is and where their campaign, job or payment
  stands).
- **Enquiries** (new → create company and send invite).
- **Advertisers** (directory → company: Details, People, Campaigns, Conversations).
- **Drivers** (look-up with a status summary; no documents, no bank details).
- **Driver contact** (phone verification, contact tasks).

### Super Admin

Sidebar: **Overview · Finance · Operations · Compliance · Customer Service ·
Administration.**

- **Overview.** The business at a glance: campaigns running, cars with a trip
  today, money received and paid to drivers this month, amount outstanding. A
  row per department showing what is waiting, the oldest item and anything past
  a target, each opening that workspace. One list of what needs attention
  across the business. The first dashboards use counts, ages and amounts the
  system already holds; a chart is added only where a true daily series exists.
- **Entering a department** swaps the sidebar to that department's own menu,
  with a switcher at the top to move between workspaces or back to Overview.
  The Super Admin sees exactly what that department sees and can act there;
  each action is logged under their name as Super Admin.
- **Administration.** Staff and access (list → staff member: departments,
  status, recent activity; add staff; suspend) · Activity log (filter by
  department, person, action and date) · System (health alerts, retention runs,
  key re-encryption).

A user with one department lands on that dashboard and sees no switcher. A
user with two sees a switcher with just those two.

## 4. Design direction

One shared design system, raised to the advertiser portal's standard while the
staff side keeps its calmer white look.

- Sidebar with icons and grouped items; workspace name and switcher at the top;
  breadcrumbs on record pages.
- A KPI tile (figure and context line) on every dashboard, and the existing
  chart components wherever a true daily series exists.
- One data table component: column headings, sort, filter bar with search,
  status and date range, status chips, paging, stacked rows on a phone.
- Record header with progress strip; tabs as pages; review screens for
  decisions.
- One primary button per page; secondary actions in a "More" menu; a
  confirmation step that states the consequence for every money, approval and
  access action; a toast confirming what happened and offering the next step.
- Designed states on every page: loading skeleton shaped like the page, empty
  state with a next step, error with retry, and a clear "This belongs to
  Finance" page instead of a silent redirect. A failed read never shows as an
  empty list or a zero (existing rule).
- Figures are real or marked unavailable. No reply-time or approval targets are
  invented: the dashboards show ages, and show "past target" only where a
  target exists (the seven-day suspicious-trip review).

This amends the 20 October decision that the staff side gets "no page
rewrites" (D126).

## 5. Architecture and access control

- **Keep `admin` as "is staff"; add departments beside it.** A new
  `staff_departments` field on the user (any of `operations`, `compliance`,
  `finance`, `customer_service`, `super_admin`). The three-role model, the
  automatic accounts, the driver app contract and the advertiser side are
  untouched.
- **One table in code maps department → capabilities**, one capability per
  distinct business authority or disclosure rule (such as `payouts.approve`,
  `kyc.review`, `complaints.reply`). No permission editor. Staff with no
  department can do nothing. The two automatic accounts keep their own
  non-interactive authority and are not given a department.
- **Server enforcement in both layers.** Every staff route requires a named
  capability, and every in-transaction check (`require_active_admin` and the
  custom ones such as `_require_admin_actor` and `_lock_review_users`) rechecks
  the same capability under its existing lock. A route with no capability
  assigned fails the build.
- **Routes that serve two owners are checked by what is being done**, not only
  by the route: the kind of account being created or changed and which field
  changes (`/admin/users`); profile edit versus approve, reject or suspend
  (`/admin/drivers`); the declared purpose and the file it belongs to (file
  download); the alert kind (payment versus system health).
- **Scoped reads instead of shared ones.** Finance gets held-pay figures without
  trip evidence; Customer Service gets status summaries without documents,
  bank details or routes; menu badges, search and dashboard summaries are
  computed on the server for the caller's departments only.
- **Tests.** The existing route inventory is extended, and a separately written
  allow/refuse table covers each department against every route, including
  the field, purpose and account-type cases, what a response must not contain,
  the automatic accounts, and losing access mid-session.
- **Frontend.** `/admin/operations/…`, `/admin/compliance/…`, `/admin/finance/…`,
  `/admin/customer-service/…`, `/admin/administration/…`, and `/admin` as the
  Super Admin Overview (others are sent to their own dashboard). Menus come
  from one workspace definition. Every page and server action checks the
  capability and shows the "belongs to" page; the server remains the real gate.
  Old `/admin/...` routes are removed, not redirected.
- **Shared, not duplicated.** A driver has one set of section components
  (documents, cars, jobs, pay); each workspace's driver page assembles only the
  sections it owns plus the shared header. Existing forms and money actions are
  re-homed, not rewritten, where their logic is sound.
- **Dashboards** get one summary read per workspace (counts, amounts, oldest
  age) instead of re-running list reads. These summary reads are the only new
  server routes proposed, apart from the scoped reads above.
- **Staff management.** Only Super Admin creates staff, sets departments and
  suspends staff. Any change to a staff member's departments asks for the
  actor's password and ends the target's sessions, as granting `admin` does
  today. Nobody can change their own departments, role or status, and the last
  active Super Admin cannot be removed or suspended, even by two people acting
  at the same moment. Existing staff and the first staff login created from the
  server command become Super Admin, so nobody is locked out when enforcement
  starts.
- **Where the screens learn the departments.** The signed-in user's own record
  gains a staff-only departments field. Drivers and advertisers never see it,
  and the Android app's sign-in and refresh are re-verified against the
  contract fixtures.
- **Activity log** records the actor and the authority they used (their
  departments, or Super Admin). The full log is Super Admin only. A record's
  own Activity tab shows a fixed list of safe event types and fields, so a
  department cannot read another department's sensitive detail through it.
- **Notices by department,** checked when read as well as when sent, so a
  notice stops being visible, counted or linkable when someone leaves a
  department. Complaints → Customer Service. Payment problems → Finance.
  Inactive cars and tracking problems → Operations. Email and system health →
  Super Admin. Budget warnings keep going to all staff, as the client asked
  ("everybody"). If a department has no active member, its notices go to Super
  Admin so nothing is unowned.

### Rules that must come through unchanged

Each is an acceptance check for the build: installation approval starts the
job automatically (D116); the first payout to a new bank account is approved by
a person, and flagged pay never pays automatically (D40, D111, D114);
corrections need a reason and recover overpayments from the next payout (D112,
D146); invoice and VAT protections (D139, D161); cancellation and refund limits
(D97, D164); per-campaign credit (D166); budget and operational resume stay
separate commands with their own checks (D55, D92, D104); sensitive views are
purpose-scoped, logged first and time-limited (D53, D58); every changing route
is audited; no internal identifiers on screen (D154).

## 6. Delivery

Six stages. A department's login can only be given out once its workspace is
live, so no stage leaves anyone with a half-working portal or an open gap.
Each stage has its own plan review, build review, the security, privacy and
money reviews that apply, full CI, and direct-URL, direct-API and click-through
checks for the logins it switches on. Commits, pushes, merges and preview
deploys each need the owner's approval.

0. **Look check (alongside stage 1, proposed).** Three designed screens for the
   client to react to: Super Admin Overview, Finance dashboard, a Compliance
   review.
1. **Foundation and Super Admin.** Departments and capabilities on every route
   and in-transaction check, with all current staff as Super Admin. Staff
   management, activity log, new shell and shared components, Overview and
   Administration. The present pages stay reachable to Super Admin under the
   workspace menus until each is replaced.
2. **Customer Service workspace**, with its scoped reads; Customer Service
   logins become available. The old Support and Enquiries pages are removed.
3. **Compliance workspace**; the old Trip checks page and the review parts of
   the driver and campaign pages are removed.
4. **Operations workspace**; the old Drivers, Campaigns and Advertisers pages
   are removed.
5. **Finance workspace**; the old Money page and campaign money section are
   removed.
6. **Close-out.** Walk through every department login end to end, remove what
   is left of the old portal, and close the records.

Records: a decision superseding D38(e), D50, REQ-031 and the "no new staff
role" lines; a decision amending D126; the Staff roles and Admin portal topics;
architecture §6.3, §12, §16.3, §20.4, §27.5, §30.

## 7. Not included

- No change to advertiser or driver screens, or to the Android app.
- No inspector or installer login; no per-person permission editor.
- No second-approver rule inside a department.
- No new business capability beyond the workspace summary reads and the scoped
  reads. No complaint referral, live tracking map or new alert targets.
- The open feedback review page (D173) keeps its current access.

## 8. Owner decisions, 30 November 2026

1. Build all of it end to end, including the real departmental roles. Four
   departments (Operations, Finance, Compliance, Customer Service) plus Super
   Admin, which is today's all-powerful admin.
2. A login may belong to several departments.
3. Super Admin sees and does everything and manages staff access.
4. Ownership is left to our judgement, with workload reasonably balanced across
   the four departments and hand-overs that feel natural.
5. Departments are not walled off: staff may read another department's
   information when their own task needs it, without being able to change it.
   Compliance may view bank details.
6. Budget increases and restarts are delegated to Finance.
7. Design and experience are the first priority. Three screens go to the owner
   first (Super Admin Overview, Finance dashboard, Compliance review), built
   with the Impeccable design skill.
8. Dashboards carry real KPIs only: deterministic, from stored data, with no
   invented targets and no decorative charts.
9. Once the design direction is settled, all six stages run under standing
   approval for commits, pushes, merges and preview deployments, keeping the
   reviews, tests and full CI.
10. A whole-system end-to-end validation and a client-facing process and
    testing document follow later as a separate request (REQ-347).

## 9. Design sign-off, 2 December 2026

The owner approved the design direction after seeing the three screens and
asked for the build to run through all stages without another design round.
Conditions that bind every stage:

- The least on-screen wording. No line that restates a heading; explanatory
  text only where something is not otherwise obvious; nothing shown twice.
- Fewer menu items and pages: related functions share a page with tabs,
  filters and contextual actions. No stage, state, option or manual step
  without a demonstrable need. Existing implementation detail does not decide
  what the screen shows.
- Everything that looks interactive does something.
- Terms: "Active campaigns"; "Applied". Progress displays show only real
  stored stages and carry no department label per stage.
- Figures have exact definitions from stored data. The only target shown is
  the client's seven-day suspicious-trip review (D117). Cash received and cash
  paid are never presented as a difference or as profit.
- Operations and Customer Service are designed for their own work, not as the
  Finance or Compliance layout with other content.
- Cross-department workflows are tested end to end in each stage (driver:
  apply, verify, bank check, approve, job, trips, payout; advertiser: company,
  campaign, quotation, payment, approval, delivery, completion), including
  queues, counts and the failed, rejected and cancelled paths. Existing
  behaviour that blocks a flow is fixed, not designed around.

What this changes from sections 3 to 5, as told to the owner on 2 December:

- **Super Admin.** Menu: Overview, the four workspaces, Administration.
  Administration is one item with three tabs: Staff, Activity, System. The
  workspace switcher in the menu is the only "which workspace" element. The
  Overview's money chart is replaced by four cash figures (received this
  month, paid to drivers this month, owed by advertisers, owed to drivers).
  "Waiting" for a department is the number of records needing a staff action
  now in that department's lists, and each count opens its list.
- **Pipelines.** Drivers: Applied → Approved → Available → On a job, where
  Available is an active profile with an active login and no accepted or
  active job; On a job is an accepted or active job. Campaigns: the stored statuses, with "Active", plus Ended
  (derived from the end date, D118).
- **Finance.** Three menu items: Dashboard; Advertiser payments (tabs:
  Quotations, Invoices, Received, Refunds); Driver payouts (tabs: To pay,
  Paid, Problems, Corrections, Bank checks). The automatic-payout switch sits
  on the Driver payouts page; there is no per-day pause. Paying the exceptions
  that the automatic run leaves to a person becomes one "Pay" step with a
  confirmation instead of create, approve and send (one person may already do
  all three, D112). A failed payment gains a retry to the same account when
  the account itself was not the fault. The seven internal run states, the
  manual "check payment result", the send queue and the currency choice are
  not shown.
- **Compliance review.** One Approve with a single confirmation (the server
  still records the three confirmations it requires); one "Show" for the
  masked identity and bank numbers on the review, still logged before shown;
  reject names what to correct and returns the driver to resubmit. Sections:
  person, documents, car, bank.
- **Onboarding.** The account setup link is sent automatically when a driver
  is approved; staff keep a resend. A job offer requires the driver's login to
  be active.
- **Operational pause.** No endpoint creates one, so its resume action is not
  shown.

**Delivery reduced to three rounds (owner, 2 December 2026).** The six stages
in section 6 become three rounds: round 1 the foundation (server-enforced
departments, the staff shell, the Overview and Administration); round 2
Compliance and Operations together; round 3 Finance and Customer Service with
the close-out. The reason: the per-stage overhead of plan, reviews and full CI
was being repeated for each department.

## Appendix: server route groups and their owners

SA = Super Admin, who can also use every route below.

| Route group | Owner | Notes |
| --- | --- | --- |
| Staff users: create staff, change departments or status | SA | Same route creates driver logins (Operations) and suspends advertiser logins (SA); checked by account type and field |
| Advertiser companies: list, create, members, login invite | Customer Service | Company billing profile edit: Finance and Customer Service |
| Website enquiries: list, read, convert | Customer Service | |
| Driver applications: list, read | Compliance | Status-only summary for Operations, Finance, Customer Service |
| Person-and-payee decision (application and renewal) | Compliance | Requires Finance's bank check first |
| Car document decisions (application and renewal) | Compliance | |
| NIN reveal | Compliance | |
| Account setup link; driver profile create and edit; add and edit cars; car suspend/retire | Operations | Approve, reject or suspend a driver: Operations and Compliance |
| Payees; bank account versions; bank check; bank number reveal | Finance | Reveal also for Compliance on the application being decided |
| Phone verification; driver contact tasks | Customer Service | |
| Artwork review, review history | Compliance | Read for all |
| Campaign review; campaign list and read; change requests; operational resume; production start | Operations | Read for all |
| Campaign cancel | Operations | Money outcome visible to Finance |
| Quote requests, quotations, external acceptance, commercial position, funding authority | Finance | |
| Budget resume | Finance | |
| Billing history, manual transfers, invoices, invoice corrections, issuer profile, receipts (reverse, not received), refunds, credit settlements | Finance | |
| Assignments: offer, list, recommendations, readiness, cancel, activate | Operations | |
| Installation photos: upload for a driver, submit | Operations | |
| Installation photos: pending, approve, reject; spot checks | Compliance | History readable by Operations |
| Trip analytics read; impression estimates; coverage heatmap | Operations | Trip analytics also Compliance |
| Suspicious trips: list, route read, resolve | Compliance | List and outcome readable by all; route read Compliance only |
| Driver disputes: list and reply | Customer Service | |
| Pay rules and daily-rate revisions | Finance | Read for Operations |
| Trip pay calculation, day projection, correction orders, negative adjustments | Finance | |
| Payment runs: eligible, preview, create, reserve, approve, submit, poll, retry, void, reads | Finance | |
| Automatic payouts: status, pause, resume, release, reconciliation | Finance | |
| Alerts: list and resolve | Finance for payment kinds; Operations for tracking kinds; SA for system kinds | Checked by alert kind |
| Complaints: list, read, reply, resolve | Customer Service | Read by category for Finance, Compliance, Operations |
| Reports: list, download, issued-report download | Operations, Customer Service | Re-run: Operations |
| Activity log | SA | Safe record-level activity for each record's owners |
| File download | By declared purpose | KYC: Compliance; artwork: Compliance, Operations; installation: Compliance, Operations; security and incident: SA |
| Recompute trip analytics; NIN and bank re-encryption; retention runs | SA | |
| Menu badges and workspace summaries | Each department, own scope only | |
