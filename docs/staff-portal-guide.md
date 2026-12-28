# Staff portal guide

## Contents

- [1. About this guide](#1-about-this-guide)
- [2. The portal at a glance](#2-the-portal-at-a-glance)
  - [The menu and the numbers beside menu items](#the-menu-and-the-numbers-beside-menu-items)
  - [The workspace switcher](#the-workspace-switcher)
  - [Search](#search)
  - [The notification bell](#the-notification-bell)
  - [The date line in the header](#the-date-line-in-the-header)
  - [The account menu](#the-account-menu)
  - [The Feedback button](#the-feedback-button)
  - [The "This belongs to …" page](#the-this-belongs-to--page)
  - [Going back from a record](#going-back-from-a-record)
  - [Signing in, first sign-in and changing a password](#signing-in-first-sign-in-and-changing-a-password)
- [3. Who can do what](#3-who-can-do-what)
- [4. Journeys across departments](#4-journeys-across-departments)
  - [A campaign, from enquiry to close](#a-campaign-from-enquiry-to-close)
  - [A driver, from application to paid](#a-driver-from-application-to-paid)
  - [A job: one car on one campaign](#a-job-one-car-on-one-campaign)
  - [Money in: from quotation to funded](#money-in-from-quotation-to-funded)
  - [Money out: from a trip to the driver's bank](#money-out-from-a-trip-to-the-drivers-bank)
- [5. Super Admin: Overview](#5-super-admin-overview)
  - [Overview](#overview)
- [6. Operations](#6-operations)
  - [Life cycles: campaign, job, driver and car](#life-cycles-campaign-job-driver-and-car)
  - [Dashboard](#dashboard)
  - [Campaigns](#campaigns)
  - [Campaign record](#campaign-record)
  - [Drivers](#drivers)
  - [Driver record](#driver-record)
  - [Add driver](#add-driver)
  - [Cars](#cars)
  - [Jobs](#jobs)
  - [Tracking](#tracking)
- [7. Compliance](#7-compliance)
  - [Reviews](#reviews)
  - [The parts every review page shares](#the-parts-every-review-page-shares)
  - [Driver review](#driver-review)
  - [Car review](#car-review)
  - [Artwork review](#artwork-review)
  - [Installation review](#installation-review)
  - [Trip review](#trip-review)
  - [Shared records: what Compliance can do there](#shared-records-what-compliance-can-do-there)
- [8. Finance](#8-finance)
  - [Finance Dashboard](#finance-dashboard)
  - [Advertiser payments](#advertiser-payments)
  - [Driver payouts](#driver-payouts)
  - [Campaign record: Money tab](#campaign-record-money-tab)
  - [Company record: Money tab](#company-record-money-tab)
  - [Driver record: Payments tab](#driver-record-payments-tab)
- [9. Customer Service](#9-customer-service)
  - [Inbox](#inbox)
  - [Companies](#companies)
  - [Company record](#company-record)
  - [Shared records: what Customer Service can do there](#shared-records-what-customer-service-can-do-there)
- [10. Administration](#10-administration)
  - [Staff](#staff)
  - [A staff member  (tab: Staff; address: /admin/administration/staff/…)](#a-staff-member--tab-staff-address-adminadministrationstaff)
  - [Add staff  (tab: Staff; address: /admin/administration/staff/new)](#add-staff--tab-staff-address-adminadministrationstaffnew)
  - [Activity  (tab: Activity; address: /admin/administration/activity)](#activity--tab-activity-address-adminadministrationactivity)
  - [System  (tab: System; address: /admin/administration/system)](#system--tab-system-address-adminadministrationsystem)
- [11. Money words explained](#11-money-words-explained)
  - [Money from advertisers](#money-from-advertisers)
  - [Cancellation and close-out](#cancellation-and-close-out)
  - [Money to drivers](#money-to-drivers)
- [12. Questions and answers](#12-questions-and-answers)
  - [Overview figures](#overview-figures)
  - [Departments section](#departments-section)
  - [Needs attention](#needs-attention)
  - [Campaign and driver pipelines](#campaign-and-driver-pipelines)
  - [Additional overview information](#additional-overview-information)
  - [Date and time](#date-and-time)
  - [Global KPI behaviour](#global-kpi-behaviour)
  - [Departmental KPI relevance](#departmental-kpi-relevance)
  - [Operations: Dashboard](#operations-dashboard)
  - [Departmental structure and navigation](#departmental-structure-and-navigation)
  - [Compliance](#compliance)
  - [Finance: dashboard and payouts](#finance-dashboard-and-payouts)
  - [Finance: payment confirmation](#finance-payment-confirmation)
  - [Finance: failed payments](#finance-failed-payments)
  - [Finance: corrections](#finance-corrections)
  - [Advertiser payments and invoices](#advertiser-payments-and-invoices)
  - [Going back](#going-back)
  - [Account menu](#account-menu)
  - [Customer Service](#customer-service)
- [13. Known gaps and inconsistencies](#13-known-gaps-and-inconsistencies)
  - [Across the portal](#across-the-portal)
  - [Overview and Administration](#overview-and-administration)
  - [Operations](#operations)
  - [Compliance](#compliance-1)
  - [Finance](#finance)
  - [Customer Service](#customer-service-1)

## 1. About this guide

This guide explains Cardvert's staff portal page by page: what each page is for, what every figure, list, status and button means, the rules behind them, and how the departments hand work to one another. It is written so that someone who has read it can demonstrate the whole system and answer questions about it.

**What it describes.** The portal as built as of REQ-369 (10 December 2026), read from the code and checked against the running preview at terraxmedia.com; the REQ-358, REQ-359 and REQ-369 changes (going back, what each record offers, the plainer words, the figures that open lists, the menu numbers, the Funding tab, the single Problems page, the one Companies table, the Inbox's Open, Waiting and Closed, and the Cars, Jobs and Tracking pages) were checked against the code. It does not describe plans. When the portal changes, this guide changes in the same pull request.

**How to read a page section.** Every page has the same parts, in the same order:

| Part | What it tells you |
| --- | --- |
| What it is for | The job the page does and why it exists |
| Who uses it | Which departments can open it, and who can act there |
| Figures | What each number counts, exactly, and where it leads |
| Lists and tabs | What a row is, what each column and filter means, what the number on a tab counts |
| Statuses | Every status word, what it means, and what moves a record into and out of it |
| Actions | Every button and menu choice: who can use it, when it is offered, what happens, who is told, and whether it can be undone |
| Automatic and by hand | What the system does by itself, and where a person steps in |
| Links to other pages | Where rows and buttons lead, and who picks the work up next |
| How complete it is | Complete, Partly built, or Demonstration only (see below) |
| Behind the screen | For a technical reader: the files and functions that do the work |

Words in **bold** are the exact words on the screen.

**How lists work.** The lists of records are plain tables that follow one rule. A record's status is a column, and a **Status** dropdown above the table narrows the list to one status (its first choice, usually **All**, shows every status). Tabs separate different kinds of record, never the statuses of one kind. When a row has a button, it sits in the last column, headed **Action**; a list where no row has a button leaves that column out. A dropdown applies as soon as a choice is made. A typed search applies with **Search** or the Enter key.

**How complete a page is.** Three labels are used:

- **Complete**: the page and the rules behind it work end to end.
- **Partly built**: the page works, but something a reader would expect is missing. The section says what.
- **Demonstration only**: the page shows prepared sample content and does not do the real work.

**What is real on the preview and what is not.**

- The people, companies, campaigns, trips and money on the preview are sample records created for demonstration, not real customers.
- Payments use the payment provider's test mode (the preview holds a test key). Paying an invoice by card and sending a driver payout follow the real steps, but no real money moves.
- Emails are really sent. The sample companies and drivers have made-up addresses, so those messages reach nobody. To show an invite or a notice arriving, use a company or driver with an address you can read.
- Times are Nigeria time (West Africa Time) throughout. A "day" for trips, pay and the Overview's daily figures is a Lagos calendar day.

**Where problems are listed.** Places where the portal's logic or figures are wrong, inconsistent or unfinished are not hidden in the page sections. They are collected in the last part, [Known gaps and inconsistencies](#13-known-gaps-and-inconsistencies), so the page sections can describe what happens today without argument.

## 2. The portal at a glance

Cardvert's staff portal is used by Terrax Media staff. Every staff login belongs to one or more
of five departments: **Operations**, **Compliance**, **Finance**, **Customer Service** and
**Super Admin**. A department decides which workspaces a person can open and what they may do
there.

There are six workspaces. Four belong to the working departments; two, **Overview** and
**Administration**, belong to Super Admin only.

| Workspace | Who can open it | Home page | Menu inside it |
|---|---|---|---|
| Overview | Super Admin | **Overview** (`/admin`) | Overview |
| Operations | Operations, Super Admin | **Dashboard** (`/admin/operations`) | Dashboard, **Campaigns**, **Drivers**, **Cars**, **Jobs**, **Tracking** |
| Compliance | Compliance, Super Admin | **Reviews** (`/admin/compliance`) | Reviews, **Drivers**, **Cars** |
| Finance | Finance, Super Admin | **Dashboard** (`/admin/finance`) | Dashboard, **Advertiser payments**, **Driver payouts** |
| Customer Service | Customer Service, Super Admin | **Inbox** (`/admin/customer-service`) | Inbox, **Companies** |
| Administration | Super Admin | **Administration** (`/admin/administration`), tabs **Staff**, **Activity**, **System** | Administration |

What each menu holds is explained in that department's part of this guide: the Operations
Dashboard, Campaigns, Drivers, Cars, Jobs, Tracking and the campaign and driver records in Operations; Reviews and
the review pages in Compliance (its Drivers and Cars items open the same pages Operations uses); the Dashboard, Advertiser payments, Driver payouts and the Money and Payments tabs in
Finance; the Inbox, Companies and the company record in Customer Service. The Overview and
Administration are explained below.

**Where a person lands.** A Super Admin who signs in lands on the Overview. Anyone else who opens
`/admin` is sent to the home of their first workspace, always in this order: Operations,
Compliance, Finance, Customer Service. A person in Finance and Customer Service therefore always
lands on Finance's Dashboard. A staff login that holds no department (possible only for an old
login, because the portal now refuses to save a staff login without one) sees **You aren't in a
department yet**, "Ask a Super Admin to add you.", and an empty menu.

**When something is missing.** A link to a record that doesn't exist, for example an old campaign
link, keeps the menu and says **Page not found**, with a link to the person's first workspace. An
address that was never a staff page shows the website's own **Page not found**, with **Go to your account**. A
list or panel that can't be read says what is missing, for example "Couldn't load campaigns.",
with **Try again**; a single figure or fact that can't be read shows **Unavailable**, never 0. When
a whole campaign or driver can't be read, the page keeps its Back link and the heading
**Campaign** or **Driver**. When an action's answer is lost on the way, the pop-up says "We couldn't
confirm this was saved. Refresh the page to check before trying again.", because the action may have
gone through.

**The frame around every page.** Every staff page has the same frame: a green menu on the left
(on screens narrower than 1,024 pixels it becomes a drawer opened with the menu button at the top
left), a top bar with search, the notification bell and the date, the page itself, and the
Feedback button at the bottom right. The Cardvert mark at the top of the menu goes to the
person's first workspace (the Overview for a Super Admin). At the bottom of the menu is the
account button: the person's initials, full name and a role line, which reads "Super Admin", or
the person's departments joined with commas, or "No department". On a phone, a small line above
the page title names the workspace the person is in (for example "Customer Service" above
"Inbox"), except where the title already says it. A row of tabs or filter chips too long for the
screen wraps onto another line, so every tab and chip shows whole; nothing scrolls sideways.

**Behind the screen.** `frontend/src/lib/staff/workspaces.ts` (`WORKSPACES`, `workspacesFor`,
`workspaceForPath`), `frontend/src/components/staff/staff-shell.tsx` (`StaffShell`),
`frontend/src/components/staff/staff-rail.tsx` (`RailContent`, `StaffFrame`),
`frontend/src/app/admin/layout.tsx` (`NoWorkspace`), `frontend/src/app/admin/page.tsx`
(redirect when the person lacks `overview.read`).

### The menu and the numbers beside menu items

**What a number means.** A number beside a menu item is how many tasks are waiting there for a
staff action now. It is hidden when it is zero, and shows "–" when the counts could not be read.
One rule sets every number. Each kind of waiting work belongs to exactly one menu item. A menu
item's number is the sum of its kinds. A department's number, on the Super Admin's top-level list
and in the workspace switcher alike, is the sum of its menu items' numbers. These are the same
counts, worked out by the same rules, as the waiting kinds on the Overview's Departments table
(each kind is defined there), so a department's kinds on the Overview always add up to its menu
number. A person's menu only ever shows counts for the departments they hold; a Super Admin holds
every count. Numbers on tabs inside a page are one kind each, or the sum of the kinds that tab
lists, so nothing is counted twice.

**Inside a workspace** (the department's own menu):

| Menu item | Adds up |
|---|---|
| Operations > Dashboard | Campaigns to approve, Change requests, New designs to print, Jobs to fit, Jobs ready to start, Cancellation requests |
| Operations > Campaigns, Drivers, Cars, Jobs | no number |
| Operations > Tracking | Tracking alerts |
| Compliance > Reviews | Drivers to review, Cars to review, Artwork to review, Installations to review, Trips to review |
| Compliance > Drivers, Cars | no number |
| Finance > Dashboard | no number (it repeats what the two lists count) |
| Finance > Advertiser payments | Quotations to send, Invoices to issue, Funding to approve, Paused by budget, Changes waiting for funding, Paid designs not printed, Refunds due |
| Finance > Driver payouts | Drivers to pay, Failed driver payments, Other payout problems, Pay corrections, Bank checks |
| Customer Service > Inbox | Messages, Trip disputes, Driver contact, New enquiries |
| Customer Service > Companies | Needs an invite |
| Administration | System health alerts |

**The Super Admin's top-level list.** When a Super Admin is on the Overview or in
Administration, the menu lists the workspaces themselves: **Overview**, a dividing rule,
**Operations**, **Compliance**, **Finance**, **Customer Service**, another rule, then
**Administration**. Each line's number is the sum of that department's menu items:

| Line | Number shown |
|---|---|
| Overview | none |
| Operations | the Dashboard's number plus Tracking's: all five Operations kinds |
| Compliance | Reviews' number |
| Finance | Advertiser payments plus Driver payouts: all eleven Finance kinds |
| Customer Service | Inbox plus Companies: all five Customer Service kinds |
| Administration | System health alerts |

The workspace switcher shows the same number for each department. On 7 Dec, before this rule,
the preview showed Customer Service as 8 on the Overview and 4 on the menu (the 4 companies
needing an invite were left out of the menu's sum), and Finance's Paused by budget and Changes
waiting for funding were counted by no menu item inside Finance. Both now add up: Customer
Service's line counts Companies, and the two funding kinds belong to Advertiser payments, where
the **Funding** tab lists them.

**Administration's number.** It counts open system health alerts. While it is above zero, the
Administration line (on the top-level list and in the workspace switcher) opens the **System**
tab, which lists those alerts and shows the same number beside its name; with no alerts, or
until the counts arrive, it opens the **Staff** tab.

**Companies' number.** It counts companies that need an invite. While it is above zero, the
Companies menu item opens Companies with the **Status** filter on **Needs an invite**, so the rows
are exactly the number; with none, or until the counts arrive, it opens the whole list.

**Which menu shows on a shared page.** The portal remembers the workspace a person was last in
(a small cookie holding only the workspace name). The Campaigns, Drivers and Cars lists and the
campaign, driver and company records are shared pages. When one is opened, the menu stays on the
current workspace if that workspace works with that kind of record; otherwise it switches to the
first workspace that has it as a menu item. Jobs and Tracking are Operations' menu items only, so
they open under Operations. A link that names a workspace in its address (`in=`) decides instead,
whichever workspace the person was last in, as long as they may open the named one.

| Current workspace | Keeps its menu on |
|---|---|
| Operations | Campaigns, Drivers, Cars, Jobs, Tracking and their records (its own menu items) |
| Compliance | Drivers and Cars (its own menu items) and their records; Campaigns and campaign records |
| Finance | Campaigns, Drivers, Cars, their records and company records |
| Customer Service | Campaigns, Drivers, Cars, their records and a trip review page; Companies (its own item) |
| Overview, Administration | none: a campaign, driver, car, job or tracking page opens under Operations, a company under Customer Service, a review page under Compliance |

A person with only one workspace always keeps it.

**Behind the screen.** Counts come from `GET /api/v1/admin/badge-summary`
(`app/api/v1/navigation.py` `staff_badges`, `app/services/navigation.py`
`admin_badge_summary`, `app/services/work_sources.py` `work_sources`), filtered to the caller's
departments. The sums are `sumSources` in `frontend/src/lib/staff/workspaces.ts`; a
department's kinds are `departmentSources` (its menu items' kinds), used by `RailContent` in
`staff-rail.tsx` for the top-level list and the switcher; a link's named workspace is the `in`
address value (`WORKSPACE_PARAM`); Administration's System destination and Companies' Needs an
invite destination are each item's `countHref`, followed by `EntryLink` in `staff-rail.tsx`.

### The workspace switcher

Inside a department, the top of the menu is the **workspace switcher**: a button with the
department's icon, its name and a double arrow. It opens a list of every workspace the person may
open, each with its number (the same number as on the top-level list, hidden when zero or when it
cannot be read). Choosing one opens that workspace's home (Administration opens its System tab
while there are system health alerts). A Super Admin returns to the Overview
or Administration through the switcher. A person with a single workspace sees its name with no
switcher. On the Overview and in Administration the switcher is not shown; the top-level list
takes its place.

### Search

The search box in the top bar reads "Search drivers, cars, campaigns, companies" (on a phone,
"Search drivers, cars, campaigns…"). From two letters typed, after a short pause, it shows up to
five matches in each group. A Super Admin sees five groups; everyone else sees the first four,
with no **Staff** group, because a staff member's page is Super Admin's alone and the server
lists staff logins only to a login that may manage staff.

| Group | What it searches | Each match shows | Opens |
|---|---|---|---|
| **Drivers** | name, email, phone | name; phone, or email | the driver record (explained in Operations) |
| **Cars** | plate number, make, model | plate; make and model | the driver record's **Cars** tab (there is no separate car page) |
| **Campaigns** | campaign name | name; company | the campaign record (explained in Operations) |
| **Companies** | company name | name; billing email | the company record (explained in Customer Service) |
| **Staff** (Super Admin only) | name, email | name; email | the staff member's page |

A group with nothing found is left out; when no group has a match, one line says "Nothing found
for" and the words typed. A group that could not be read says "These results couldn't be loaded."
When none could be read, the panel says "Search couldn't load." with **Try again**. Search looks at every driver, car, campaign and company; it is not limited to the
person's department.

**Behind the screen.** `frontend/src/app/admin/global-search.tsx`,
`frontend/src/app/admin/global-search-actions.ts` (`searchAdmin`), which reads the staff lists
with `q` and `limit=5` and skips the staff read and group unless the person holds
`staff.manage`; `GET /api/v1/admin/users` (`admin_list_users`, `list_users` with
`include_staff`) leaves staff logins out of its rows and totals for anyone else; the matching is
`app/services/operator_search.py` `operator_search`.

### The notification bell

The bell in the top bar shows how many unread notices the person has. It opens
**Notifications**: each notice has a title, a line of text, the time and **Mark read**. A notice about a
page opens it when pressed, and is then marked read. **Mark all read** clears them all; **Show older**
loads more; when nothing is unread it says **No new notifications.** Only unread notices are
listed, so a notice leaves the bell once it is marked read. The count refreshes every 45 seconds
while the page is open. Notices are in the portal only; staff get no email for them.

What arrives, and for whom:

| Notice (title on screen) | When | Who receives it | Open goes to |
|---|---|---|---|
| **Message waiting** | A driver or advertiser sends a message | Customer Service | the message in the Inbox |
| **Cancellation request** | An advertiser asks to cancel a campaign that can still be cancelled | Operations | the campaign record |
| **No trips for 7 days** | A job has had no verified trips for 7 days | Operations | the job's campaign |
| **[Driver] chose to stop** | A driver chose their earlier date after an extension | Operations | the campaign's cars, with **All** jobs shown |
| **Some jobs keep their old end date** | An extension was applied but not every job could carry on | Operations | the campaign's cars, with **All** jobs shown |
| **Driver pay limit too low** | A driver accepts a job and the campaign's jobs then need more than the limit of the approval in force; once for each total needed | Finance | the campaign's Money tab |
| **[Driver] · Free car painting earned** | A driver has completed 12 campaigns, and again at every further 12 | Operations | the driver record |
| **Automatic payout needs attention** | An alert is raised: a payment problem, or a system check | The alert's owner: Finance for payment alerts and the "payments stuck" and "payouts paused" checks; Operations for "trips not reporting"; Super Admin for every other system check | Driver payouts > Problems (Finance), Tracking (Operations), or Administration > System (Super Admin) |
| **Automatic payouts paused** / **Automatic payouts resumed** | Someone pauses or resumes automatic payouts | Finance, except the person who did it | Driver payouts |
| **Campaign budget warning**, **Campaign budget nearly used**, **Campaign paused** | A campaign has used most of its budget, nearly all of it, or was paused because it ran out | Every active staff login with a department | the campaign |

A notice for a department goes to that department's active members. If a department has no
active member, it goes to the active Super Admins instead, so nothing is left unread by nobody. A
person sees a department's notices only while they hold that department; a Super Admin sees all
of their own notices.

**Behind the screen.** `frontend/src/components/notifications/notification-center.tsx`;
`GET /api/v1/notifications` and `/notifications/unread-count` (`app/api/v1/notifications.py`
`notification_feed_response`, `current_feed_item`); recipients in `app/services/notifications.py`
`staff_notice_recipients`, `create_active_admin_notices`, `staff_notice_visibility`.

### The date line in the header

At the right of the top bar: a clock icon, then today's date and the time in Nigeria time, for
example "Mon 7 Dec, 2:45 pm". The time moves on at the start of each minute while the page is
open. Pointing at it shows "Nigeria time", and a screen reader reads "Nigeria time" after it. It
is part of the frame, so it shows on every staff page, but only on screens 1,024 pixels wide or
more. Phones and most tablets do not show it.

**Behind the screen.** `frontend/src/components/staff/staff-clock.tsx` (`StaffClock`, time zone
Africa/Lagos, first drawn with the server's time); `.staff-today` in
`frontend/src/app/globals.css`, hidden below 1,024 pixels.

### The account menu

The account button at the bottom of the menu opens two choices:

- **Change password** (with a key icon) opens a **Change password** pop-up with **Current
  password**, **New password** (at least 12 characters, different from the current one) and
  **Confirm new password**, and the button **Change password**. On success the pop-up says "Your
  password is changed.", and the person stays signed in here and is signed out on every other
  device. Messages include "Your current password
  is incorrect.", "Too many attempts. Try again in a few minutes." and, when no answer came back,
  "We couldn't confirm your password change. Sign in again to check."
- **Sign out** (with a sign-out icon) signs the person out on every device and returns to the
  sign-in page. It also forgets the Back trail in every open staff tab of that browser (see
  [Going back from a record](#going-back-from-a-record)). If sign-out cannot be confirmed with the
  server, a line under the button says "We couldn't confirm you're signed out on every device. Try
  again."

Every menu in the staff portal follows one rule: within a menu, either every item has an icon
(the account menu, the workspace switcher) or none does (the More menus on records).

**Behind the screen.** `frontend/src/components/auth/change-password-form.tsx`,
`frontend/src/lib/auth/change-password-action.ts`, `POST /api/v1/auth/change-password`
(`app/services/auth.py`); `frontend/src/components/driver/logout-button.tsx`,
`POST /api/v1/auth/logout`.

### The Feedback button

A dark round button at the bottom right of every page (labelled **Feedback**; on a phone a chat
icon only). It opens **Send feedback** with **Your name** (filled in from the login) and **Your
feedback** (the message). **Mark a spot** lets the person tap a spot on the page; the screen is
captured as a picture with a pin on that spot (**Remove mark** takes it off). **Send feedback**
sends it, with the page's address; the X closes the panel. After sending, the panel says "Thanks.
Your feedback is sent." The note, page address and any picture are stored by
Cardvert and read on the feedback review page `/feedback`, which needs no sign-in: anyone with
that address can read the notes. No email is sent. The button exists only on a build with
feedback switched on, as on the preview.

**Behind the screen.** `frontend/src/components/feedback/feedback-widget.tsx`,
`POST /api/feedback` to `app/api/v1/project_feedback.py` (answers only when `FEEDBACK_ENABLED` is
set), review page `frontend/src/app/feedback/page.tsx`.

### The "This belongs to …" page

When a person opens a page their departments do not cover, the page is replaced by a shield
icon, **This belongs to** and the owning department (for example "This belongs to Finance"; for
Administration pages, "This belongs to Super Admin"), and a link **Go to** their first workspace
(for example "Go to Operations").

It shows on: the Operations Dashboard (to anyone outside Operations); Reviews and the five review pages (outside
Compliance, except that Customer Service may open a trip review page to reply to the
driver); the Finance Dashboard, Advertiser payments and Driver payouts (outside Finance); the
Inbox and the Companies list (outside Customer Service); **Add driver** (to anyone who may not
add drivers, worded "This belongs to Operations"); and every Administration page (to anyone but a
Super Admin). The Overview does not show it: anyone but a Super Admin is sent to their own home.

On shared pages, buttons a person may not use are hidden. If an action is reached anyway, the
server refuses it and the screen shows the same words, for example "This belongs to Finance."

**Behind the screen.** `frontend/src/components/staff/workspace-access.tsx`
(`workspaceAccess`), `frontend/src/components/staff/states.tsx` (`BelongsTo`),
`frontend/src/app/admin/administration/layout.tsx`, `frontend/src/app/admin/drivers/new/page.tsx`;
the server's refusal is `department_refusal` in `app/core/staff_access.py`.

### Going back from a record

Every record, review and form page has one Back link at its top left, beside the title: the
campaign, driver and company records, the five review pages, **Add driver**, a staff member's
page and **Add staff**.

**Where it leads.** The link names the page the person came from in this browser tab and returns
to it as they left it: the same tab, filters, search and page number, and the same place on the
page (the scroll position is put back once the page has drawn, unless the person starts
scrolling or typing first, and the attempt stops after two seconds). For example, from
Advertiser payments > Invoices filtered to Owing, page 2, opening a campaign shows
"‹ Advertiser payments", and pressing it returns to that filtered page 2. The name is the page's
own title, as its browser tab shows it; for a record it is the record's name. Moving between a
record's tabs is not a new page, so Back from any tab of a record still leads to the page before
the record. The previous and next arrows on a review, and the item that follows a decision or a
resolved message, stay in the same place too: Back from any of them leads to the list. Going back again walks further home (record, record, Back, Back returns to the list
the person started from) and never bounces between two pages. The browser's own Back and Forward
buttons work as usual alongside it. Back only ever leads to a staff portal page, and never to a
page that said "This belongs to …": a record opened from such a page has the fixed page below.
In the rare case the browser loses track of which visit a page was and two visits share its
address, Back on that page is the fixed page below rather than a guess.

**When there is no earlier page.** A page opened from a pasted address, a bookmark or a new tab,
or seen without JavaScript, has no earlier page. Back then leads to a fixed page the person may
open: the record's own list when one of their workspaces holds it (**Campaigns**, **Drivers**,
**Companies**, **Reviews** with **Type** set to that kind, or **Staff** for a staff member and Add staff),
otherwise the home of their first workspace (Finance's **Dashboard**, Customer Service's
**Inbox**, Operations' **Dashboard**, Compliance's **Reviews**). Back never leads to a "This belongs
to …" page.

**What is kept, and where.** The trail of pages lives only in the browser tab's own storage, for
the signed-in person and this sign-in. It holds each page's address, title and scroll position,
and at most the 50 latest pages. Nothing is stored on the server. Another sign-in in the same tab
starts with no trail. **Sign out** forgets it in every staff tab of that browser that is still
open, and nothing more is recorded until the next sign-in.

**Behind the screen.** `frontend/src/lib/staff/back-trail.ts` (the trail rules, `backFallback`),
`frontend/src/components/staff/back-trail-recorder.tsx` (`BackTrail`, `endTrails` at sign-out,
`RefusalMark` on the "This belongs to" page),
`frontend/src/components/staff/back-link.tsx` (`BackLink`), `record-header.tsx` (`back`); the
storage key is made in `frontend/src/app/admin/layout.tsx` from the staff id and a short one-way
digest that changes with each sign-in.

### Signing in, first sign-in and changing a password

**Signing in.** Staff sign in on the same page as everyone else (`/login`) with email and
password. Only an Active login can sign in; a wrong password, or a login that is Suspended,
Turned off or Invited, gets "Invalid email or password, or the account is not active." After five
failed attempts for the same email within 15 minutes, sign-in for that email is paused: "Too many
attempts. Try again in N minutes." Every sign-in, failed sign-in and pause is recorded in
Activity.

**First sign-in.** A login made with Add staff carries a temporary password. The first sign-in
goes straight to **Change password**: "Replace the temporary password before continuing." The
person enters the temporary password as **Current password** and chooses a new one of at least
12 characters. The normal staff pages and actions are blocked until this is done. The page also has
**Sign out**. After the change the person lands on their home page.

**Forgotten password.** The sign-in page has **Forgot password?**. A staff login that is Active
can ask for a reset link by email ("If that email has an account, we've sent a link to reset your
password. Check your inbox."). The link works once, for 30 minutes. Setting the new password signs the person out on
every device. If email is not connected the page says "Password reset isn't available right now.
Contact Terrax Media." A Super Admin can set a new temporary password for another staff
member from that person's page in Administration (**Set temporary password**); the person then
goes through the first sign-in step above again.

**Behind the screen.** `frontend/src/app/login/actions.ts` (`signIn`),
`frontend/src/lib/auth/current-user.ts` (`requireRole`, forced change),
`frontend/src/app/change-password/page.tsx`; `app/api/v1/dependencies.py` (while a
change is required the API answers only change password, the login's own details, session
refresh and sign-out); `app/services/account_recovery.py`
(reset eligibility and 30-minute link); limits in `app/core/config.py`
(`login_rate_limit_account_*`, `password_min_length`).

## 3. Who can do what

**How access works.** Each staff login holds one or more departments. Each department carries a
fixed set of permissions; a person with several departments has all of their permissions
together. Super Admin holds every permission in the system and opens every workspace, plus the
Overview and Administration. On screen, ticking Super Admin sets the other departments aside,
because it already covers them. Every department can read every list and record in the portal
and see artwork and installation photos; what differs is what each may change. The two automatic
accounts (automatic payouts and reports) hold no department, never appear in the staff list and
cannot be edited.

The server checks every action against the person's permissions at the moment it runs. The
screen only hides buttons; it is not the gate.

**Table A. Menu items each department sees**

| Department | Menu |
|---|---|
| Operations | Dashboard, Campaigns, Drivers, Cars, Jobs, Tracking |
| Compliance | Reviews, Drivers, Cars |
| Finance | Dashboard, Advertiser payments, Driver payouts |
| Customer Service | Inbox, Companies |
| Super Admin | Overview, Operations, Compliance, Finance, Customer Service, Administration; inside each department, that department's menu |

A person with two departments gets the workspace switcher and both menus.

**Table B. Pages each department can open**

✓ opens; ✗ shows "This belongs to …" (or, for the Overview, sends the person to their own home).

| Page | Ops | Comp | Fin | CS | SA |
|---|---|---|---|---|---|
| Overview | ✗ | ✗ | ✗ | ✗ | ✓ |
| Operations Dashboard | ✓ | ✗ | ✗ | ✗ | ✓ |
| Campaigns list | ✓ | ✓ | ✓ | ✓ | ✓ |
| Campaign record, every tab | ✓ | ✓ | ✓ | ✓ | ✓ |
| Drivers list | ✓ | ✓ | ✓ | ✓ | ✓ |
| Driver record, every tab (including Cars) | ✓ | ✓ | ✓ | ✓ | ✓ |
| Add driver | ✓ | ✗ | ✗ | ✗ | ✓ |
| Cars, Jobs and Tracking lists | ✓ | ✓ | ✓ | ✓ | ✓ |
| Reviews | ✗ | ✓ | ✗ | ✗ | ✓ |
| Driver, car, artwork and installation review pages | ✗ | ✓ | ✗ | ✗ | ✓ |
| Trip review page | ✗ | ✓ | ✗ | ✓ | ✓ |
| Finance Dashboard, Advertiser payments, Driver payouts | ✗ | ✗ | ✓ | ✗ | ✓ |
| Inbox | ✗ | ✗ | ✗ | ✓ | ✓ |
| Companies list | ✗ | ✗ | ✗ | ✓ | ✓ |
| Company record and any tabs shown | ✓ | ✓ | ✓ | ✓ | ✓ |
| Staff, staff member, Add staff, Activity, System | ✗ | ✗ | ✗ | ✗ | ✓ |

**To decide** on Campaigns appears only for Operations and Super Admin. A company that has never signed in, with no campaign, nothing owed and no open conversation, shows fewer tabs to everyone.

Departments without a menu item for a shared page reach it through links on their own pages, for
example Compliance opening a campaign from an artwork review, or Finance opening a campaign from a
payment. Compliance's Drivers and Cars items open the same pages as Operations' (where it suspends
and restores drivers and follows expired car approvals); no permission was added with them. Back links never lead to a page the person cannot open: opened directly, a record's
Back link goes to its list only when the person's workspace holds that list, otherwise to their
own home (see [Going back from a record](#going-back-from-a-record)). Search shows the **Staff**
group only to Super Admin, and the server lists staff logins only to a login that may manage
staff.

**Table C. Who can act and who can only read**

Everyone in the table can read every record listed. "Acts" names who can change it.

| Record or group of actions | Who acts | Everyone else |
|---|---|---|
| Campaign decisions: approve or ask for changes on a campaign in review, decide change requests, start production, prepare reports again, keep a campaign running after a cancellation request, follow up tracking alerts | Operations | reads |
| Jobs: offer, start, withdraw an offer, remove a car from a campaign | Operations | reads |
| Cancel a campaign | Operations | reads |
| Campaign money: quotations, invoices and the invoice issuer, record or reverse payments, mark a payment not received, approve funding, resume a campaign paused by budget, driver pay terms and refunds | Finance | reads |
| Download campaign reports | Operations, Customer Service | cannot download |
| Driver details: add a driver, edit driver and car details, add a car, send a driver's sign-in link | Operations | reads |
| Move a driver to a fleet, to another one or out of theirs | Operations | reads |
| Suspend or restore a driver or a fleet | Operations, Compliance | reads |
| Driver identity and bank review: approve or send back identity and bank details, reveal the ID number and open ID documents | Compliance | reads (ID number and documents stay hidden) |
| Car documents: approve or send back | Compliance | reads |
| Artwork and installation photos: approve or send back | Compliance | reads and views the files |
| Trip reviews: decide, record a spot check, see the route map | Compliance | reads (no route map) |
| Driver and fleet bank accounts: check an account for payouts, say a fleet's couldn't be confirmed, add a driver's bank details, reveal a full account number | Finance | reads (number stays masked) |
| Driver pay: pay from To pay, check a payment with the bank, approve payout batches, pause, resume and release automatic payouts, follow up payment alerts, deduct from a trip's pay, correction orders, recalculate pay | Finance | reads |
| Company details: add a company, send a login invite, edit company details, close or convert an enquiry | Customer Service | reads |
| Company billing details | Finance, Customer Service | reads |
| Suspend or restore a company or its login | Super Admin | reads |
| Messages: reply, update | Customer Service | reads |
| Reply to a driver's trip dispute | Customer Service | reads |
| Driver contact: verify a phone number, record a contact's outcome | Customer Service | reads |
| Staff logins: add, change departments, suspend, restore | Super Admin | cannot open |
| Activity | Super Admin | cannot open |
| System: follow up system health alerts, recalculate a trip (from the driver's Trips tab); security tools (re-encrypt stored ID and bank details, ID and file retention, private file downloads for checks) | Super Admin | cannot open |

Alerts are followed up by their owner: payment alerts and the "payments stuck" and "payouts
paused" checks by Finance (in Driver payouts > Problems), "trips not reporting" by Operations
(as Tracking alerts, on **Tracking**), and every other system check by Super Admin (in System). An alert kind the
system does not recognise belongs to Super Admin.

**Behind the screen.** `app/core/staff_access.py` (`DEPARTMENT_CAPABILITIES`, `alert_department`,
`ALERT_DEPARTMENT_CAPABILITY`, `department_refusal`); route gates are `staff(...)` in
`app/api/v1/dependencies.py`; the screen's view is `frontend/src/lib/staff/access.ts`
(`accessFor`, `can`) and `frontend/src/lib/staff/workspaces.ts` (`workspacesFor`).

## 4. Journeys across departments

Each journey below follows one piece of work from start to finish, in the order a person would demonstrate it. Every step names who acts, on which page, what they press, what happens at once, who is told and what happens later by itself. Steps the system takes by itself are marked **(automatic)**. Pages are named as in the rest of this guide; each page section explains the screens in full.

### A campaign, from enquiry to close

Active users of an active company get campaign notices in the app and by email if the company allows notice emails. Where a step below says "in the app and by email" for the company's users, the email depends on that setting.

1. **Advertiser.** A business presses **Register your company** on the public website, gives its company name, a name, an email and a phone number, and is emailed a link ("Finish registering your company", valid for 7 days). Choosing a password from that link creates the company and its login, both active, with no staff step, and signs the person in; go to step 4. If the link has expired, the business registers again. If the email already has an account, the form says the same but the email says to sign in instead. Staff do not see a registration until it is finished. A business that only has a question uses the enquiry form lower on the page. It arrives in Customer Service's **Inbox**, under Type **Enquiries** and Status **Open**, and adds one to the number beside Inbox. Nobody is sent a notice. A **fleet owner** registers the same way with **Register your fleet**, then sends the company's bank details and accepts the fleet agreement on their own page. Finance checks the account (**Bank checks**, table **Fleets**); that makes the fleet active and gives its owner a joining link for their drivers.
2. **Customer Service, Inbox (Type Enquiries).** Opens the enquiry with **View**, presses **Add as company** and confirms the login email. The company is created with an invited login, and the 7-day login invite is emailed at once ("Your Cardvert login invite"). The enquiry becomes **Closed**, "Added as a company". A company created without an enquiry is added the same way with **Add company** on **Companies**.
3. **Advertiser.** Opens the invite link and chooses a password. The login becomes active, the company record's chip changes to **Active** and the company leaves **Needs an invite**. If the link lapses first and the company has no other usable link, it returns to Needs an invite and Customer Service presses **Send invite again**.
4. **Advertiser.** Writes the campaign on their own site (status **Draft**), with the number of cars and, if they want it, the guarantee of cars and days that doubles the price, and submits it for review. Its draft artwork is sent with it, to Compliance's **Reviews**. The campaign becomes **In review** and appears on the Operations **Dashboard** under **To do** as **Campaigns to approve**, on Campaigns > **To decide**, and in the number beside Dashboard. Staff get no notice.
5. **Operations, campaign record.** Presses **Approve** (or **Ask for changes** with a note, which sends it back as **Changes asked** until the advertiser resubmits). The campaign becomes **Approved**, shown on the Campaigns tab **Approved**. The company's users get "Campaign approved" in the app and by email.
6. **System: the quotation is asked for (automatic).** Approving the campaign asks Finance for its quotation, with the cars and guarantee the advertiser chose, unless its dates have passed. The request appears on Finance's **Advertiser payments**, **Quotations** tab and in the Dashboard's **Advertiser payments** list. Staff get no notice.
7. **Finance, campaign record > Money tab.** Presses **Write quotation**, fills in the lines, VAT, dates, the guarantee if there is one and **How the advertiser pays**, and presses **Send quotation**. The company's users get "Quotation ready" in the app and by email. The row leaves Quotations.
8. **Advertiser.** Accepts the quotation on their site. The price is fixed as the accepted terms and Cardvert tries to issue the invoice with the next number **(automatic)**. If it succeeds, the invoice opens for the advertiser to pay, nobody is sent a notice, and the invoice counts in **Owed by advertisers** (when it is in naira). If it cannot be issued, usually because Terrax's invoice details are missing, the campaign waits on Advertiser payments > Invoices > **To issue**, provided it was neither cancelled nor rejected, and Finance can press **Issue invoice** once Terrax's invoice details are available. Until then it counts nothing in Owed by advertisers.
9. **Advertiser or Finance: payment.** The advertiser pays online, and Cardvert confirms the payment when it processes the payment provider's confirmation **(automatic)**, applying only the part the invoice can take; or pays by bank transfer and Finance presses **Record payment** on the Money tab. A recorded transfer that matches what is owed is applied in full; one that does not match is saved without counting towards the campaign. When money is applied, **Received** rises and **Owing** falls, and the company's users get "Payment received" in the app and by email if enabled, with the amount received and what is still to pay, or that the campaign is paid in full. Nothing starts on a part payment: the campaign stays in Advertiser payments > **Invoices** under **Owing** with what is still owed. Once the full price is paid, an open campaign appears on Advertiser payments > **Funding** > **Funding to approve** until Finance approves the funding.
10. **Advertiser, then Compliance.** Artwork goes to review with the campaign (step 4). Artwork added later, or replacing one that was sent back, the advertiser sends on its own. It appears on Compliance's **Reviews**, under Type **Artwork**. Compliance opens it, presses **Approve** on the **Artwork review** page, and the company's users get "Artwork approved" (in the app, and by email if the company allows notice emails). Operations can now offer jobs with it. **Ask for changes** sends it back with the reason until the advertiser sends it again.
11. **Finance, Money tab.** Presses **Approve funding**, entering the **Driver pay limit** (never more than the cash counted). The button is offered only once confirmed payments, not reversed, cover the whole invoice after its notes; until then the tab says how much of the price is paid. The limit is filled in with what the accepted and running jobs, and a waiting change, need in total; the pop-up says so when a lower one is entered, and takes it. The campaign leaves Funding to approve. Nobody is told. Finance also presses **Set pay terms** to publish the weekly amount for 40 hours, which Operations needs before it can offer jobs.
12. **Operations, campaign record.** Presses **Start production** once it is offered: the full price received, funding approved and 24 hours passed since the price was paid in full (unless the advertiser waived the wait). Production is recorded as started. From now on the advertiser changes a design only by asking for a new one, and pays for it (see [A new design](#a-new-design)). Nobody is told.
13. **Operations, campaign record > Cars tab.** Presses **Find cars**, picks a driver and car from **Drivers and cars to offer**, and presses **Offer a job**, choosing the artwork and an expiry time. The driver gets "New job offer" in the app and by email, and Customer Service may get a driver contact task. Offers can be sent before production starts; the job cannot start until it has. (The job's own story is the third journey.)
14. **Driver, then Compliance.** The driver accepts in the app, has the wrap fitted and sends five installation photos. Compliance approves them on the **Installation review** page, and the system tries to start the job at once **(automatic)**. When the first job on the campaign starts, the campaign becomes **Active** **(automatic)**. Nobody is told.
15. **System, while running.** Drivers make trips and earn pay. Reports are made on the report schedule **(automatic)**. A weekly report covers the campaign from its first day through each seven-day checkpoint; the final report covers it through the last day, or through cancellation if earlier. Active users of an active company get **Report ready** in the app, and by email if the company allows notice emails. Custom reports send no **Report ready** notice. A rerun of the same weekly or final period does not repeat a notice already created for that user and channel. Operations and Customer Service can download them from the **Results** tab; Operations can press **Re-run** for a fresh copy of a report that is due.
16. **Advertiser, then Operations: a change.** The advertiser asks to change the dates or the budget. The request appears on the Operations Dashboard's To do list as **Change requests** and on the campaign's **Changes** tab. Operations presses **Approve change** or **Reject change**. An approved change that needs more driver pay limit than the campaign has becomes **Waiting for funding** and appears on Advertiser payments > Funding under **Changes waiting for funding** and in Finance's Dashboard list; when Finance next approves funding, Cardvert checks waiting changes oldest first **(automatic)**: it rejects one whose original details are no longer valid, applies those that still fit, and stops at the first valid change that still needs more funding. It must be funded before the campaign's end: once the campaign has ended or been cancelled, a change still waiting never applies, leaves every work list, and reads **Not applied** for the advertiser and on the Changes tab. The advertiser sees the result on their campaign page (a change waiting for funding reads "Approved, being finished"); no notice is sent.
17. **System: pause by budget.** The budget check runs every 5 minutes **(automatic)**. Once booked charges exceed the accepted price, if there is one, it uses the band it finds: a warning at 80% or 95% of budget, or a pause. It can skip a warning if charges jump straight to a higher band or to a pause. When what is booked passes both the budget and the accepted price, the campaign is **Paused**: no job can start and drivers cannot start trips on it. Active staff with a department get the resulting notice ("Campaign budget warning", "Campaign budget nearly used" or "Campaign paused") in the portal. Active users of an active company get it in the app, and by email if the company allows notice emails. A paused campaign appears on Advertiser payments > Funding under **Paused by budget** and in Finance's Dashboard list.
18. **Finance, campaign record.** After a payment is recorded or the budget is raised, Finance presses **Resume** with a reason. If neither has changed since the pause, or what changed still does not cover what is booked, the server refuses it: "Resuming needs a new payment or a bigger budget since the pause, enough to cover what's booked." Otherwise the campaign returns to the status it had before the pause, and the company's users get "Campaign resumed" in the app and by email. There is no Pause button for staff.
19. **System: end.** When the end date passes, the campaign shows as **Ended** everywhere **(automatic)**. Nothing is written to the record and nobody is told. No new offer, job start or cancellation is accepted, and the campaign record offers none of them. Its jobs show as **Ended** on the campaign's Cars tab and on each driver record's Jobs tab, with no Withdraw offer or Remove from campaign.
20. **Finance, Money tab > Close-out.** The Close-out section appears: **Driver pay not yet paid**, each driver's earned, paid and not yet paid, and any refunds recorded. Remaining driver pay is paid out in the normal way. There is no separate "close" action: the close-out is a summary, and the campaign simply stays Ended.

**The cancellation branch.**

21. **Advertiser.** Asks to cancel through their Help page. A **Cancellation requests** row appears on the Operations Dashboard's To do list, Operations gets the in-app notice "Cancellation request", and the campaign record shows a red **Cancellation request** chip.
22. **Operations, campaign record.** Presses **Keep running**, which closes the request. If the conversation has room, it also adds "Your campaign is still running. Reply here if you still want to cancel it." on the advertiser's Help page. Active users of an active company get **Request resolved** in the app and by email if the company allows notice emails, even when the conversation is full. Or Operations presses **Cancel campaign** with a reason. Only an approved, active or paused campaign before its end date can be cancelled.
23. **System, at the moment of cancelling.** The campaign becomes **Cancelled**. Every offered, accepted and running job on it is cancelled, and the money set aside for jobs and approved changes is released. Every open cancellation request for the campaign is closed, with "The campaign has been cancelled." added wherever the conversation has room; the company's users get **Request resolved** in the app and by email if enabled. The company's users get "Campaign cancelled" in the app and by email, with the amount Terrax Media will return when a refund is due. Each driver with an accepted or running job gets "Your job has ended" in the app: the campaign was cancelled, and trips driven before that are still paid. What is owed is worked out once and fixed **(automatic)**: all cash held is due back if the campaign was cancelled before it was fully paid, or within 24 hours of being fully paid and before production started; otherwise nothing.
24. **Finance, Advertiser payments > Refunds.** The campaign appears with the amount to return. Finance returns the money at the bank, outside Cardvert, then on the Money tab presses **Record refund**, entering the amount, the bank reference and a reason. The payment becomes **Reversed**, the refund shows in Close-out, and the row leaves Refunds when nothing is left due. The advertiser's campaign page and Billing change from what Terrax Media will return to what it has returned, and "Refund" shows in their invoice history; no notice is sent.

### A driver, from application to paid

1. **Driver, or Operations.** The driver applies on the website; or Operations fills in **Add driver** (name, email, phone, where they usually drive) and presses **Add driver**. Either way the driver has a pending application at the **Applied** stage and is emailed "Continue your Terrax Media driver application", a link valid for 24 hours.
2. **Driver.** Through Apply, in one sitting, sends their identity (driving licence, driver photo, NIN) and bank details, then the car's details and documents (registration, insurance and photo). A driver who applies with a fleet's joining link gives no bank details, because the fleet is paid; their form says so, and until they send their details they can press **I don't drive for this fleet**. The application is complete when both are sent; until then staff see "Waiting for the driver's documents" and nothing can be checked or decided, except turning the whole application down.
3. **Finance, Driver payouts > Bank checks.** Once the application is complete, the driver appears under **Bank details waiting for a check**. Finance sends a small test transfer at the bank, outside Cardvert, presses **Check bank details**, presses **Show**, enters the **Test-transfer reference** and presses **Mark as checked**. Nobody is told. The driver now appears on Compliance's **Reviews**, under Type **Drivers**; until this check they do not. A fleet's driver has no account to check, so they go straight to Compliance.
4. **Compliance, Driver review.** Presses **Show documents** (every document, the full NIN and the bank details load together and hide again after 60 seconds), then **Approve**. An applicant is told nothing when one part is approved. **Ask for changes** sends the part back by email with reasons ("Your details need changes"), using the applicant's existing link while it works and a new one otherwise; **Don't approve** ends the application for good, with no message to the driver.
5. **Compliance, Car review.** The car waits in Reviews under Type **Cars** at the same time as the identity; the two can be decided in either order. Compliance presses **Show documents**, types both expiry dates and presses **Approve**. The car becomes **Active** until the earliest expiry date.
6. **System: approval and set-up.** When both the identity and a car are approved, the driver becomes **Approved** **(automatic)**. A new applicant's application closes as approved and the email to choose a password is sent at once (it works once, for 24 hours). If the link lapses, Operations presses **Resend setup link** on the driver record.
7. **Driver.** Sets a password. The driver moves to **Available**: counted in **Drivers available** on the Operations Dashboard and listed on Drivers with **Status** **Available**. Nobody is told.
8. **Operations.** Offers a job, from the campaign's Cars tab (**Find cars**) or the driver record, with **Offer a job**. The driver gets "New job offer" in the app and by email. If the driver has a verified phone and current WhatsApp consent for contact about offers on that number, Customer Service gets a **Job offer** task in the Inbox, under Type **Driver contact**.
9. **Driver.** Accepts in the app and gets "Job accepted" ("Send installation photos."). The driver moves to **On a job**. Staff are not told.
10. **Operations, driver, then Compliance.** The wrap is fitted within 72 hours of the driver accepting; until then the job is listed as **Jobs to fit** on the Operations Dashboard. The driver then sends five installation photos. Compliance approves them on the **Installation review** page. The job starts at once if everything is ready; otherwise it stays Accepted and starts by itself within about 5 minutes once it is **(automatic)**. It is listed on the Operations Dashboard's To do list as **Jobs ready to start**, and on **Jobs** with **Status** **Ready to start**, once its campaign's start date has arrived, and stays there if the photos expire or another start check fails, as long as the campaign remains open. The driver is not sent a notice; their Jobs page shows the job's state.
11. **Driver.** Starts and ends trips in the app. A location point today on a trip of a running job (a Running job on a campaign that is Active, not paused and not past its end date) counts the car in **Cars that drove today** on the Overview and the Operations Dashboard.
12. **System: trip checks.** When a trip is processed its pay is worked out and the automatic checks run **(automatic)**. Each check that fires raises a flag, holds the trip's pay and tells the driver "Trip pay on hold" in the app. The trip appears on Reviews under Type **Trips** with a review date 7 days ahead. After 7 days the flag is marked escalated, without telling anyone, and the trip counts in the Overview's "suspicious trips past the 7-day review".
13. **Compliance, Trip review.** Presses **Clear trip** or **Confirm problem** with a decision note; the driver gets "Trip check finished". Clearing the last open flag removes the hold if no flag is confirmed. The next check can release pay once the trip's checks are up to date and any release time has arrived. A confirmed flag keeps the trip's pay held. **Record in-person check** with a failed result raises a new flag on the same trip.
14. **System: pay released.** Pay on a clean trip is released once its checks are up to date and any release time has arrived **(automatic)**. Ordinary trip pay can become ready before midnight; the automatic bank payment follows its own schedule. The driver gets "Pay ready" in the app. Customer Service gets a **Pay released** task if the driver has a verified phone and current WhatsApp consent for contact about pay on that number.
15. **System: automatic payout.** Drivers are paid every week, usually on Monday, for the week that ended on Sunday. From Monday 00:00, Nigeria time, the worker checks every five minutes and queues one transfer for each driver whose ended week is ready, covering all their clean trips, if their checked bank account has been paid before **(automatic)**. A driver with an unfinished trip or check waits at most one day; then the rest is sent. The sending process submits the transfers to the bank. Money the driver owes back is taken first. The driver gets no notice; their Earnings page shows the payment as "Being sent", then "Paid" or "Returned by the bank" with the date. Once the bank confirms a transfer, it shows on Driver payouts > **Paid** and counts in **Paid to drivers this month**.
16. **Finance, Driver payouts > To pay.** Pay Finance can send but the automatic run will not waits here with its **Why**: for example **New bank account** (always for a driver's first payment), **Trip was flagged**, **Pay was corrected**, **Over the weekly limit**. Finance ticks rows, presses **Pay**, reads the pop-up and confirms. Each row is one transfer, for all the driver's ended weeks that are ready. Pay for jobs a driver accepted in a fleet goes to the fleet and is its own row, "to [fleet]". The transfers go to the bank within minutes. The driver gets no notice.
17. **System, then Finance: a failed payment.** A transfer the bank returns appears on Driver payouts > **Problems** > **Failed payments**, in the Overview's **Needs attention** and at the top of the Dashboard's **Driver payouts** list while its pay is still owed and has not gone into a later payment. The pay goes back to **To pay** with the Why **The bank refused the last payment**. Finance asks the driver, or the fleet when it was paid, to check the bank details, then presses **Pay** there. That sends everything ready in that row in one transfer, to the bank account that is checked now. The driver sees "Returned by the bank – check your bank details or contact support" on their Earnings page, or "Returned by the bank – your fleet is checking its bank details"; the fleet owner is asked to check the bank details on the fleet's page. The automatic run never sends pay the bank has refused.
18. **Driver, then Customer Service: dispute.** The driver disputes a held trip from Earnings in the app. It appears in the Inbox, under Type **Trip disputes**, and while it waits none of that driver's pay is sent, to them or a fleet, by the automatic run or by Finance, and the driver is not in To pay. Customer Service opens it with **View** and presses **Reply** on the trip review; the driver gets "Reply about your trip". The reply is final and does not change the flag or the hold; only Compliance's decision does.

### A job: one car on one campaign

1. **Operations.** Sends an offer with **Offer a job** (campaign Cars tab, Find cars, or the driver record). The job reads **Offer sent**, fixing the artwork, the pay terms and an expiry time. The driver gets "New job offer" in the app and by email; Customer Service may get a contact task. The server refuses, for example, a car already booked on overlapping dates, a driver whose other job in the same week pays a different weekly amount ("This driver's other job pays a different weekly amount. Offer again when that job has ended."), or a campaign without complete pay terms, usable approved artwork, a target area or complete dates, or one paused by its budget. The driver record's Offer a job lists only campaigns that meet those campaign conditions, and only artwork an offer can carry; the campaign record offers Find cars only on such a campaign.
2. **Operations: withdraw.** While the job is Offered, **Withdraw offer** with a reason makes it **Cancelled**. The driver's offer notice changes to "Job offer withdrawn ... There is nothing to do." Final; a new offer can be sent.
3. **Driver: decline.** The driver declines in the app. The job is **Declined**, final, and the offer notice reads "Job offer declined". Nobody else is told.
4. **System: expiry.** Once the expiry time arrives, the offer disappears from the job lists. The five-minute check records it as **Expired** **(automatic)**, and an attempt to act on an overdue offer can record its expiry sooner. The offer notice reads "Job offer expired. There is nothing to do." Any Customer Service contact task for that offer drops out of the Inbox's **Open** list; with no outcome recorded it is not listed under **Closed** either.
5. **Driver: accept.** The job becomes **Accepted** and the driver gets "Job accepted" ("Send installation photos."). The driver moves to **On a job**.
6. **Driver, then Compliance: installation.** The driver sends five photos; Compliance approves them on the **Installation review** page. The approval lasts 7 days. **Ask for changes** sends them back; the driver sees the reason in the app.
7. **System or Operations: start.** On approval the system tries to start the job at once **(automatic)**. If it cannot, the job stays Accepted and the automatic start tries again every 5 minutes. An accepted job appears on the Operations Dashboard's To do list as **Jobs ready to start** once its campaign's start date has arrived and it has an approved set of photos. It stays there, with what it waits for, if the photos have expired or another start check fails, as long as the campaign remains open. Operations can also press **Start job** on the campaign's Cars tab, or on **Jobs**, once the server says the job can start.
8. **What stops a job from starting.** Every one of these must hold: the campaign is approved or active, not paused, its start date has come and its end date has not passed; production has been started; the campaign's funding covers the job; the artwork in the accepted offer is still approved and unchanged (the job starts on the pay terms fixed when the driver accepted it); the driver is approved, with a working login; the car is active, belongs to the driver and has a current approval; the installation photos are approved and still within their 7 days; neither driver nor car has another running job; and no other job of the driver in the same week pays a different weekly amount ("Other job pays differently"). **Jobs ready to start** can show "Waiting for funding", "Waiting for funding approval" (Finance hasn't approved the campaign's money, or a payment behind the approval was reversed), "Production not started", "Car approval expired" or "Campaign paused" (the campaign is paused; an ended one reads "Campaign ended"). Compliance can see "Campaign not started" when it approves photos before the start date. The job enters the queue once the date arrives if it is still accepted, the campaign is open and the job has an approved photo set.
9. **System: running.** The job becomes **Running**: money for it is set aside from the campaign's funding, and the campaign becomes Active if it was Approved **(automatic)**. Nobody is told. The car's trips now earn pay.
10. **Operations, Driver or System: cancel.** Operations presses **Remove from campaign** with a reason (Accepted or Running jobs); or the driver leaves a running job in the app; or the whole campaign is cancelled. The job is **Cancelled**, final. The driver is told only when the whole campaign is cancelled, not when staff remove them from it. Once a running job's trips are settled, the money set aside for it is cut back to what those trips earned and the rest is freed for the campaign **(automatic)**.
11. **Operations or Compliance: suspension.** Suspending the driver, or the car, does not cancel the job. It stays Running and keeps its money set aside, but no trip can start. Nobody is told.
12. **System: a longer campaign.** When an extension is applied, every Accepted or Running job carries on to the new end at the same weekly pay, and its pay for the added weeks is set aside **(automatic)**. The driver gets "Your job's end date changed" and can choose to stop on the earlier date instead, until that date or for 48 hours after the notice if that is later. A job keeps its own end when its driver stopped it, its own end has passed, its driver or car has another job in the added time, or another job of the driver pays a different weekly amount in a week they share.
13. **Driver: stop on the earlier date.** Before they confirm, the app says they earn nothing from the job after that date. Operations gets "[Driver] chose to stop", and the campaign's Activity shows "Driver chose their earlier end date". The driver can't undo it. If they change their mind, act before the job ends: press **Remove from campaign** on their job, then send a new offer. The added weeks need approved driver pay and a free car like any new job. After the job has ended, that car can't come back to this campaign.
14. **System: end.** When the job's own end or the campaign's end date passes, an Offered, Accepted or Running job shows as **Ended** on the campaign's Cars tab **(automatic)**, and its driver and car can take other jobs. The driver can't send photos for it any more. Nothing is written to the job and nobody is told. The driver record's Jobs tab shows the same job as **Ended**, and neither page offers Withdraw offer or Remove from campaign for it.

### Money in: from quotation to funded

1. **System (automatic).** When Operations approves a campaign, its quotation is asked for. It appears on Advertiser payments > **Quotations** and in the Dashboard's **Advertiser payments** list as "Quotation to send".
2. **Finance, Money tab.** Presses **Write quotation** (or **Revise quotation** before acceptance) and **Send quotation**. Active users of an active company get "Quotation ready" in the app, and by email if the company allows notice emails.
3. **Advertiser.** Accepts the quotation. The accepted terms fix the price and Cardvert tries to issue the invoice **(automatic)**. If it succeeds, the invoice opens for the advertiser to pay, shows **Owing** and counts in **Owed by advertisers** when it is in naira. Nobody is sent a notice.
4. **Finance, only if needed.** **To issue** on Advertiser payments > Invoices lists accepted quotations with no issued or void invoice on campaigns that were neither cancelled nor rejected, usually because Terrax's invoice details were missing at acceptance. Finance can press **Issue** once the details exist. An ended campaign can still qualify.
5. **Advertiser or Finance: payment arrives.** An online payment is confirmed when Cardvert processes the payment provider's confirmation **(automatic)**, and only the part that can go towards the invoice is applied. A bank transfer is recorded by Finance with **Record payment** (tick **Part payment** for less than owing). A matched transfer is applied in full; an unmatched one is saved as **Being checked** without counting towards the campaign. When Cardvert applies a payment to the invoice, the campaign's Received rises and Owing falls, the invoice moves to **Part paid** or **Paid**, and the company's users get "Payment received" in the app and by email if enabled, with the amount received and what is still to pay, or that the campaign is paid in full. A payment for a new design is named so, with that design's own balance. A confirmed payment that could not be applied still counts in **Received this month** if it is in naira, was confirmed this month in Nigeria, and has never been reversed.
6. **System: payments that cannot apply.** If cancellation stops further payments and none of an online payment could be applied, the campaign's Money tab shows it as **Not applied**. Finance returns the money outside Cardvert and records the reversal with **Reverse**.
7. **Finance: the advertiser's money becomes funding.** An open campaign whose full price is paid shows on Advertiser payments > Funding > **Funding to approve** and in the Dashboard until Finance approves the money. It comes back when a payment behind the approval is reversed and the price is then paid in full again, by a new payment or a credit note. Paying a debit note leaves the approval in force, so nothing is asked. A part-paid campaign isn't there: it stays under Invoices, **Owing**, and funding can't be approved until the rest is paid. Finance presses **Approve funding**, setting the **Driver pay limit**: no more than the cash counted, no less than the driver pay the campaign's jobs already hold, and not lower than the current limit while its approval is in force. Once a reversed payment has ended that approval, a lower limit can be chosen. Nobody is told. Cardvert then checks changes waiting for funding in the order they were requested **(automatic)**: it rejects a change whose original details are no longer valid, applies changes that still fit, and stops at the first valid change that still needs more funding. The funding approval is saved either way.
8. **Operations: production.** Operations can press **Start production** on an approved, active or paused campaign when the server says it is ready. Cardvert needs confirmed payments that cover the whole invoice after notes, and a funding approval. The 24-hour wait starts when nothing was owing any more: at the payment or the credit note that completed the price, and again at the payment of a later debit note, but not when a credit note takes that debit note back. During those hours the advertiser can agree to an earlier start. The Overview tab's **Production** line reads "Waiting for the advertiser's payment" while anything is owed, "Waiting for funding approval" until Finance approves funding, "Not started" after that, then "Started <day>".
9. **Finance: notes.** **Add credit note** lowers the invoice (a discount or work not done) and **Add debit note** raises it (extra work). Until the advertiser has paid a debit note, no trip or job starts on the campaign and funding can't be approved. After production starts, a debit note also raises what is booked against the budget, which can lead to a pause by budget. For a debit note the company's users get "Extra charge on your invoice" in the app and by email if enabled, with the amount now to pay, and on a running campaign that cars can't start new trips until it is paid; for a credit note they get "Your invoice went down", with what is still to pay. The advertiser sees every note on the invoice.
10. **Finance: reversing.** **Reverse payment** marks a confirmed payment as reversed because it was returned to the advertiser or never arrived. It removes the payment from **Received this month** if it was included. Cardvert moves no money. If money from it was applied to the campaign, the campaign's Received falls, the funding approval no longer counts: no trip or job starts, and none of the driver pay limit is usable, until the full price is paid again and Finance presses **Approve funding** again, however small the payment was. Owing is recalculated, and stays at zero if cancellation stopped further payments. When it never arrived and money is now owed, the company's users get "Payment didn't arrive" in the app and by email if enabled, with the amount now to pay, and on a running campaign that cars can't start new trips until it is paid; returning a payment sends no notice. The advertiser's billing page shows that the payment was reversed; if Finance marks it **Not received**, that page shows the reason and any refund the advertiser owes back. **Not received** later records that a payment already returned never really arrived; any refund recorded on it becomes **Owed back by the advertiser**.
11. **Cancellation.** If the campaign is cancelled, the refund due is worked out once **(automatic)** and Finance settles it from Advertiser payments > **Refunds** with **Record refund**, as in the first journey's cancellation branch. The company's users then get "Refund sent" in the app and by email if enabled, with the amount and what is still to come.

### Money out: from a trip to the driver's bank

1. **Driver and system: a trip earns pay.** The driver ends a trip in the app. After Cardvert has the final trip data, it checks the trip and records any pay earned **(automatic)**. The recorded pay counts in **Earned, not yet paid** while it waits for release.
2. **System: holds.** A flagged trip's pay is held while any flag on it is open or confirmed, and shows in the on-hold part of Earned, not yet paid. The driver is told "Trip pay on hold". Compliance's **Clear trip** removes the hold if no other flag on the trip is open or confirmed, and the pay can then be released as in the next step; **Confirm problem** keeps it held for good.
3. **System: release.** Cardvert releases the pay once the trip has passed its current pay check, no flag holds it and any release time set for that pay has arrived **(automatic)**. Ordinary trip pay can be released before midnight. The first time pay on a trip is released, the driver gets "Pay ready" in the app. Customer Service gets a **Pay released** task if the driver has a verified phone and current WhatsApp consent for contact about pay on that number; if the driver was not eligible at the first release, a later release on the trip can still create it.
4. **System: money owed back.** If a correction or a **Deduct** took a trip's earnings below the cash already paid plus pay already used to settle the driver's debts, less any recovery already collected for the trip, the excess is money owed back. It can be taken from later payments before anything is sent, by Pay and by the automatic run alike **(automatic)**. Nobody is told; the driver's Earnings page shows the figures.
5. **Driver, then Finance: a new bank account.** When the driver changes bank details, none of their pay can be sent until Finance checks the new account on **Bank checks**. Until then it is in **To pay** as **New bank details waiting for a check**, and the driver's Home and Earnings say why they aren't paid yet. After the check, the first payment to that account is never automatic: it waits in **To pay** as **New bank account** until a person pays it. A fleet's account works the same way: one first payment, for any of its drivers, opens it for all of them.
6. **System: the weekly automatic run.** From Monday 00:00, Nigeria time, the worker checks every five minutes and, when automatic payouts are on and connected, queues one transfer per driver and payee (the driver, or the fleet a job was accepted in) for the week that ended on Sunday **(automatic)**. A trip that runs past Sunday midnight is paid with the week it ends in. A driver waits while a trip that started in the ended week is still open, has no pay worked out yet, or has pay waiting for its release check; after one day (Tuesday 00:00) the run sends what is ready, and the rest goes with a later transfer. A held trip makes nobody wait: its pay stays out and the rest is sent. An open dispute stops all the driver's pay. Clean means: ordinary weekly pay for a trip, in naira, never flagged, never corrected, never refused by the bank, a checked bank account paid before, and within the weekly amount for that week. There is at most one automatic transfer for a week per driver and payee; it can also hold late pay of earlier weeks. The Driver payouts header then reads "Automatic payouts are on. Last sent <day>, <time>: N payments, ₦X.", which is the last run's queued transfers and total, before the bank confirms the outcome. The driver gets no notice.
7. **System: what it leaves.** Pay Finance can send but the automatic run leaves for a person appears in **To pay** with its **Why**. When pay the run would otherwise send fails the weekly-limit check (the week's earnings or transfers would exceed the weekly amount, the driver's jobs that week have different weekly amounts, or Cardvert cannot establish a safe weekly limit), Cardvert leaves it out of the run and raises a **Weekly pay to check** alert under Problems > **Other problems**, with an in-app notice to Finance.
8. **Finance: Pay by hand.** On Driver payouts > To pay, Finance ticks rows (or presses a row's **Pay**), up to 200 at a time. Pay covers ended weeks only: this week's trips are never in it. The pop-up names who is paid and the total, says when a payment won't be sent because that pay goes against money owed back, and warns of a first payment to a new bank account. On **Pay** every row is worked out again and nothing is sent unless each one still matches; then the payment is approved as "Paid by Finance" and one transfer per row is queued; a repeated click pays once. The message reads, for example, "Sending 2 payments, ₦3,565.79", with **See in Paid**.
9. **System: on its way.** Each transfer shows on Paid > **Sending**. Each confirmed transfer moves to **Paid**, counts in **Paid to drivers this month** and reduces what is owed **(automatic)**. On the driver's Earnings page the payment and its trips read "Being sent", then "Paid" with the date. **Still sending** under Problems includes transfers still reserved or submitted an hour after approval. Finance can use **Check now** on a submitted transfer with a provider reference. At 40 minutes past each hour the worker checks up to 100 of the oldest submitted transfers with a reference that were approved at least an hour earlier. The separate sending process follows up transfers that still have no reference.
10. **System: failure.** A transfer the bank returns shows under Problems > **Failed payments** and in the Overview's **Needs attention** while its pay is still owed and has not gone into a later payment. The pay goes back to **To pay** with the Why **The bank refused the last payment**. Cardvert never sends it again automatically. When an automatic payment fails, Finance also gets an in-app alert.
11. **Finance: pays it again.** **Find in To pay** on the failed row opens the driver in To pay, where **Pay** sends everything ready in that row in one transfer, to the bank account that is checked now. A trip that is now held stays out and the rest is sent. The failed payment then leaves the list. The driver is not told.
12. **System: refused by the provider.** A transfer the payment provider refuses outright is cancelled once the provider confirms it does not exist; its pay returns to To pay if it still meets that list's conditions (as **An earlier payment was cancelled** if it was automatic, or as **Automatic payouts paused** while the switch is paused), and a **Couldn't be sent** alert is raised under Other problems, with an in-app notice to Finance **(automatic)**. The refused transfer itself is never sent again, by Cardvert or by a person; when the outcome of a submission is unknown, Cardvert checks it under the same reference rather than sending a second one.
13. **Finance: the switch.** **Pause** on Driver payouts stops new automatic runs, and the other Finance staff get an in-app notice. While paused, pay that staff can already send shows **Automatic payouts paused** in **To pay**. Automatic transfers already queued stay reserved and are not sent; transfers already underway can still finish. After **Resume**, Cardvert can send the queued transfers if they still pass its checks, and the next worker check pays the drivers whose ended week has not been sent yet. After more than a day paused, a **Payments need checking** alert appears. **Move to To pay** cancels eligible queued transfers that Cardvert has never tried to send; it is offered only while the switch is paused, as the server requires. Their pay can return to To pay if it still meets that list's conditions. A flag, a deduction or a correction on one trip also cancels an unsent transfer; it is made again without that trip.
14. **Finance: corrections.** When a driver's pay for a week was wrong (trip data fixed, a late upload, a review outcome, a pay mistake), Finance presses **New correction**, picks the driver and any day of that week, and presses **Preview correction**. Then **Apply** records each trip's own change once. Extra pay waits until the chosen time and the usual trip checks allow release. The automatic run does not send it: it appears in To pay as **Pay was corrected** when Finance can send it. A reduction lowers the trip's earnings. If cash already paid plus pay already used to settle the driver's debts, less any recovery already collected for the trip, exceeds the revised earnings, the remaining excess can be taken from later pay. If pay for that week changed in between, it is marked **Out of date** instead. A correction can raise the pay of a cancelled job, up to the money that job held. The campaign can then stand above its driver pay limit, and its next job start is refused until Finance approves more funding. Applying a correction sends no notice. Releasing extra pay can create the trip's **Pay ready** notice if one has yet to be sent.
15. **Finance: a single deduction.** On the driver record's **Trips** tab, **Deduct** lowers one trip's earnings by an amount. A payment that holds the trip and has not been sent is cancelled and made again without it; the corrected trip waits in To pay. If cash already paid plus pay used to settle the driver's debts, less recovery already collected for the trip, exceeds the revised earnings, the remaining excess can be taken from later pay. The driver is not told.
16. **Finance: alerts.** Each alert under Other problems is closed with **Mark followed up** and a note of what was done. It then leaves the Problems number.

## 5. Super Admin: Overview

### Overview

*Menu: Overview; address: /admin.*
**What it is for.** The Super Admin's one-page picture of the business: the main money and fleet
figures, the work waiting in each department, a short list of risks, and where campaigns and
drivers stand.
**Who uses it.** Super Admin only, to read. It has no buttons; every link opens another page.
Anyone else who opens `/admin` is sent to their own home.

**Figures** (the band at the top; a figure that cannot be read shows **Unavailable**, never 0;
money is naira only)

A figure that opens a list looks like a link without hovering, also on a phone: its amount is
underlined with an arrow beside it, the whole tile can be clicked, and the tile shows a focus
ring when reached with the keyboard. A plain figure has neither. A figure that cannot be read
opens nothing. Each figure that opens a list opens one whose rows are exactly what it counts.

| Figure | What it counts, exactly | Opens when clicked |
|---|---|---|
| **Active campaigns** | Campaigns stored as Active whose end date has not passed, or that have no end date. Campaigns approved but not started, paused campaigns and campaigns past their end date are not counted. The same rule as on the Operations Dashboard. | Campaigns with **Status** **Active**, which lists the same campaigns. |
| **Cars that drove today** | Different cars that sent at least one location point recorded today, midnight to midnight Nigeria time, on a trip of a running job. A running job is a Running job, not past its own end, on a campaign that is Active, not paused and not past its end date. | Nothing: no list of the cars that drove today exists. |
| "of N cars on running jobs" (under it) | Different cars on running jobs now, by the same rule. A car on a paused or ended campaign is in neither number, so the big number is a share of N and never larger. | Nothing: it is a note, not a figure. |
| **Received this month** | Advertiser payments in naira (bank transfers recorded by Finance and online payments alike) confirmed this calendar month, Nigeria time, and never reversed. A payment is counted in the month it was confirmed, not the month the money arrived. It counts the whole payment, even any part that could not be applied to a campaign; a campaign's own Received figure counts only the money applied to that campaign. | Advertiser payments > **Received** with **This month** chosen, which uses the same rule. A row confirmed on a different day than the money arrived says "Recorded <day>". |
| **Paid to drivers this month** | Driver payments in naira that the bank confirmed as paid this calendar month, Nigeria time, and that are still counted as paid; automatic and Finance payments alike. A payment the bank confirmed twice counts once. | Driver payouts > **Paid** with This month chosen, which uses the same rule. |
| **Owed by advertisers** | The unpaid balances of issued naira invoices, added up. For each invoice: its amount after credit and debit notes, less the payments still applied to it, never below zero. Invoices on cancelled campaigns that take no further payment are left out. Part-paid invoices count their remainder. | Advertiser payments > **Invoices** filtered to **Owing** and to naira (**Currency**: **Naira only**), owing and part-paid naira invoices, whose outstanding amounts add up to the figure. An invoice in another currency is in neither. |
| **Earned, not yet paid** | Unsettled trip earnings in naira: pay that has yet to be released, plus released pay still waiting (for the next run or in To pay), sending or returned by the bank. Confirmed payments and pay used to settle a driver's debts reduce the figure. It is not overdue pay: most of it is waiting for its normal release and payment. | Nothing: no list holds exactly this total. To pay lists ended weeks only, less money owed back, so it cannot equal a share of it. |
| "₦X on hold" (under it) | The part of Earned, not yet paid on trips with an open or confirmed suspicious-trip flag. Shown only when above zero. | Nothing. Reviews with **Type** **Trips** lists the open flags. |

Why advertisers can owe money when campaigns are paid for before they run: Cardvert tries to issue the
invoice when the advertiser accepts the quotation, before they pay. Once it is issued, its unpaid part
counts here until payments still applied to it cover it, unless the campaign was cancelled in a way that takes
no further payment. Accepted terms count nothing here before an invoice is issued. **To issue** lists
accepted terms with no issued or void invoice on campaigns that were neither cancelled nor rejected.
Finance can issue an invoice once Terrax's invoice details are available. How driver pay is released and paid is explained in Finance. On the
preview on 7 Dec, before REQ-359: Active campaigns 3; Cars that drove today 2 of 19 on jobs (the
note then counted every job stored as Active, including on paused and ended campaigns); Received
this month ₦1,000,000.00; Paid to drivers this month ₦33,378.31; Owed by advertisers
₦3,500,000.00; Earned, not yet paid ₦295,397.26, ₦1,964.07 on hold.

**Departments** (one row each for Operations, Compliance, Finance and Customer Service; no row for
Super Admin)

| Column | What it shows |
|---|---|
| **Department** | The department's name, which opens its home, and under it one link per waiting kind whose count is above zero, for example "Trips to review 6". Each link opens the list that shows exactly what it counts. Kinds at zero are not shown. When every kind is at zero the line under the name says **Nothing waiting**; when any of the department's counts could not be read it says **Waiting count unavailable**, and the kinds that could be read and are above zero are still listed. |

The table has this one column: there is no total and no age column, and the links use the full
width (on a phone they wrap onto as many lines as they need).

Counts are tasks, not people or campaigns: one campaign can wait under two kinds. Each kind has
its own waiting rule. An accepted job can count while something still blocks its start, and a
suspicious trip can still count after its campaign ends or is cancelled. Every kind:

| Department | Waiting kind | One task is | Waiting since | Opens |
|---|---|---|---|---|
| Operations | **Campaigns to approve** | A campaign in review | it was last sent for review | Operations Dashboard, To do: Campaigns to approve |
| | **Change requests** | An advertiser's change waiting for Operations, on a campaign neither cancelled nor ended | the request | Operations Dashboard, To do: Change requests |
| | **New designs to print** | A new design paid in full, approved and clean, on an open campaign, whose printing hasn't started | it was asked for | Campaigns with **Status** **New design to print** |
| | **Jobs to fit** | An accepted job on an open campaign with no installation photos sent, or only photos that were not approved; also a car still to change to a new design that is being printed | the driver accepted | Jobs with **Status** **To fit** |
| | **Jobs ready to start** | An accepted job on an open campaign whose start date has come, with an approved set of installation photos, current or expired | the photos were approved | Jobs with **Status** **Ready to start** |
| | **Tracking alerts** | An open "trips not reporting" alert | the alert | **Tracking** |
| | **Cancellation requests** | An unresolved request to cancel a campaign that can still be cancelled (approved, active or paused, not past its end, not cancelled) | the request | Operations Dashboard, To do: Cancellation requests |
| Compliance | **Drivers to review** | A driver whose latest identity and bank details wait for review and whose bank account Finance has checked, or who drives for a fleet (driver not rejected; a new applicant has also sent their car) | the details were sent | Reviews, Type Drivers |
| | **Cars to review** | A car waiting for approval whose latest documents wait for review (driver not rejected; a new applicant has also sent their details) | the documents were sent | Reviews, Type Cars |
| | **Artwork to review** | Artwork waiting for review on an open campaign | the artwork was added | Reviews, Type Artwork |
| | **Installations to review** | Installation photos waiting for review on an accepted or started job of an open campaign | the photos were sent | Reviews, Type Installations |
| | **Trips to review** | A trip with an open suspicious-trip flag, of any age (counted once per trip) | the flag was raised | Reviews, Type Trips |
| Finance | **Bank checks** | A driver whose latest details wait for review and whose bank account has no payout check yet; a driver who joined a fleet and is still owed their own pay on an unchecked account; a fleet whose newest bank details are unchecked | the details were sent | Driver payouts > Bank checks |
| | **Quotations to send** | A quotation request with no quotation yet | the request | Advertiser payments > Quotations |
| | **Drivers to pay** | A driver's pay, to them or a fleet, that the automatic run will not send, with pay that waits for a bank account | the oldest such pay | Driver payouts > To pay |
| | **Failed driver payments** | A payment the bank returned, whose pay is still owed and not in a later payment | the bank's last word | Driver payouts > Problems |
| | **Other payout problems** | An open Finance payment alert other than a failed payment | the alert | Driver payouts > Problems, its Other problems list |
| | **Pay corrections** | A draft correction order | the order | Driver payouts > Pay corrections |
| | **Paused by budget** | A campaign paused by the budget check and not past its end | the pause | Advertiser payments > Funding, Paused by budget |
| | **Changes waiting for funding** | A change Operations approved that waits for funding, on an open campaign | the approval | Advertiser payments > Funding, Changes waiting for funding |
| | **Invoices to issue** | Accepted terms on a campaign not cancelled or rejected, with no issued or void invoice | acceptance | Advertiser payments > Invoices, to issue |
| | **Funding to approve** | An open campaign whose full price is paid, with no funding approval in force | the payment or credit note that completed the price | Advertiser payments > Funding, Funding to approve |
| | **Paid designs not printed** | An invoice with money received for a new design whose campaign was cancelled or ended before it was printed | its invoice was issued | Advertiser payments > Invoices with **Status** **Paid designs not printed** |
| | **Refunds due** | A cancellation with a refund still due | the cancellation | Advertiser payments > Refunds |
| Customer Service | **Messages** | An open conversation with a driver or company, waiting for a reply, that is not a live cancellation request | the conversation was started | Inbox, Type Messages |
| | **Trip disputes** | An open driver dispute about a trip | the dispute | Inbox, Type Trip disputes |
| | **Driver contact** | An open driver contact task | the task | Inbox, Type Driver contact |
| | **New enquiries** | A campaign enquiry neither closed nor turned into a company | the enquiry | Inbox, Type Enquiries |
| | **Needs an invite** | An active company with no active login and no usable invite link (none sent, or expired) | the last link's expiry, or when the company was added | Companies, filtered to **Needs an invite** |

Each list is explained in its department's part. Each department's kinds add up to its number
on the menu (see [The menu and the numbers beside menu items](#the-menu-and-the-numbers-beside-menu-items)).
On the preview on 7 Dec the kinds added up to Operations 5, Compliance 11, Finance 25 and Customer
Service 8.

**Needs attention** (a fixed list of five kinds, always in this order; a kind shows only when its
count is above zero; when all are zero it says **Nothing needs attention.**)

| Line on screen | Counts, exactly | Under it | Opens | Leaves when |
|---|---|---|---|---|
| "N suspicious trips past the 7-day review" (red) | Different trips with an open suspicious-trip flag raised 7 or more days ago | "Compliance", and "Since" the oldest flag's day | Reviews with **Type** **Trips** and **Due** **Late**, which lists exactly these trips | the flag is decided, or the trip is recalculated (driver record, Trips tab) |
| "N failed payments" (red) | The same failed payments as Finance's Failed payments | "Finance", and "Since" the oldest failure's day | Driver payouts > Problems | the payment is retried, or its trip has no unpaid pay left |
| "N car approvals expired on a running job" | Started jobs on open campaigns whose car's latest approval has passed its end date | "Compliance", and "Since" the earliest expiry | Jobs with **Status** **Car approval expired**, which lists exactly these jobs | the car's approval is renewed, or the job or campaign ends |
| "N cars not driving 7+ days" | Started jobs on open campaigns that are not paused, with an open inactivity flag (raised after 7 days without verified trips) | "Operations", and "Since" the oldest flag | Jobs with **Status** **Not driving 7+ days**, which lists exactly these jobs | the car drives again and the flag closes, or the job or campaign ends |
| "N system health alerts" | Open system health alerts that belong to Super Admin | "Super Admin", and "Since" the oldest alert | Administration > System | each alert is marked followed up |

The only age threshold is the 7-day review of suspicious trips; the inactivity line relies on the
inactivity flag, which itself opens after 7 days. There is no ranking by age or size: a one-hour
alert and a month-old expiry look alike. On the preview: 1 suspicious trip past the 7-day review
(since Fri 6 Nov), 1 failed payment, 2 cars not driving 7+ days, 2 system health alerts.

**Pipelines** (not shown on a phone; a stage that cannot be read shows Unavailable and opens nothing)

| Pipeline | Stage | What it counts | Opens |
|---|---|---|---|
| Campaigns | **In review** | Campaigns in review | Campaigns with **Status** **In review** |
| | **Approved** | Campaigns approved, not started, not past their end date | Campaigns with **Status** **Approved** |
| | **Active** | Campaigns stored as Active, not past their end date (the same as the Active campaigns figure) | Campaigns with Status Active |
| | **Paused** | Paused campaigns not past their end date | Campaigns with Status Paused |
| | **Ended** | Approved, active or paused campaigns whose end date has passed | Campaigns with Status Ended |
| Drivers | **Applied** | A pending application, or a driver added by staff with no application yet | Drivers with Status **Applied** |
| | **Approved** | An approved driver who has not yet set up their sign-in | Drivers with Status Approved |
| | **Available** | An approved driver with an active sign-in and no current job | Drivers with Status Available |
| | **On a job** | A driver with an approved profile and an accepted or active job on a campaign that has neither ended nor been cancelled. A paused campaign still counts | Drivers with Status On a job |

A stage that opens a list shows an underline and an arrow beside its name, like a linked figure.
Draft, rejected and cancelled campaigns are in no campaign stage. Each driver is in exactly one
stage; suspended and not-approved drivers are in none. Each driver stage equals its list's total. On the
preview: campaigns 2, 3, 3, 1, 5; drivers 4, 0, 0, 19.

**Statuses.** None of its own; the page reads other records.
**Actions.** None.
**Automatic and by hand.** Everything is worked out when the page opens; nothing on the page
changes a record. If the waiting counts cannot be read, the page says "Couldn't load the overview."
with **Try again** rather than false zeros.
**Links to other pages.** Four of the six figures (Active campaigns, Received this month, Paid to
drivers this month, Owed by advertisers); department names to each home; each waiting kind to its
list; all five Needs attention lines; all nine pipeline stages.
**How complete it is.** Complete. On the preview the figures come from seeded demonstration data
and test payments.
**Behind the screen.** Page `frontend/src/app/admin/page.tsx` (`departmentRow`, `ATTENTION`);
`GET /api/v1/admin/overview-summary` (`app/api/v1/navigation.py`, permission `overview.read`);
`app/services/staff_overview.py` (`overview_summary`, `_active_campaigns`, `_cars_on_jobs`,
`_cars_drove_today` (both with `running_job_clause` in `app/services/work_sources.py`; the late
line with `trip_review_late_clause`),
`received_in_month_clause`, `_paid_to_drivers_this_month`, `_owed_by_advertisers`,
`_owed_to_drivers`, `_attention`, `_campaign_pipeline`, `_driver_pipeline`); waiting kinds in
`app/services/work_sources.py` (`_sql_sources`, `driver_stage_expression`); labels and links in
`frontend/src/lib/staff/workspaces.ts` (`WORK_SOURCES`); the linked figure's look is
`frontend/src/components/staff/figures-band.tsx` (`FiguresBand`, a figure's `href`).

## 6. Operations

The Operations workspace has six menu items: **Dashboard**, **Campaigns**, **Drivers**, **Cars**, **Jobs** and **Tracking**. The campaign record, the driver record and Add driver are opened from them. This part also explains the life of a campaign, a job, a driver and a car, because Operations moves most of them along.

Words used throughout this part:

- A **job** is one car, with its driver, placed on one campaign. It starts as an offer to the driver. A job is not a trip: a car on a job makes many trips.
- A **trip** is one drive recorded by the driver's app, from start to end, with its location points.
- "Nigeria time" is West Africa Time. A "day" runs from midnight to midnight Nigeria time.
- "Every 5 minutes" means the background schedule that runs the automatic checks (offer expiry, car approval expiry, the 7 day inactivity check, the budget check and the automatic job start) at five minute intervals.

Who can open these pages:

- The **Dashboard** opens only for Operations and Super Admin. Anyone else sees the "This belongs to Operations" page.
- **Campaigns**, **Drivers**, **Cars**, **Jobs**, **Tracking** and the campaign and driver records open for every staff department. Operations has all five lists in its menu; Compliance has **Drivers** and **Cars** in its own menu (Cars opening with **Status** set to **Approval expired**). Finance and Customer Service reach them through links from their own work and keep their own menu while they are there. What each person can press depends on their department; the tables below say which. Super Admin can do everything.
- **Add driver** opens only for Operations and Super Admin.

---

### Life cycles: campaign, job, driver and car

These four tables are the reference for every status word in this part. "Who is told" lists in-app notices and emails; where it says "nobody", no message is sent and the change shows only on screen.

#### A campaign

| Status on screen | What it means | What moves it here | Person or system | Who is told |
|---|---|---|---|---|
| **Draft** | The advertiser is still writing the campaign. | The advertiser creates it on their site. (An enquiry is not a campaign: the business registers its company, or Customer Service turns the enquiry into one, and the company's user then writes the draft.) | Advertiser | Nobody. |
| **In review** | Sent to Terrax for a decision. | The advertiser submits it, or resubmits after changes were asked. | Advertiser | No notice to staff. It appears on the Operations Dashboard's To do list as **Campaigns to approve**, on Campaigns > **To decide**, and in the number beside Dashboard in the menu. |
| **Changes asked** | Operations sent it back with a note. | Operations presses **Ask for changes**. | Person (Operations) | Every active user of the company: in-app "Campaign needs changes" and an email "Campaign needs changes" (the email only if the company allows notice emails). The note itself is read on the advertiser's campaign page. |
| **Approved** | Accepted by Terrax. Money, production and cars are being arranged. | Operations presses **Approve**. | Person (Operations) | Every active user of an active company: in-app "Campaign approved", and the same by email if the company allows notice emails. |
| **Active** | At least one car has started work on it. | The first job on the campaign starts: Operations presses **Start job**, or Compliance approves the installation photos, or the automatic start (every 5 minutes) starts a ready job. | System, triggered by the first job start | Nobody. |
| **Paused** | Stopped because booked charges went over the budget and over the accepted price. | The budget check (every 5 minutes) pauses an approved or active campaign by itself. There is no Pause button for staff. | System | Company users: in-app "Campaign paused", and by email if the company allows notice emails. Active staff with a department: in-app "Campaign paused". Before that, the five-minute check sends the warning for the band it finds, at 80% ("Campaign budget warning") or 95% ("Campaign budget nearly used") of budget, once charges are above the accepted price if there is one; a jump straight to a higher band or to a pause can skip a warning. |
| back to **Approved** or **Active** | Resumed after a pause. | Finance presses **Resume** once a payment or a bigger budget lets the budget check allow it. The campaign returns to the status it had before the pause. If no new payment or budget has been recorded since the pause, the server refuses it with "Resuming needs a new payment or a bigger budget since the pause, enough to cover what's booked." | Person (Finance) | Company users: in-app "Campaign resumed", and by email if the company allows notice emails. Staff are not told. |
| **Ended** | The end date has passed. | An approved, active or paused campaign is shown as ended as soon as its end date passes. Nothing is written to the record; every page works it out from the date. | System, by date | Nobody. |
| **Cancelled** | Stopped for good. | Operations presses **Cancel campaign**. | Person (Operations) | Company users: in-app "Campaign cancelled", and by email if the company allows notice emails. Every open cancellation request for the campaign is closed, with "The campaign has been cancelled." added wherever the conversation has room; active users of the company get **Request resolved** in the app, and by email if the company allows notice emails. Drivers with an accepted or running job: in-app "Your job has ended". |

While a campaign is paused, no job can start and drivers cannot start trips on it, and while it is paused by its budget no job can be offered on it. After the end date, no offer, job start, job cancellation or campaign cancellation is accepted, and none is offered on the campaign record or the driver record.

#### A job (a car's place on a campaign)

| Status on screen | What it means | What moves it here | Person or system | Who is told |
|---|---|---|---|---|
| **Offer sent** | Operations offered the job; the driver has not answered. The offer fixes the artwork, the pay terms and an expiry time. | Operations presses **Offer a job** (campaign Cars tab, Find cars, or the driver record). | Person (Operations) | The driver: in-app "New job offer" ("You have a new job offer. Open Jobs to accept or decline.") and the same by email. When the driver has a verified phone and current WhatsApp consent for contact about offers on that number, Customer Service also gets a driver contact task in the Inbox (Type **Driver contact**). |
| **Accepted** | The driver said yes. Next the wrap is fitted, within 72 hours of the driver accepting, and the driver sends installation photos from the app; Compliance reviews them (explained under Compliance). | The driver accepts in the app. | Driver | The driver: in-app "Job accepted" ("Send installation photos."), and their Jobs page says when the wrap will be fitted. Staff are not told, but the job is listed under **Jobs to fit**. |
| **Declined** | The driver said no. Final. | The driver declines in the app. | Driver | Nobody. The driver's offer notice now reads "Job offer declined". |
| **Expired** | The offer passed its expiry time unanswered. Final. | Once the expiry time arrives, the offer disappears from the job lists. The five-minute check records it as Expired, and an attempt to act on an overdue offer can record its expiry sooner. | System | Nobody. The driver's offer notice now reads "Job offer expired. There is nothing to do." |
| **Cancelled** (offer withdrawn) | Operations took back an offer before the driver answered. Final. | Operations presses **Withdraw offer**. | Person (Operations) | Nobody. The driver's offer notice now reads "Job offer withdrawn ... There is nothing to do." |
| **Running** | The car is working: its trips earn pay. Money for the job is set aside from the campaign's funding at this moment. | The job starts: Operations presses **Start job**, Compliance approves the installation photos, or the automatic start (every 5 minutes) starts it once every condition below holds. | Person or system | Nobody. |
| **Cancelled** | Stopped. Final. | Operations presses **Remove from campaign**; or the driver leaves a running job in the app; or the whole campaign is cancelled. | Person or driver | The driver, in the app, when the whole campaign is cancelled; nobody when staff remove one job. |
| **Ended** | The job's own end or the campaign's end date has passed while the job was Offered, Accepted or Running. A job ends before its campaign when it wasn't carried on to a later end. Nothing is written to the job. | The end date passing. | System, by date | Nobody. The campaign's Cars tab and the driver record's Jobs tab both show **Ended**, with no actions. |

A job can start only when all of these hold: the campaign is approved or active (not paused), its start date has come and its end date has not passed; the campaign was approved in review; production has been started; the campaign's funding covers the job; the artwork in the accepted offer is still approved and unchanged (the job starts on the pay terms fixed when the driver accepted it); the driver is approved and their login is set up and not turned off; the car is active, belongs to the driver and has a current approval; the installation photos are approved and still current; and neither the driver nor the car has another running job. When the automatic start finds one of these missing, the job stays Accepted. An accepted job appears under **Jobs ready to start** once its campaign's start date has arrived and it has an approved set of photos. It stays there, with the reason, if the photos have expired or another start check fails, as long as the campaign remains open.

When a running job is cancelled, the money set aside for it is cut back, once its trips are settled, to what those trips earned; the rest is freed for the campaign.

#### A driver

The driver record shows a progress line with five steps: **Applied**, **Bank check**, **Approved**, **Available**, **On a job**. A fleet's driver has no **Bank check** step. The pin stands on the next step, marked "Not yet", and the stage itself is a chip beside the name. A driver who can't move along it (Suspended, Not approved, Needs renewal, Can't take jobs) shows the chip and no line.

| Stage on screen | What it means | What moves the driver here | Person or system | Who is told |
|---|---|---|---|---|
| **Applied** | The driver has a pending application (or was added by staff). They send their identity and bank details, then their car, through Apply. Until both are sent the record reads "Waiting for the driver's documents". | The driver applies, or Operations uses **Add driver**. | Driver or Operations | The driver: email "Continue your Terrax Media driver application", with a link valid for 24 hours. |
| (**Bank check** step) | Finance confirms the bank account can be paid, by a test transfer. | Finance presses **Check bank details** and records the transfer reference. The person then waits for Compliance. | Person (Finance) | Nobody. |
| (identity and car reviews) | Compliance decides the person and each car (explained under Compliance). | Compliance's decisions. | Person (Compliance) | An applicant: email when changes are asked, nothing when one part is approved. An approved driver renewing: email and in-app notice for each decision. |
| **Approved** | Compliance has approved the person (with a checked bank account) and at least one car, and the approval is current. The login is not set up yet. | The second of Compliance's two approvals. The status change and the set-up email follow by themselves. | System, after Compliance | The driver: email with a link to choose a password. It works once, for 24 hours. |
| **Available** | Approved, login set up, no current job. | The driver sets their password from the link. | Driver | Nobody. |
| **On a job** | The driver has an approved profile and holds an accepted or active job on a campaign that has neither ended nor been cancelled. A paused campaign still counts. | The driver accepts an offer. | Driver | As for an accepted job. |
| **Suspended** | Staff stopped an approved driver. Running jobs are not cancelled, but the driver cannot start trips and cannot be offered or started on a job. | Operations or Compliance presses **Suspend driver**. | Person | Nobody. |
| back to **Approved**, **Available**, **On a job** or **Needs renewal** | Restored: the driver is approved again. If their documents or car are not currently approved they show as **Needs renewal** until they are. | **Restore driver**. | Person (Operations or Compliance) | Nobody. |
| **Not approved** | The application was turned down. Final: it cannot be restored. | **Don't approve** on the driver review page or, while the application is open, on the driver record. | Person (Compliance or Operations) | No message from this step itself. |
| **Needs renewal** (plain chip) | Approved, but cannot take jobs now because their identity and bank details or every car of theirs are no longer currently approved: for example their licence or another document passed its expiry date, their only car's approval reached its end date, or new documents are waiting for Compliance. The driver stays approved throughout; nothing moves them back to applying. The Drivers list and the driver record give the reasons under the chip, a line each, for example "Licence expired" and "Car approval expired". A driver holding a job shows here, with the job still listed. | A document's expiry date passing, the car approval expiry check (every 5 minutes), or a change to a car or its documents. Once the person and a car are currently approved again, the driver returns to **Approved**, **Available** or **On a job** by themselves. | System | Nobody. |
| **Can't take jobs** (plain chip) | Approved, but their login is suspended or disabled ("Login turned off" under the chip), or their fleet is not active ("Fleet not active"). A driver whose login is turned off shows here even while holding a job. | A login change. Once the login is on again, or the fleet is restored, the driver returns to their stage. | Person | Nobody. |

#### A car

| Status on screen | What it means | What moves it here | Person or system | Who is told |
|---|---|---|---|---|
| **In review** | Not (or no longer) approved: waiting for documents, or documents waiting for Compliance. On **Cars** the chip reads **Waiting for documents** while no documents are ready for review, and **In review** once they are. | The driver adds a car in Apply or their profile, or changes its details; or the car's approval reaches its end date: the expiry check (every 5 minutes) marks the documents expired and moves an active car back to this status, so the driver must send new documents for review. | Driver or system | Nobody for the expiry. If this was the driver's only approved car, the driver drops to **Can't take jobs**. A running job is not cancelled, but no new trips can start with this car. |
| **Active** | Approved, with an **Approved until** date. | Compliance approves the car's documents with an end date. | Person (Compliance) | An approved driver: email and in-app notice. An applicant: nobody, until the whole application is approved. |
| **Suspended** | Stopped by staff. | Operations presses **Suspend** on the driver record's Cars tab. | Person (Operations) | Nobody. The driver's stage does not change and a running job is not cancelled, but no new trip can start with the car. |
| **Retired** | Taken out of use. | Operations presses **Retire**. | Person (Operations) | Nobody. Same effects as Suspended. |
| back to **Active** or **Waiting for documents** | Restored. | Operations presses **Restore** on the driver record's Cars tab or on Cars. The car returns to Active when its latest documents are approved, still in date and match its details; otherwise it waits for documents. | Person (Operations) | Nobody, except that when the restored car was the last approval a pending application needed, the application is approved and the applicant gets the account set-up email. Restoring a driver's only approved car makes the driver approved again when their own approval is current. A car retired because its driver changed fleet has no approval left, so it waits for documents. A restore is refused while another car in use has the same plate. |

**Behind the screen.** Campaign statuses `app/models/campaign.py`; "Ended" worked out in `app/services/campaign_lifecycle.py` (`campaign_display_status`, `campaign_status_expression`, `assignment_status_expression`) and applied to every campaign and job read by `app/schemas/campaign_lifecycle.py`. Approve and ask for changes `decide_campaign_review` in `app/services/campaigns.py`; budget pause and restart `enforce_campaign_budget`, `resume_campaign_after_budget_pause` in `app/services/billing/budget.py`; cancellation `request_campaign_cancellation` in `app/services/campaign_cancellations.py`. Jobs: `create_campaign_assignment`, `accept_driver_assignment`, `decline_driver_assignment`, `expire_assignment_if_due`, `_activate_assignment`, `start_ready_assignments`, `cancel_admin_assignment`, `deactivate_driver_assignment` in `app/services/campaign_assignments.py`. Drivers: `driver_stage_expression` in `app/services/work_sources.py`; `reconcile_driver_work_eligibility`, `reconcile_application_approval`, `expire_due_vehicle_approvals` in `app/services/vehicle_onboarding.py`; `update_driver_profile` in `app/services/drivers.py`; set-up link `send_account_setup_on_approval` in `app/services/driver_account_setup.py`. Notices `app/services/notifications.py`, wording `notification_feed_response` and `_closed_offer_text` in `app/api/v1/notifications.py`, emails `app/services/email_templates.py`. The schedule is in `app/jobs/worker.py` (`worker_sweep_interval_minutes` = 5 in `app/core/config.py`).

---

### Dashboard

*Menu: Operations > Dashboard; address: /admin/operations.*
**What it is for.** The Operations department's home page and work list: four figures about the fleet now, every piece of Operations work still waiting, the campaigns starting or ending in the next seven days, and jobs with a problem. Only one figure is about today itself; the rest is about now or the week ahead.
**Who uses it.** Operations and Super Admin. The page has no buttons of its own: every row and linked figure opens the record or list where the work is done.

**Figures** (the band at the top: three of its four figures are totals as of now; "Cars that drove today" keeps its own day in its name)

| Figure | What it counts, exactly | Opens when clicked |
|---|---|---|
| **Active campaigns** | Campaigns whose stored status is Active and whose end date has not passed (or that have no end date). Approved campaigns not yet driving and paused campaigns are not counted. | Campaigns with **Status** **Active**. That list uses the same rule, so it shows the same campaigns. |
| **Cars that drove today**, with the note "of N cars on running jobs" | The big number: different cars that sent at least one location point today (midnight to midnight Nigeria time) on a trip of a running job. The note: different cars on running jobs now. A running job is a Running job, not past its own end, on a campaign that is Active, not paused and not past its end date. Both use that one rule, so the first number is a share of the second and never larger. | Nothing: no list of the cars that drove today exists. |
| **Drivers available** | Drivers at the **Available** stage: approved, login set up, no current job. | Drivers with **Status** **Available**. Same rule. |
| **Offers waiting** | Job offers still Offered whose expiry time has not passed (or that have no expiry), on campaigns neither ended nor cancelled. An offer that has not expired on an ended campaign is not counted. | Jobs with **Status** **Offer sent**, which lists exactly these offers. |

A figure that cannot be read shows **Unavailable** and opens nothing; when none can be read, one line says "Couldn't load the figures." with **Try again**. A linked figure opens its list even at zero, and looks like a link as on the Overview (underlined amount, arrow, the whole tile clickable).

**Lists and tabs**

*To do.* A table with one row per piece of waiting Operations work (a task), not per campaign, so the same campaign can appear twice (for example once for a change request and once for a cancellation request). Above it are filter chips: **All**, with the total, then one chip for each kind of work that has something waiting: **Campaigns to approve**, **Change requests**, **Cancellation requests**, **New designs to print**, **Jobs to fit**, **Jobs ready to start**, **Tracking alerts**. A chip with nothing waiting is hidden unless it is the one selected (then it shows 0). The chip numbers are the same counts as the menu's: the number beside Dashboard adds up every chip except Tracking alerts, which count beside **Tracking** (on the preview on 7 Dec: All 5, Campaigns to approve 2, Change requests 2, Cancellation requests 1).

The columns are **Type** (**Campaign to approve**, **Change request**, **Cancellation request**, **New design to print**, **Job to fit**, **Job to start** or **Tracking alert**, the words Campaigns > To decide uses for the same requests; left out while one chip is chosen, which already says it), **Campaign or driver** (as a link to where the work is done, with grey lines under it, one fact each, only when they add something the type does not say) and **Date** (the event that started the wait, then its day, for example "Submitted Thu 3 Dec"). On a phone each row is led by the name.

| Chip (Type) | A row is | Name, then the grey lines | Date | The link opens |
|---|---|---|---|---|
| Campaigns to approve (Campaign to approve) | A campaign In review. | Campaign name; no grey line | "Submitted": it was last submitted | The campaign record, where **Approve** is the main button. |
| Change requests (Change request) | An advertiser's change to dates or budget waiting for Operations' decision, on a campaign not cancelled or ended. | Campaign name; no grey line | "Requested": the request was made | The campaign record's **Changes** tab. |
| Cancellation requests (Cancellation request) | An unresolved request from the advertiser (sent through their Help page) to cancel a campaign that can still be cancelled: approved, active or paused, not past its end, not already cancelled. It stays Operations' work whatever Customer Service has replied. | Campaign name, then "From <company>" (left out when the campaign's name already contains the company's name) | "Asked": the request was made | The campaign record with a red **Cancellation request** note, the company's reason in its own words, and the two answers, **Cancel campaign** and **Keep running**, as buttons. |
| New designs to print (New design to print) | A new design the advertiser has paid in full, on a campaign not cancelled or ended, whose printing hasn't started. | Campaign name, then "Paid in full" and the company (left out when the campaign's name already contains it) | "Asked for": the advertiser asked for it | The campaign record's **Artwork** tab, where **Start printing** is. |
| Jobs to fit (Job to fit) | An Accepted job whose wrap still has to be fitted, on a campaign not cancelled or ended: the driver has sent no installation photos, or only photos that were not approved. | Campaign name, with a red **Late** chip once the time has passed; then the driver, "Fit by <day, time>" (72 hours after the driver accepted; it never moves; "Fit the new design by <day, time>" when a new design is being printed) and what holds the fitting up, if anything. A pause and what money holds up come before the time: "Campaign paused", "Waiting for the advertiser's payment", "Campaign price is ₦0", "Waiting for funding approval" or "Driver pay limit too low. Finance raises it on the Money tab" (only when the limit can't cover this job by itself). Otherwise, after the time: "Waiting for the 24-hour cancellation window", "Production not started" (start it on the campaign record) or "Photos not approved, waiting for new ones" | "Accepted": the offer was accepted | The campaign record's **Cars** tab. |
| Jobs ready to start (Job to start) | An Accepted job with an approved set of installation photos (current or expired), on a campaign whose start date has arrived (a campaign with no start date counts as started) and which is not cancelled or ended, where the job has yet to start. Being listed does not mean the photos are still usable. | Campaign name, then the driver and what it waits for, for example "Driver pay limit too low. Finance raises it on the Money tab", "Production not started", "Car approval expired", "Campaign paused" or "Ready to start". Compliance can see "Campaign not started" when it approves photos before the start date; the job enters this list once the date arrives if it is still accepted, the campaign is open and the job has an approved photo set. | "Photos approved" (or, failing that, "Accepted": the offer was accepted) | The campaign record's **Cars** tab, where **Start job** shows when the job is ready. |
| Tracking alerts (Tracking alert) | An open tracking alert owned by Operations. Operations owns only one kind: trips that have not ended properly. | For example "3 trips have not ended properly", then "No location for 30 minutes, or not closed after ending" | "Raised": the alert was raised | **Tracking**. |

The day is the day the task started waiting, so an old task shows an old date. Order is oldest first. With **All** selected, the page reads the 25 oldest of each kind, merges them and shows the 25 oldest overall, with no further pages. When more are waiting than are shown, a line under the table says so, for example "The 25 oldest of 60. Choose a kind to see the rest."; the line is left out if any kind could not be read, since the total would then be unknown. With one chip selected the list pages 25 at a time. The empty message is "Nothing to do." When some kinds can't be read, the page names them; when none can, it says "Couldn't load the to-do list."

*Jobs to check.* Shown only when there is something. **Not driving 7+ days**, "N cars": running jobs (Running, campaign not cancelled, ended or paused) with an open 7 day inactivity flag. **Car approval expired**, "N cars": running jobs whose car's approval end date has passed. Each row opens Jobs with the matching **Status** choice (**Not driving 7+ days** or **Car approval expired**), which lists the same jobs. These counts are not part of To do or the menu number.

*Next 7 days.* Campaigns that are approved, active or paused (and not ended) whose start or end falls between now and seven days from now. Each campaign shows on the day it **Starts** (green chip) or **Ends**, grouped by day in Nigeria time. A campaign about to start shows "N cars accepted": its jobs stored as Accepted. A campaign about to end shows "N cars running": its cars on running jobs (a paused campaign therefore shows 0). When its guarantee is short it also shows by how much, "57 car-days short", the same count as on its own page. Up to 100 campaigns are read. Campaigns still In review are not shown. Each name opens the campaign record. The empty message is "No campaigns start or end this week."

**Statuses.** None of its own; see the life cycles.

**Actions.** None on this page. Every action is taken on the record a row opens.

**Automatic and by hand.** All figures and lists are worked out when the page opens. Rows leave the list when the work is done elsewhere, or by themselves: a ready job is started by the automatic start within about 5 minutes; a change or cancellation request leaves when its campaign ends or is cancelled. Staff get no notice when a campaign is submitted or a change is requested; the Dashboard's To do list and the menu number are where these appear. Two kinds of work do send Operations an in-app notice: a cancellation request ("Cancellation request: An advertiser asked to cancel a campaign.", opening the campaign) and a new tracking alert (see Tracking).
**Links to other pages.** Campaign records (Overview, Changes, Cars), Tracking, Jobs with Status Offer sent, Not driving 7+ days or Car approval expired, Campaigns with Status Active, Drivers with Status Available.
**How complete it is.** Complete. On the preview the counts come from seeded demonstration data.
**Behind the screen.** Page `frontend/src/app/admin/operations/page.tsx`; row sources `frontend/src/app/admin/work-queue.ts` (`sources`, `readOldestAcross`, `trackingAlert`); chip names `frontend/src/lib/staff/workspaces.ts`, Type words `frontend/src/app/admin/work-types.ts`. Figures `GET /api/v1/admin/operations-summary` (`operations_summary`, `_active_campaigns`, `_cars_drove_today`, `_cars_on_jobs`, `_offers_waiting` in `app/services/staff_overview.py`, with `running_job_clause` and `open_offer_clause` in `app/services/work_sources.py`); counts `GET /api/v1/admin/badge-summary` (`app/services/work_sources.py`: `changes_waiting_clause`, `cancellation_request_clause`, `jobs_to_start_clause`, `inactive_car_clause`, `car_approval_expired_clause`); Next 7 days `GET /api/v1/admin/campaigns?starts_or_ends_within_days=7` (`app/services/campaigns.py`; `job_counts.accepted` and `job_counts.running` from `campaign_matching_facts` in `app/services/list_counts.py`).

---

### Campaigns

*Menu: Operations > Campaigns; address: /admin/campaigns.*
**What it is for.** Every campaign of every company, whatever its status, plus the merged list of campaign decisions Operations has to make.
**Who uses it.** Every staff department can read it. The **To decide** tab shows only for people who can approve campaigns or decide changes (Operations and Super Admin); everyone else sees the list with no tabs.

**Figures.** None. The **To decide** tab carries a count.

**Lists and tabs**

| Tab | Shows | Columns | Order |
|---|---|---|---|
| **Campaigns** (default) | Every campaign, in every status. Search box **Campaign name**. Filter **Status** (below). The table caption names the chosen status, for example "Active campaigns". | **Campaign** (with the company under it when the name does not already contain it), **Dates** (for example "Sun 3 Jan – Wed 10 Feb 2027"; the year shows only when it isn't this one), **Status** (**In review** in gold, **Active** in green, **Cancelled** and **Changes asked** in red, the others plain), **Progress** ("Day 34 of 91" with a bar, for active and paused campaigns; a dash for the others), **Cars on jobs** (the campaign's running jobs, the rule of the Overview's "cars on running jobs"; on a phone "N cars on jobs"). Progress and Cars on jobs show for **All**, **Active** and **Paused** only. | Newest created first; 25 a page. |
| **To decide** | Campaigns In review, change requests waiting for a decision and cancellation requests, in one list. The count is the sum of the Dashboard's three chips Campaigns to approve, Change requests and Cancellation requests. Table caption "Campaigns to decide". | Campaign, **Type** (**Campaign to approve**, **Change request**, **Cancellation request**), **Dates** (a Cancellation request row shows a dash, or nothing on a phone), **Received** (the day the request came in; on a phone "Received" and the day). | Oldest first; 25 a page. |

The **Status** choices, in the order a campaign moves through them:

| Choice | Lists |
|---|---|
| **All** (default) | Every campaign, drafts and campaigns sent back included. |
| **Draft** | Campaigns the advertiser is still writing. |
| **In review** | Campaigns sent to Terrax for a decision (also on To decide). |
| **Approved** | Campaigns stored as Approved and not past their end date. |
| **Active** | Campaigns stored as Active and not past their end date (the same rule as the Dashboard's figure). |
| **Paused** | Campaigns stored as Paused and not past their end date. **Cars on jobs** is always 0 here, because a paused campaign has no running jobs; its cars show on the record's Cars tab. |
| **Ended** | Campaigns whose end date passed while approved, active or paused. |
| **Cancelled** | Cancelled campaigns. |
| **Changes asked** | Campaigns Operations sent back with **Ask for changes**. |

A row opens the campaign record; a **Change request** row opens its Changes tab; a **Cancellation request** row opens the record with the request shown. Empty messages: "No campaigns yet.", the chosen status in words (for example "No draft campaigns." or "No new designs to print."), "No match for …" (a search) and "Nothing to decide."

**Statuses.** As in the campaign life cycle, in the same words as the campaign record.

**Actions.** None on the list.

**Automatic and by hand.** A campaign's status changes by itself when its end date passes, when the budget check pauses it and when its first job starts.
**Links to other pages.** The campaign record.
**How complete it is.** Complete.
**Behind the screen.** `frontend/src/app/admin/campaigns/page.tsx` (`ToDecide`, `ByStatus`); `GET /api/v1/admin/campaigns` and `GET /api/v1/admin/campaigns/pending-review` (`app/api/v1/campaigns.py`, list in `app/services/campaigns.py`); change requests `GET /api/v1/admin/campaign-change-requests/pending?status=pending_admin`; cancellation requests `GET /api/v1/admin/complaints?queue=with_operations`; job counts `campaign_matching_facts` in `app/services/list_counts.py`.

---

### Campaign record

*Menu: none, opened from lists and links; address: /admin/campaigns/[campaignId].*
**What it is for.** Everything about one campaign: its stage, its cars and jobs, artwork, change requests, reports, money and history, and every Operations decision on it.
**Who uses it.** All staff can read it. Operations decides the campaign, its changes, its cancellation, production and jobs. Compliance reviews artwork and installation photos from it. Finance works the Money tab and restarts paused campaigns. Customer Service reads it and downloads reports.

#### The header

- The campaign name, with the company under it, a link to the company record. The Back link returns to the page the person came from (see [Going back from a record](#going-back-from-a-record)); opened directly, it goes to **Campaigns** for a person whose workspaces include Operations, otherwise to their own home.
- A progress line titled for screen readers "Campaign progress", with four steps: **In review**, **Approved**, **Active**, **Ended**. A paused campaign sits on Active with the note "Paused: out of budget" (the budget check is the only thing that pauses a campaign). An ended campaign shows all four steps done. On a phone the line shows on **Overview** only, and the other tabs show the same state as a chip beside the name.
- For a campaign off that line, a status chip instead: **Draft**, **Changes asked** or **Cancelled** (red).
- When an advertiser's cancellation request is waiting for Operations, a red **Cancellation request** chip with "Asked by company on date" stands under the company, beside its two answers.
- Tabs: **Overview**, **Cars**, **Artwork**, **Changes**, **Reports**, **Money**, **Activity**.

**How the status is decided.** The stored status, except that an approved, active or paused campaign whose end date has passed is shown as Ended. This is the same rule the lists use, so the record and the lists agree, and it is the server's own rule: an ended campaign is offered no Find cars, Start production, Resume or Cancel campaign, and none of its jobs is offered Withdraw offer or Remove from campaign, here or on the driver record.

#### Header actions

The page shows one main button (the first that applies, in this order: **Approve**, **Start production**, **Find cars**, **Resume**). When a cancellation request is waiting, **Cancel campaign** becomes the main button and **Keep running** sits beside it. Up to two other actions are shown as named buttons beside the main one; three or more go under a **More** menu. Each action asks for confirmation in a pop-up. On the preview, an active campaign showed **Find cars** as the main button and **Cancel campaign** beside it.

| Action (pop-up title) | Offered to | Read only for | When it is offered | What it asks, and what happens on confirm | Messages | Can it be undone |
|---|---|---|---|---|---|---|
| **Approve** ("Approve this campaign?") | Operations | Compliance, Finance, Customer Service | Status In review. | No fields. The campaign becomes Approved and the decision is recorded against the version the advertiser submitted. Active users of the company get **Campaign approved** in the app, and by email if the company allows notice emails. The quotation is asked for at once, unless the campaign's dates have passed. The money steps follow on the Money tab (quotation, invoice, payment, funding approval: explained under Finance). | "Campaign approved". The server refuses if the campaign is no longer In review. | No. |
| **Ask for changes** ("Ask for changes") | Operations | others | Status In review. | **What needs to change** (required, up to 2,000 characters). Confirm button **Send to advertiser**. The campaign becomes Changes asked with the note. The company's users are told ("Campaign needs changes"); they edit and resubmit, which puts it back In review. | "Sent to advertiser". | The advertiser resubmits. |
| **Start production** ("Start production?", "The wraps for this campaign are being made.") | Operations | others | Approved, active or paused, and the server confirms production can start now: the full price has been received, Finance has approved funding, and 24 hours have passed since the price was paid in full (unless the advertiser accepted a waiver of the wait); the campaign is not cancelled; production has not already been started. | No fields. Records that production has started (shown on the Overview as "Started date"). From now on the advertiser changes a design only by asking for a new one (see [A new design](#a-new-design)). Jobs can now start. Nobody is told. | "Production started". | No. |
| **Find cars** | Operations | others | Approved or active (not paused), and an offer can be made on the campaign by the server's own offer rule, the one the offer itself and the driver record's Offer a job use: not past its end, with a start and end date, complete pay terms in effect, a target area and at least one artwork an offer can carry. | Opens the Find cars list on the Cars tab (below); the button is hidden while the list is open. | | |
| **Resume** ("Resume this campaign?") | Finance | Operations, Compliance, Customer Service | Paused by the budget check, once the booked amount is back within budget. The server also requires a new payment or a bigger budget since the pause, so the button can be shown and still refused, with "Resuming needs a new payment or a bigger budget since the pause, enough to cover what's booked." | **Reason** (required, up to 1,000 characters). The campaign returns to the status it had before the pause. The company's users are told ("Campaign resumed"). | "Campaign resumed". | The budget check can pause it again. |
| **Cancel campaign** ("Cancel [campaign name]?") | Operations | others | Approved, active or paused, and not past its end date. | **Reason** (required, up to 1,000 characters). The pop-up says "This can't be undone. All its jobs end, and drivers are paid for trips already driven.", then what happens to the money, when the page can tell: "The advertiser gets a full refund if you cancel before <day, time>.", "Production has started, so no refund is due.", "The time for a refund has passed, so no refund is due." or "Nothing has been paid, so no refund is due."; otherwise "Any refund due shows on the Money tab." Under Reason: "The advertiser doesn't see this." While a request waits, it also shows "Asked by company on date" and the company's reason. On confirm: the campaign becomes Cancelled; every Offered, Accepted and Running job on it becomes Cancelled; money set aside for jobs and approved changes is released; the refund owed is worked out and waits for Finance on the Money tab; every open cancellation request for the campaign is closed, with "The campaign has been cancelled." added wherever the conversation has room. Active users of the company get **Request resolved** for each closed request, and **Campaign cancelled**, in the app and by email if the company allows notice emails. Each driver with an accepted or running job gets "Your job has ended" in the app; an open offer reads "Job offer withdrawn". | "Campaign cancelled. Review billing for any settlement." If it was already cancelled: "This campaign has already been cancelled. Review billing for any settlement." | No. |
| **Keep running** ("Keep this campaign running?") | Operations | others | Only when a cancellation request for this campaign is waiting for Operations; shown beside Cancel campaign. | No fields. The pop-up says "Asked by company on date", the company's reason and "They're told it's still running." The request is closed, with "Your campaign is still running. Reply here if you still want to cancel it." added if the conversation has room; the advertiser sees it on their Help page. Active users of the company get **Request resolved** in the app, and by email if the company allows notice emails. | "Kept running". | The advertiser can reply and ask again, which raises a new request. |

There is no Pause button: staff cannot pause a campaign by hand.

#### Overview tab

- When change requests are open, one line for each kind, each a link to the Changes tab: "1 change waits for a decision" (Operations' work), "1 change waits for funding, needed before the campaign ends, Mon 11 Jan, 00:00" (Finance's work) and "1 change can no longer be applied and must be rejected" (the campaign changed after it was asked for). A kind at zero is left out.
- **New trips stopped** (red chip), only when a running campaign's cars can't start trips: "Cars can't start new trips." and why: "Waiting for the advertiser's payment", "Campaign price is ₦0", "Waiting for funding approval" or "Driver pay limit too low. Finance raises it on the Money tab". The Money tab says the same under its figures. When only accepted jobs are held, before the campaign runs or beside cars already running, the chip is **Jobs held up**, once production has started: "Jobs can't start." and the same reasons; for a driver pay limit too low for all the accepted jobs together it is "Some jobs can't start.", also before production starts. On the Money tab, whoever can approve funding reads "Raise it with Change driver pay limit" instead. The advertiser reads what is owed; the driver reads only that new trips are paused for now.
- The campaign's facts: **Dates** with "Day N of M" while it runs, **Budget**, **Cars on jobs** (only while the campaign is Active: cars on running jobs, the same rule as the Overview's "cars on running jobs"), **Production** (once the campaign is approved, or cancelled after production had started, "Started date, then cancelled": "Started date"; "Waiting for the advertiser's payment" while any of the price is owed; then "Waiting for funding approval" until Finance approves funding, with "Can start after <day, time>" on its own line during the 24 hours; then "Not started") and **Description**, as the advertiser wrote it.
- **Guarantee**, only when the accepted quotation has one: **Promised** ("10 cars for 20 days (200 car-days)"), **Delivered** with the day counted to, and **Short by** while anything is short. A car-day is one car that drove on one day. Today and days still being checked aren't counted yet. An advertiser who made the whole campaign shorter than the promised days is promised only the days of that shorter period. When the company sees a lower number, because days with only one or two cars are hidden from them, the panel says so: you may tell them whether the guarantee was met, never the number or the difference. The panel also says what waiting free time waits for and who acts: Finance raises the driver pay limit; or Operations applies it on the Changes tab, once the limit covers it; or the advertiser's own change of dates goes first, and then Operations approves, rejects or applies it, or Finance approves its funding.

| Action (pop-up) | Offered to | When offered | What happens | Messages | Undo |
|---|---|---|---|---|---|
| **Give free extra time** (**New last day**, **Reason**, both required) | Operations | The guarantee is short, the campaign is approved, active or paused, no free time is waiting, and the advertiser has no change of dates open (to decide or waiting for funding). | The campaign runs to the end of the chosen day and the company pays nothing more. Jobs carry on at the same weekly pay and their drivers are told. If the driver pay limit can't cover the added weeks, it waits on Finance's Advertiser payments > Funding tab and applies by itself once Finance raises the limit. The company sees "Extra time, free" with the new last day once it applies, never the reason. | "Extra time given" or "Extra time waits for Finance to raise the driver pay limit". | No. While it waits, the button is gone and the panel says who must act and by when. To give different time, Operations first rejects the waiting one on the Changes tab. If the campaign's dates change first, it can't be applied: the panel says so and the button is back. The pop-up says at least how many days beyond the current end make up what is missing if the guaranteed cars drive every day; or, when the days left are enough, how many such days are needed and how many are left. Drivers often drive about five days a week, so give more. |

Act before the campaign ends: an ended campaign can't be given more time, and a shortfall is then settled with the company by hand. **Next 7 days** on the Dashboard lists the campaigns about to end and how many car-days each is short.

#### Cars tab

A table **Cars on this campaign**, 25 a page, with a **Which cars** filter: **Current** (the default) lists jobs Offered and not expired, Accepted or Running, while the campaign is neither ended nor cancelled; a paused campaign's jobs are Current. **All** lists every job ever made on the campaign, including declined, expired, cancelled and ended ones. The server picks the rows before paging, so declined and expired offers no longer bury the working cars. On an ended or cancelled campaign Current is empty ("No cars offered, accepted or running."); choose All to see its jobs. On an approved or active campaign that has no pay terms yet, the empty list also tells Operations "You can find cars once Finance sets the pay terms.", which is why **Find cars** isn't there. On a phone each row is two lines.

| Column | What it shows |
|---|---|
| **Driver** | The driver's name; opens the driver record's Jobs tab. |
| **Car** | The plate. |
| **Job** | The job's status (**Offer sent**, **Accepted**, **Running** in plain text, **Declined**, **Expired**, **Cancelled**, **Ended**), the same words as on Jobs. A running job with an open inactivity flag shows **Not driving 7+ days** (red) instead of Running, with "Last drove 41 days ago" under it. An accepted job says under it, for staff who can manage jobs, what it waits for, money first (the same words as the Dashboard's To do list); one still to be fitted shows **To fit** (gold), or **Late** (red) once its time has passed, instead of Accepted, with "Fit by <day, time>" under it. A running job on a paused campaign shows **Campaign paused** (gold) instead of Running, with "Last drove 41 days ago" as a grey line under it when the job has that flag. A running job whose car can't start new trips shows **New trips stopped** (red) instead of Running, with why under it, and "Last drove 41 days ago" as another line when it has that flag. A gold **Needs the new design** chip marks a car still to change to a new design. A job that ends before its campaign has the line "Ends Sun 28 Feb" (or "Ended"), and on the next line "Stopped by driver", or "Not carried on: booked elsewhere", "different weekly pay" or "not enough driver pay" while that is still so. |
| **Trips under review** | Shown only when a car on the page has a trip under review. The number of open trip checks on this job; when there is exactly one, Compliance and Customer Service can click it to open the trip review (explained under Compliance). |
| **Action** | The buttons below. |

| Action | Offered to | When it is offered | What happens | Messages | Undo |
|---|---|---|---|---|---|
| **Review photos** | Compliance | The job's installation photos are waiting for review. Only the first 100 waiting photo sets across all campaigns are checked, so with more waiting the link can be missing. | Opens the Compliance installation review (explained under Compliance). | | |
| **Start job** ("Start [driver]'s job?") | Operations | The job is Accepted and the server's check says it can start now. Otherwise the **Job** column says what it waits for. | The job becomes Running, money is set aside for it, and the campaign becomes Active if it was Approved. Nobody is told. | "Job started", or the reason it cannot start (for example "Driver pay limit too low. Finance raises it on the Money tab."). | Remove from campaign. |
| **Withdraw offer** ("Withdraw this offer?") | Operations | Job Offered (never once the campaign has ended: the job then reads Ended). | **Reason** (required). The offer becomes Cancelled; the driver's offer notice changes to "Job offer withdrawn". | "Offer withdrawn". | No; send a new offer. |
| **Remove from campaign** ("Remove this car from the campaign?") | Operations | Job Accepted or Running (never once the job or the campaign has ended). | **Reason** (required). The job becomes Cancelled and the car leaves the campaign. The driver is not told. | "Removed from campaign". | No. |

*Find cars* (opened by **Find cars**) takes the place of the campaign's own cars until **Close**. It has a **Usually drives in** choice of district, which applies at once, and a table **Drivers and cars to offer**. It says "Cars that already had an offer or a job here aren't listed", because they can't be offered this campaign again. It lists approved drivers with an active login who have said where they usually drive, each with an active car that is not already on this campaign and not booked on another campaign for overlapping dates. With no district chosen, every such driver is listed; with one, only drivers who chose it. Order: drivers who usually drive near the campaign first, then cars with the fewest current jobs first, then drivers with the fewest current jobs, then the most recent driving. Columns: **Driver** (opens the driver record), **Car** (plate, make, model), **Usual areas** (the districts near the campaign, with "Near this campaign" under them; otherwise the driver's own areas), **Jobs now** (the driver's offered, accepted and running jobs on open campaigns), **Action**. Empty message "No available drivers.", or with a district chosen "No available drivers for Wuse II." A district is near a campaign when its centre is within 2 km of the campaign's target areas, leaving out its excluded ones. It is a guide for choosing cars, not a condition for work or pay.

**Offer a job** opens the pop-up "Offer [driver] a job" with **Artwork** (only the campaign's artwork an offer can carry: approved and still matching its clean, checked file, decided by the server by the same rule the offer itself uses; preselected when there is only one; "No approved artwork" when none) and **Offer expires** (date and time, Nigeria time, after now and before the campaign's end). **Send offer** creates an Offered job: the driver gets the offer notice and email, and Customer Service may get a contact task (as in the job life cycle). The server refuses an offer when, for example, the car is already booked for those dates ("This car already has a job on some of these dates. Choose another car."), the list is out of date ("Find drivers again and choose a current recommendation."), or the campaign has no area or complete dates, or was paused by its budget in the meantime ("This campaign is paused by its budget. Resume it before offering jobs."). Success: "Offer sent to [driver]".

#### Artwork tab

A card for each artwork file, newest first, 25 a page: the picture, the file name, its QR scans, and its status: **Draft**, **In review**, **Approved** (in plain text), **Changes asked**, **Archived**. Compliance sees a **Review** button instead of the chip on artwork In review, which opens the Compliance artwork review (explained under Compliance). On a cancelled or ended campaign, artwork still In review shows neither button nor chip, because no decision can be made any more. A new design's card says "QR scans count under the design it replaces." Empty message "No artwork yet."

##### A new design

Once production has started, the advertiser can ask for a new design to replace one of the campaign's designs. One change runs at a time. While there is one, a **New design** panel stands above the cards with the two designs (a design only named "New design" isn't named again), the day it was asked for and its step:

| Step | Who acts next | What happens |
|---|---|---|
| **In review** | Compliance | Reviews the new design as any other artwork. **Ask for changes** closes the request with the reason, and the advertiser can send another. |
| **To price** | Finance | Presses **Write price** on the Money tab: printing, fitting and VAT. |
| **Priced** | Advertiser | Accepts the price, or withdraws. |
| **Awaiting payment** | Advertiser | Pays the new design's own invoice in full. |
| **Paid** | Operations | Presses **Start printing**. The request is listed under **New designs to print**. |
| **Printing started** | Operations, drivers, Compliance | Operations contacts each driver to fit the new design. A car without a wrap yet gets the new design straight away, within its usual 72 hours. The driver sends photos of it and says which design they show; the car changes when Compliance approves them. Until then it keeps earning on its old design. |
| **Finished** or **Closed** | Nobody | The advertiser can ask for another new design. |

The cars still to change are under **Jobs to fit** with the mark **Needs the new design** and no fit-by time; a job waiting for its first wrap reads "Fit the new design by <time>". The advertiser sees the steps in its own words and is told in the app and by email when the price is ready, when printing starts and when Operations closes the request, never which or how many cars have changed. If the campaign is cancelled or ends during printing, no more cars change and Operations finishes the change.

| Action (pop-up) | Offered to | When offered | What happens | Undo |
|---|---|---|---|---|
| **Start printing** ("Start printing the new design?") | Operations | The step is Paid and the campaign is neither cancelled nor ended. | The drivers whose cars change are told at once. New offers carry the new design. | No. |
| **Finish change** ("Finish this design change?") | Operations | Printing has started and no current offer or job is on the old design. | The change is finished, and the advertiser can ask for another. | No. |
| **Close request** ("Close this request?", **Reason** required, "The advertiser sees this.") | Operations | Printing has not started. Once the advertiser has accepted the price, only when no money is held for it and Finance has credited the invoice to zero, or the campaign was cancelled before an invoice was issued. | The request is closed and the design won't be printed. | No; the advertiser can ask again. |

**A car that doesn't change over.** The change can't be finished while a car is on the old design. Contact the driver first, and again. Removing the car from the campaign with **Remove from campaign** also lets the change finish, but it ends the driver's job and their pay from it, so it is a last resort.

#### Changes tab

Change requests still open, and any the campaign ended before, each in a panel named by what it asks for (**New dates**, **New budget**, **New dates and budget**, or **Free extra time**, given by Operations for a guarantee) showing the old and new dates or budget and the effect; a change waiting for funding carries the chip **Waiting for funding** and says who acts next and by when: "before the campaign ends, Mon 11 Jan, 00:00". **Funding needed** is what the driver pay limit lacks after what is spare, the limit today and the new total, or "None" when the limit covers it. **Guarantee becomes** names the new promise when shorter dates lower it, which only happens when the whole campaign becomes shorter than the promised days. When the dates get shorter and the guarantee is short, the panel shows the promise (**Guarantee stays**, or **becomes**) and **Still missing**: the car-days missing and the days that would be left. The advertiser's own changes are listed and tried before free extra time, which waits until their change of dates is finished. A change still open when the campaign ended or was cancelled has the chip **Not applied** and no buttons. One the campaign has changed after has the chip **Out of date**, asks for no funding and can only be rejected: Operations reads what to do next, everyone else that Operations must reject it. After that the advertiser can ask again. For free extra time only new campaign dates do this, not a new budget, and Operations can give it again at once on the Overview tab. Past decisions are not listed here; they are in Activity. Empty message "No change requests waiting." Nobody is told of a change decision by notice; the advertiser sees the result on their own campaign page, and free extra time only once it is applied.

| Action (pop-up) | Offered to | When offered | What happens | Messages | Undo |
|---|---|---|---|---|---|
| **Approve change** ("Approve change?", **Reason** required, "The advertiser sees this.") | Operations | A change waiting for a decision. | Applied at once if the campaign's funding covers any extra cost; otherwise it becomes Waiting for funding and appears on Finance's Advertiser payments > Funding tab under Changes waiting for funding. When Finance later approves funding, Cardvert checks waiting changes oldest first, free extra time last: it rejects one whose original details are no longer valid (with a fixed reason), applies those that still fit, and stops at the first valid change that still needs more funding. A later end date carries the campaign's jobs on and tells their drivers; the cost is their pay for the added weeks. If one or more jobs couldn't carry on, Operations gets a notice. | "Change approved" or "Change approved, now waiting for funding". | No. |
| **Reject change** ("Reject change?", **Reason** required, empty, "The advertiser sees this."; for free extra time "The company doesn't see this.") | Operations | A change waiting for a decision, and Waiting for funding. | The change is rejected; one waiting for funding no longer waits. | "Change rejected". | No. |
| **Apply now funding is in** ("Apply this change now?", the earlier reason filled in) | Operations | Waiting for funding, and the driver pay limit now covers it. For free extra time, only when the advertiser has no change of dates open. | Applies the change with the funding now available. | As Approve change. | |

#### Reports tab

The campaign's reports, newest first, 25 a page, in a table **Reports**: **Period** ("Sat 19 Dec – Fri 25 Dec"), **Report** (for example "Weekly report", "2-week report"), **Version** (only when some report was prepared again), **Status** (only when some report is not ready: **Ready** in plain text, **Preparing**, **Failed**), **Download** (**CSV** and **PDF** links on ready reports; shown to Operations and Customer Service). Weekly and final reports are made by themselves on the report schedule. Active users of an active company get **Report ready** in the app, and by email if the company allows notice emails. Custom reports send no **Report ready** notice. A rerun of the same weekly or final period does not repeat a notice already created for that user and channel.

Kinds in the **Report** column:
- **Weekly report**: the campaign from its first day through the latest seven-day checkpoint covered by that report. Only a report covering seven days or fewer reads "Weekly report"; a longer one is named by its length, for example "2-week report" or "10-day report".
- **Final report**: the campaign from its first day through the last day, or through cancellation if earlier.
- **Custom report**: a report the advertiser asked for on their own reports page, for dates they chose. It is listed here when it covers this campaign, including one the advertiser asked for across all their campaigns. Staff cannot ask for one; **Prepare again** does not apply to it.
- **Issued report**: a report from the earlier reporting system, made before the current schedule. It stays listed as it was and is never made again.

Operations has a **Prepare again** button above the table once the campaign has a report, or **Prepare report** when none is listed though the first is due (a week after the start, or at the campaign's end if that is sooner; on a cancelled campaign, any time after the start, because its final report covers up to the day it stopped). It asks for a fresh copy of the latest weekly or final report that is due, as a new version. The server accepts it only for a campaign stored as active, paused or cancelled, once a report is due and the daily figures are ready. On success: "The report is being prepared." While a request is unconfirmed the button reads **Check request**, and on coming back to the page: "Your last request may have gone through. Check the list first." When the server refuses, the message says why and nothing was requested: "No report is due yet, or its daily figures aren't ready. Try again once the first weekly or final report is due and its figures are in.", "This request was already used for another report. Refresh the page.", "This campaign can't be found. Refresh the page.", or for any other refusal the server's own words. A lost answer keeps "We couldn't confirm this request. Check the list before trying again.", because the request may still have gone through. Empty message "No reports yet."

#### Money tab

Explained under Finance.

#### Activity tab

The campaign's history of staff and system actions, newest first, 25 a page.

**Automatic and by hand.** Pausing, the move to Active and the move to Ended happen by themselves. Every other status change is a person's decision.
**Links to other pages.** Company record, driver records, Compliance artwork, installation and trip reviews, Customer Service (the advertiser's reply thread).
**How complete it is.** Complete. On the preview, payments use test keys (see Finance).
**Behind the screen.** Page `frontend/src/app/admin/campaigns/[campaignId]/page.tsx`; which actions apply `campaignActions` in `frontend/src/lib/staff/record-actions.ts`; server actions `frontend/src/app/admin/campaigns/actions.ts`, `frontend/src/app/admin/campaigns/[campaignId]/cancellation-actions.ts`, `frontend/src/app/admin/assignments/actions.ts`. Routes: `POST /api/v1/admin/campaigns/{id}/approve` and `/reject`; `POST /api/v1/admin/campaigns/{id}/production-start` (`record_production_start`, `production_can_start` in `app/services/billing/authority.py`); `POST /api/v1/admin/campaigns/{id}/budget-policy-resume`; cancellation (`request_campaign_cancellation`, `_answer_cancellation_requests`); `POST /api/v1/admin/complaints/{id}/keep-running` (`keep_campaign_running` in `app/services/complaints.py`); changes `POST /api/v1/admin/campaign-change-requests/{id}/approve|reject` (`decide_campaign_change`, `apply_waiting_changes` in `app/services/campaign_changes.py`); Find cars is offered by `offerable` on `GET /api/v1/admin/campaigns/{id}` (`offerable_campaign_clause` in `app/services/offer_eligibility.py`) and lists `GET /api/v1/admin/campaign-assignments/recommendations` (`list_assignment_recommendations`); Cars tab and Cars on jobs `GET /api/v1/admin/campaign-assignments?campaign_id=…&scope=current|running` (`current_job_or_offer_clause`, `running_job_clause` in `app/services/work_sources.py`); the change note reads `campaign-change-requests/pending` with `status=pending_admin` and `pending_funding`; re-run `POST /api/v1/admin/campaigns/{id}/reports/re-run` (`rerun_campaign_report` in `app/services/report_scheduling.py`; refusal words `RERUN_REFUSALS` in `frontend/src/app/admin/reports/report-actions.tsx`).

---

### Drivers

*Menu: Operations > Drivers, and Compliance > Drivers; address: /admin/drivers.*
**What it is for.** Every driver, with their stage, and the way in to add a driver.
**Who uses it.** All staff can read it. **Add driver** and **Send link** show for Operations.

**Lists and tabs.** Two tabs, **Drivers** and **Fleets**; they are left out while there are no fleets. **Drivers** is one table of every driver, whatever the stage. Search box **Name, phone, email or fleet** (with **Search**; a fleet's name finds its drivers) and filter **Status**, which applies at once; they work together. **Clear** appears when either is set. The table caption names the chosen status, for example "Available drivers".

| Status choice | Lists |
|---|---|
| **All** (default) | Every driver, including drivers at the **Can't take jobs** stage, which has no choice of its own. |
| **Applied** | Drivers with a pending application, or added by staff with no application yet. |
| **Approved** | Approved drivers whose login is not set up yet. |
| **Available** | Approved, login set up, no current job. |
| **On a job** | Drivers with an approved profile and an accepted or active job on a campaign that has neither ended nor been cancelled. A paused campaign still counts. |
| **Needs renewal** | Approved drivers whose documents or car are not currently approved, with the reasons under the chip. |
| **Suspended** | Drivers whose status is Suspended. |
| **Not approved** | Drivers whose status is Not approved. |

**Suspended** and **Not approved** choose by the driver's status, the others by the stage, so a driver whose login was suspended or turned down while the application is still open is listed under both Applied and Suspended (or Not approved).

| Column | What it shows |
|---|---|
| **Driver** | The name; opens the driver record. |
| **Phone** | The phone number, or a dash. |
| **Usual areas** | The districts the driver usually drives in, or a dash. |
| **Status** | The stage as a chip (**Applied** in gold, **Available** and **On a job** in green, **Suspended** and **Not approved** in red, **Approved**, **Needs renewal** and **Can't take jobs** plain), with a second line where the chip does not say everything. A driver suspended or not approved while their application is still open shows the **Suspended** or **Not approved** chip with "Application still open" under it. For **Applied**, what the application waits for, in this order: "Ready for review" (the identity and bank details wait for Compliance), "Waiting for Finance's bank check", "Car ready for review", or "Waiting for the driver's documents" when it is in none of those review lists; when those lists could not be read in full, "Since <day>" (the day the driver's profile was made) instead. For **Approved**, the login: "Link sent <day>", "Link expired" or "Not set up". For **Needs renewal**, the reasons, a line each: "Licence expired", "Document expired", "New documents waiting for review", "New documents not accepted", "Checks incomplete", and for the car "Car approval expired", "Car waiting for review", "Car documents not accepted" or "No approved car". For **Can't take jobs**, "Login turned off". |
| **Campaign** | The driver's current job: the campaign (opens the campaign's Cars tab), with the plate under it, then "Since <day>" (the job's start) or "Not started" (an accepted job). A dash with no current job. |
| **Action** | **Send link** or **Resend link**, for Operations (below). Left out when no row on the page offers it. |

The **Fleets** tab lists every fleet, with drivers or without, 25 a page: **Fleet**, **Contact** (name and email), **Phone**, **Status** (**Waiting for bank check**, **Active** in plain text, **Suspended**) and, for Operations and Compliance, **Suspend fleet** or **Restore fleet**. The search, the Status filter and **Add driver** are on the Drivers tab only. Each tab keeps its place while the other is open. When the fleets can't be read, the tab stays and says "Couldn't load fleets."

Order: newest added first, 25 a page. Empty messages: "No drivers yet.", "No drivers with this status." and "No match for …" (a search). A search that finds nothing also offers "Search cars for '<text>'", which opens Cars with the same search, since a plate is found there.

**Actions**

| Action | Offered to | When it is offered | What happens | Messages | Undo |
|---|---|---|---|---|---|
| **Add driver** | Operations | Always. | Opens Add driver. | | |
| **Send link** / **Resend link** ("Send a setup link to [driver]?" or "Send a new setup link to [driver]?", showing the email; confirm **Send link**) | Operations | On an Approved driver with an application whose login is not set up and whose link has not been used, including one at **Needs renewal** (they need the login to renew) or at **Can't take jobs** because their fleet is not active. It reads Send link when no link was ever sent (for example email was not working at approval). | Emails a new set-up link (works once, for 24 hours); any earlier link stops working. | "Setup link sent to [driver]". | Send again. |
| **Suspend fleet** ("Suspend [fleet]?") | Operations, Compliance | On the Fleets tab, on an Active fleet. | Asks for a **Reason**. It is for the whole fleet: none of its drivers can take jobs or start trips. A running trip can finish, and earned pay is still sent. The owner is emailed. | "[fleet] suspended". | Restore fleet. |
| **Restore fleet** ("Restore [fleet]?") | Operations, Compliance | On the Fleets tab, on a Suspended fleet, so one with no drivers left can be restored. | As on the driver record's Fleet panel. | "[fleet] restored". | Suspend fleet. |

**Links to other pages.** Driver record; campaign Cars tab.
**How complete it is.** Complete.
**Behind the screen.** `frontend/src/app/admin/drivers/page.tsx`; `GET /api/v1/admin/drivers` (`app/api/v1/driver_profiles.py`, `list_driver_profiles` in `app/services/drivers.py`, stages from `driver_stage_expression`); link `POST /api/v1/admin/driver-applications/{id}/account-setup` (`issue_account_setup` in `app/services/driver_account_setup.py`).

---

### Driver record

*Menu: none; address: /admin/drivers/[driverId].*
**What it is for.** One driver: progress, details, documents, cars, jobs, trips and pay, with the actions each department takes.
**Who uses it.** All staff can read it. Operations edits details, adds and manages cars, offers and cancels jobs, sends set-up links, suspends and restores. Compliance reviews and can suspend and restore. Finance checks bank details and makes pay deductions. Customer Service verifies phone numbers.

#### The header

The driver's name, with their stage as a chip beside it and the phone under it. The Back link returns to the page the person came from (see [Going back from a record](#going-back-from-a-record)); opened directly, it goes to **Drivers** for a person whose workspaces include Operations, otherwise to their own home. The progress line (titled for screen readers "Driver progress"): **Applied**, **Bank check**, **Approved**, **Available**, **On a job**. Each step is done, current or later, and the pin stands on the next step, marked "Not yet"; Applied counts as done once the driver has sent their details, and Bank check once Finance has checked the account. Under an applicant's phone number is what they wait for, in the words of their row on Drivers: "Ready for review", "Waiting for Finance's bank check", "Car ready for review" or "Waiting for the driver's documents". Until they have sent both their details and their car, the header offers no review or bank check. The chip is left out where the line itself says the stage: a driver **On a job**, and an applicant who has not sent everything. A driver who is **Suspended**, **Not approved**, **Needs renewal** or **Can't take jobs** shows the chip and no line, with the reasons under the name, one a line. On a phone the line shows on **Overview** only, and the other tabs always show the chip. Tabs: **Overview**, **Documents**, **Cars**, **Jobs**, **Trips**, **Payments**, **Activity**.

#### Header actions

The main button is the first that applies, in this order: **Review**, **Check bank details**, **Resend setup link**, **Offer a job** (not as the main button when the driver is already on a job), **Restore driver**. Up to two other actions are named buttons; three or more go under **More**. On the preview, a driver on a job showed only **More**.

| Action (pop-up title) | Offered to | Read only for | When it is offered | What it asks, and what happens | Messages | Undo |
|---|---|---|---|---|---|---|
| **Review** | Compliance | others | The person waits for review with a checked bank account, or a car waits for review; the application is complete or the driver approved. | Opens the Compliance driver or car review page (explained under Compliance). | | |
| **Check bank details** ("Check bank details") | Finance | others | The driver's current bank account has not been checked; the application is complete or the driver approved. | **Show bank details** shows **Bank**, **Account name** and **Account number** (each time is logged), then **Test-transfer reference** (required). **Mark as checked** can't be pressed before that. It records the check; the person then waits for Compliance's identity review. Nobody is told. | "Bank details checked". | No. |
| **Resend setup link** ("Resend setup link?", showing the email; confirm **Send link**) | Operations | others | Approved driver with an application whose login is not set up and whose link has not been used, whether or not their documents and car are still current. A suspended or not-approved driver gets none. | As Send link on the Drivers list. | "Setup link sent to [driver]". | Send again. |
| **Offer a job** ("Offer [driver] a job"; confirm **Send offer**) | Operations | others | Driver approved and login set up. | **Campaign** (only campaigns a job can be offered on, by the same rule the server applies to the offer: approved, active or paused but not paused by its budget, not past its end, with a start and end date, complete pay terms in effect, a target area and at least one artwork an offer can carry; the first 100), **Car** (the driver's active cars; preselected when only one), **Artwork** (the chosen campaign's artwork an offer can carry, as on the campaign page), **Offer expires** (Nigeria time). Creates an Offered job, with the same notices as on the campaign page. An approved campaign that has not started yet can be chosen. If the campaign changed after the form opened, the server refuses with the reason. | "Offer sent to [driver]", or the reason, for example "This campaign is paused by its budget. Resume it before offering jobs." | Withdraw offer. |
| **Edit details** ("Edit details"; confirm **Save**) | Operations | others | Driver not Not approved. | **Licence number**, **Country** and **Usual areas** (tick at least one district). Saves them. | "Details saved". | Edit again. |
| **Add car** ("Add car") | Operations | others | Driver not Not approved, and not while their application is still open (an applicant sends their own car). Also a button above the Cars tab table, shown on the same condition. | **Plate number**, **Make**, **Model**, **Year** (required, 2010 or newer), **Colour**, **Plate country** (Nigeria unless changed). For a driver who came through an application the car waits: the driver sends its papers in Profile and Compliance checks them. For any other driver the car is Active at once, with no approval (see the gaps). | "[plate] added", or "[plate] added. The driver sends its papers in Profile." | Retire. |
| **Add to a fleet** ("Add [driver] to a fleet"; confirm **Add to fleet**) | Operations | others | Driver in no fleet and not Not approved, while there is an Active fleet. | **Fleet** and a **Reason**. The same act as **Change fleet** (below), with the same effects on their cars and pay. | "Fleet changed for [driver]". | Change fleet. |
| **Don't approve** ("Don't approve [driver]?") | Operations, Compliance | Finance, Customer Service | The application is still open, complete or not. | No fields. The pop-up says "This closes the application for good. The driver isn't told." The application closes for good and the driver becomes **Not approved**. Nobody is told. | "[driver] not approved". | No. |
| **Suspend driver** ("Suspend [driver]?") | Operations, Compliance | Finance, Customer Service | Driver approved (status active). | No fields. The pop-up says "They can't take jobs or start trips until restored. A running job isn't cancelled." The driver becomes Suspended. Running jobs keep running but the driver cannot start trips; no offer or job start is accepted. Nobody is told. | "[driver] suspended". | Restore driver. |
| **Restore driver** ("Restore [driver]?") | Operations, Compliance | Finance, Customer Service | Driver Suspended. | No fields. Only an approved driver can be restored (a suspended applicant is refused): they are approved again at once. If their documents or car are not currently approved, they show as **Needs renewal** and cannot take jobs until they renew. | "[driver] restored", or "[driver] restored. Can't take jobs yet:" with the reasons. | Suspend again. |
| **Verify phone number** ("Verify phone number"; confirm **Verify**) | Customer Service | others | The driver asked to verify their phone number in their app within the last 10 minutes and it is still waiting. | **Code received** (the six digits the driver texted to Terrax) and **Sent from** (the number the text came from, with the country code). If both match, the driver's phone is marked verified. | "Phone verified", or a refusal if the code is wrong, used or expired. | No. |
| **Painting done** ("Record [driver]'s free car painting?") | Operations | others | The driver has earned a free car painting that is not recorded yet. | The pop-up says how many campaigns earned it. **Date done** (required; from the day the driver joined to today). Records the painting; the driver's count drops by 12. Nobody is told. | "Free car painting recorded for [driver]", or "This painting is already recorded." when someone else did it first. | No. |

#### Overview tab

The driver's details: **Email**, **Usual areas**, **Licence number**, **Login** (only when it isn't active: "Turned off", "Link sent date", "Link expired", "Not set up"), **Completed campaigns** ("7 of 12 for a free car painting", and after the first one "7 of 12 for the next free car painting (1 done)", with "Free car painting earned" under it while one is owed; a campaign counts once it or the driver's job on it has ended, if that job started and was not cancelled; a campaign cancelled later still counts for a job that had already ended; left out for a driver at Applied or Not approved), **Open messages** (the number of the driver's open conversations; a link to the Inbox, limited to that driver, for Customer Service; left out at 0). A **Current job** panel when the driver has a running job: **Campaign** (opens the campaign record), **Car**, **Since** (the job's start date). A driver on the On a job stage whose job is only Accepted shows no Current job panel.

A **Fleet** panel says who is paid for the driver's jobs: the fleet's **Company**, **Contact**, **Phone** and **Email** with a chip when it is **Waiting for bank check** or **Suspended**. The company opens Drivers > **Fleets**, where a fleet is suspended. A driver in no fleet has no such panel: Operations puts them in one with **Add to a fleet** in the header. If their own account is still owed pay, Finance sees a **Bank details** panel with **Add bank details**.

| Action (pop-up title) | Offered to | When it is offered | What it asks, and what happens | Messages |
|---|---|---|---|---|
| **Change fleet** ("Change [driver]'s fleet") | Operations | Driver in a fleet and not Not approved. | **New fleet** (the other active fleets, and **No fleet: the driver is paid**) and a **Reason**. Refused, with the cause, while the driver has a job offer, a job or a trip, or while their papers or a car's are in review. An applicant who sent their papers but no car yet can't be moved until they send the car and their papers are decided. Pay from jobs already accepted still goes to whoever was agreed then. Their cars are retired: Operations adds them again with **Add car** and the driver sends new papers; an applicant sends their car again from their application link instead. A driver who leaves a fleet must add their own bank details in Profile ("Bank details missing" until they do). The driver is emailed. | "Fleet changed for [driver]". |
| **Restore fleet** ("Restore [fleet]?") | Operations, Compliance | The fleet is Suspended. Also on Drivers > **Fleets**, so a fleet with no drivers left can be restored. | A **Reason**. Its drivers can take jobs again, and drivers whose checks were finished meanwhile become approved. The owner is emailed. | "[fleet] restored". |
| **Finish restoring** | Operations, Compliance | The fleet is Active and some of its drivers have passed their checks but are still waiting, because a restore stopped part way. | A **Reason**. Makes those drivers approved. | "[fleet] restored". |
| **Add bank details** ("Add [driver]'s own bank details") | Finance | A driver is still owed pay of their own from before they joined a fleet. | **Bank**, **Account number**, **Account name** and **Test-transfer reference**. Finance sends the test transfer first: the account counts as checked. The driver is emailed, and the first payment to it is made by a person. | "Bank details added for [driver]". |

#### Documents tab

An **Identity** panel with the review chip (**Not sent**, **In review**, **Approved**, **Changes asked**, **Expired**): **NIN** (masked), **Decided** (date of the last decision, once there is one), **Changes asked** (the reason, when changes were asked), **Bank** ("Checked", "Waiting for bank check", or "None: [fleet] is paid"), and each document with what there is to say of it, a line each (the reason changes were asked, "Expires date" or "Expired date", else "On file"). A **Cars** panel: each car submission with **Approved until date**, **Approval expired** (red) once that has passed, **Documents expired** (red) when its papers were out of date before it was ever approved, or its review chip, with the make and model (or the reason changes were asked). Empty message "No car documents yet." Before an applicant has sent everything the tab says only "No documents yet."

#### Cars tab

A table **Cars**: **Plate**, **Car** (such as "Toyota Corolla 2019, black"), **Status** (the same words as on [Cars](#cars): **Active**, **In review**, **Waiting for documents**, **Approval expired**, **Suspended**, **Retired**), **Approved until**, and for Operations **Action**. An **Add car** button sits above the table when Add car is offered in the header.

| Action (pop-up) | Offered to | When offered | What happens | Messages | Undo |
|---|---|---|---|---|---|
| **Suspend** ("Suspend [plate]?") | Operations | Car Active. | The pop-up says "No new trip can start with this car until it's restored. A running job isn't cancelled." The car becomes Suspended. A running job is not cancelled and the driver's stage does not change, but no new trip can start with this car. Nobody is told. | "[plate] suspended". | See Restore. |
| **Retire** ("Retire [plate]?") | Operations | Car Active. | The car becomes Retired, with the same effects. | "[plate] retired". | See Restore. |
| **Restore** ("Restore [plate]?") | Operations | Car Suspended or Retired. | The car returns to Active when its latest documents are approved, still in date and match its details; otherwise it waits for documents. If it was the last approval a pending application needed, the application is approved and the applicant gets the account set-up email. | "[plate] restored", or "[plate] restored. Waiting for documents." | Suspend or Retire again. |

The actions are links in the row, with the plate in their screen-reader name.

#### Jobs tab

Every job of the driver, 25 a page, in a table **Jobs**: **Campaign** (opens the campaign's Cars tab), **Car**, **Status** (**Offer sent**, **To fit** or **Late** with "Fit by <day, time>" under it, **Accepted**, **Running** in plain text, **Declined**, **Expired**, **Cancelled**, and **Ended** for an offered, accepted or running job once its own end or the campaign's end date has passed; a running job on a paused campaign shows **Campaign paused** in gold, one whose car can't start new trips **New trips stopped** in red with why, and one whose car hasn't driven for a week **Not driving 7+ days** in red with when it last drove), **Dates** ("Offered Fri 4 Dec" until it starts, "Since Fri 4 Dec" while it runs, then the days it ran, "Fri 4 Dec – Sun 27 Dec"; one that never started reads "Offered Fri 4 Dec", and when it was over on a later day also what became of it, such as "Offered Fri 4 Dec, declined Sun 6 Dec"; a job that ends before its campaign says so under it, such as "Ends Mon 11 Jan" and "Stopped by driver"), and for Operations **Action**: **Withdraw offer** on Offered jobs and **Remove from campaign** on Accepted and Running jobs, exactly as on the campaign Cars tab. An Ended job has no actions.

#### Trips tab

First, for each payee paid too much, "[driver or fleet] was paid ₦X too much for this driver's jobs. It comes off their later pay for these jobs." The **Payments** tab shows the same lines. A table **Trips**, newest first, 25 a page: **Date** (the trip's start day), **Campaign** (opens the campaign record), **Pay** (the trip's final pay, with "₦X already deducted" under it when staff took money off), **Trip review** (the trip's review, if any: **In review**, **Problem confirmed**, **Cleared**; the column is left out when no trip on the page has one, and says "Unavailable" when the reviews can't be read; Compliance and Customer Service can click it to open the trip review, explained under Compliance), and **Action**: **Deduct** for Finance, **Recalculate** for Super Admin (the system tools permission).

**Deduct** pop-up ("Deduct from this trip"):

- *When it is offered:* to Finance, on a trip whose pay entry still exists (waiting, available or already paid; not cancelled or reversed).
- *What it shows and asks:* the trip day and campaign, then "Pay ₦…" and "₦… already deducted" when there was one, a line each; **Amount (₦)** (required, above zero, to the kobo); **Day** (only for a trip that ran past midnight: the Nigeria day to take the money from); **Reason** (required, 3 to 500 characters).
- *What happens on confirm:* a deduction of that amount is recorded against the trip's pay, dated the chosen day. A payment that holds the trip and has not been sent yet is cancelled and made again without it. If cash already paid plus pay used to settle the driver's debts, less recovery already collected for the trip, exceeds the revised earnings, the remaining excess is money owed back and can be taken from later pay. The driver is not told.
- *Messages:* "₦… deducted"; "This trip ran past midnight. Choose the day to deduct from."; "Choose a day the trip ran on."; "This trip's pay can no longer be changed."; "This deduction was already recorded with other details."
- *Undo:* none in the portal.

**Recalculate** pop-up ("Recalculate this trip?"):

- *When it is offered:* to Super Admin, on every listed trip (each already has pay worked out).
- *What it shows:* the trip's start and campaign; **Recalculate** confirms.
- *What happens on confirm:* three steps in order. 1: rechecks the route (distance, areas, quality and the suspicious-trip checks); this can open a new suspicious-trip flag (the driver is told "Trip pay on hold"), remove an open undisputed flag from the route checks no longer found, and give an open, undisputed flag from the route checks a new date if the same check still finds a problem. 2: re-estimates the trip's views. 3: reads the trip's pay. Pay, once worked out, is never rewritten here: if the trip's location record and pay terms are unchanged, the existing pay is shown as it was; if they differ, the step is refused. To change a trip's pay, Finance uses **Deduct** or a correction order. The route and view steps are recorded in Activity.
- *Messages:* on success what each step gave, for example "Trip recalculated. Estimated views: 3,200. Trip pay: ₦1,800.00 for 1 h in the campaign area. Status: Waiting." (**Waiting**: worked out, not yet released; **Ready for payout**: released, not yet paid; **Paid**: reached the driver). On a refusal "That didn't work. Try again." with the steps already finished; those steps stay done.
- *Undo:* none; it can be run again.
- *Behind the screen:* `processTripAction` in `frontend/src/app/admin/payouts/actions.ts`; `POST /api/v1/admin/trips/{trip_id}/recompute-analytics` (`app/services/trip_analytics.py` `recompute_trip_analytics`, `replace_open_fraud_flags`), `estimate-impressions`, `calculate-payout` (`app/services/payouts/engine.py` `calculate_trip_payout`, write-once).

#### Payments tab

Explained under Finance.

#### Activity tab

The driver's history of staff and system actions, newest first, 25 a page.

**Links to other pages.** Compliance driver, car and trip reviews; campaign records; Customer Service inbox.
**How complete it is.** Complete. On the preview, bank checks and payments use test keys.
**Behind the screen.** Page `frontend/src/app/admin/drivers/[driverId]/page.tsx` (with `bank-check-fields.tsx`); which actions apply `driverActions` in `frontend/src/lib/staff/record-actions.ts`; stage words and steps `frontend/src/lib/staff/driver-stages.ts`; actions `frontend/src/app/admin/drivers/actions.ts`, `frontend/src/app/admin/fleet-actions.ts`, `frontend/src/app/admin/drivers/phone-verification-actions.ts`, `deductAction` in `frontend/src/app/admin/payouts/actions.ts`. Routes: `PATCH /api/v1/admin/drivers/{id}` (status needs `drivers.status`, other fields `drivers.manage`; `update_driver_profile`, `_check_status_transition`, `_restore_applicant`); `POST /api/v1/admin/drivers/{user_id}/vehicles` and `PATCH /api/v1/admin/vehicles/{id}` (`app/services/vehicles.py`, `_require_vehicle_activation`); `POST /api/v1/admin/payees/bank-account-versions/{id}/payout-verification`; `POST /api/v1/admin/drivers/{id}/phone-verification` (`record_phone_verification` in `app/services/contacts.py`); `POST /api/v1/admin/earnings-ledger/{entry_id}/negative-adjustments` (`record_negative_adjustment` in `app/services/payout_adjustments.py`).

---

### Add driver

*Menu: Operations > Drivers > Add driver; address: /admin/drivers/new.*
**What it is for.** Starting an application on a driver's behalf, exactly as if they had applied themselves.
**Who uses it.** Operations and Super Admin. Anyone else sees "This belongs to Operations".

**Fields.** **Full name**, **Email**, **Phone** (optional) and **Usual areas** (tick at least one district). A field left out is named under it, such as "Enter a full name." or "Choose at least one area.", and the page moves there. The Back link returns to the page the person came from, or, opened directly, to **Drivers**.

**Actions**

| Action | Offered to | What happens | Messages | Undo |
|---|---|---|---|---|
| **Add driver** | Operations | Creates a login waiting for set-up, a pending driver profile and a pending application, and emails the driver the standard link to continue their application ("Continue your Terrax Media driver application", valid for 24 hours). The page then opens the new driver's record at the Applied step. The driver finishes through Apply and then goes through Finance's bank check and Compliance's reviews like anyone else. | "Application link sent to [email]"; "That email already has a login."; "Email isn't set up, so the application link can't be sent." | Not from the portal. |

**How complete it is.** Complete; it needs email to be working.
**Behind the screen.** `frontend/src/app/admin/drivers/new/page.tsx` and `add-driver-form.tsx`; `addDriverAction` in `frontend/src/app/admin/fleet-actions.ts`; `POST /api/v1/admin/drivers` (`admin_add_driver` in `app/api/v1/driver_profiles.py`, using `submit_driver_application` and `issue_driver_application_access` in `app/services/driver_applications.py`).

---

### Cars

*Menu: Operations > Cars, and Compliance > Cars (which opens with **Status** set to **Approval expired**); address: /admin/cars.*
**What it is for.** Every car: its driver, the campaign it is on now, its status and how long its approval lasts. A car's place on a campaign is a job, listed on [Jobs](#jobs); trips that stop reporting are on [Tracking](#tracking).
**Who uses it.** All staff can read it. Operations can restore a suspended or retired car here; every other car change is on its driver's Cars tab. There is no page for one car: a plate opens its driver's Cars tab.

**Lists and tabs.** One table of cars, with no tabs. A search box **Plate, make or model** (with **Search**) and the filter **Status**, which applies at once, work together; **Clear** appears when either is set. 25 a page.

| Status choice | Lists | Order |
|---|---|---|
| **All** (default) | Every car. | Newest added first. |
| **Active** | Cars in that status. | Newest added first. |
| **In review** | Cars ready for Compliance to review: the same cars as Reviews with Type **Cars**. A car in review status whose documents are not ready for review is not listed here; under the other choices it shows **Waiting for documents**. | Most recently sent for review first. |
| **Approval ends in 14 days** | Active cars whose approval ends after now and within the next 14 days. | Soonest end first. |
| **Approval expired** | Cars whose approval end date has passed: still Active ones the car approval expiry check has not yet reached, and those the check (every 5 minutes) has moved back to in review status. A car leaves the list when a new approval is given, or when it is suspended or retired. | Earliest end first. |
| **Suspended**, **Retired** | Cars in that status. | Newest added first. |

| Column | What it shows |
|---|---|
| **Car** | The plate (opens the driver's Cars tab), with the car under it, such as "Toyota Corolla 2019, black". |
| **Driver** | The driver's name. |
| **Campaign** | The car's current job, accepted or running, on an open campaign (opens the campaign's Cars tab), with "Since <day>" (the job's start) or "Not started" under it; a dash when the car has no current job. |
| **Status** | The car's status: **Active** (plain text), **In review** (gold), **Suspended** (red), **Retired**. A car whose approval end date has passed shows **Approval expired** (red) instead, whether it is still Active or the expiry check has moved it back to in review status, so every car with that chip is in the **Approval expired** list; once its new documents are with Compliance it shows **In review**. A car in review status that is not ready for Compliance (no documents sent, documents sent back for changes, or its driver not approved) and whose approval has not expired shows **Waiting for documents** (plain) instead of In review; when the page cannot read the In review list in full it shows **In review**. |
| **Approved until** | The car's approval end date (on a phone "Approved until" and the date), or a dash. |

For Operations an **Action** column shows **Restore** on Suspended and Retired cars; it is left out when the page has none. Empty messages: "No cars yet.", "No cars with this status.", "No match for …" (a search), "No approvals end in the next 14 days.", "No active car's approval has expired."

**Statuses.** As in the car life cycle.
**Actions.** **Restore** ("Restore [plate]?"), as on the driver record's Cars tab: the car returns to Active when its latest documents are approved, still in date and match its details, otherwise it waits for documents. Message: "[plate] restored", or "[plate] restored. Waiting for documents."
**Automatic and by hand.** The car approval expiry check (every 5 minutes) ends each approval whose date has passed and moves the car from Active back to in review status (see the car life cycle). A running job on such a car is listed on Jobs with **Status** **Car approval expired**, where Operations can remove the car from the campaign.
**Links to other pages.** Driver records (Cars tab), campaign records (Cars tab).
**How complete it is.** Complete.
**Behind the screen.** `frontend/src/app/admin/cars/page.tsx` (`CHOICES`, `listQuery`); `GET /api/v1/admin/vehicles` (`approval_ends_within_days=14` for Approval ends in 14 days and `approval_expired=true` for Approval expired, which the server refuses to combine; `list_admin_vehicles`, `_approval_filters` in `app/services/vehicles.py`).

---

### Jobs

*Menu: Operations > Jobs; address: /admin/jobs.*
**What it is for.** Every current job across all campaigns, and the job problems Operations follows: offers not yet answered, jobs to fit, jobs ready to start, cars not driving and cars whose approval expired. Under the title the page says "A job is one car on one campaign."
**Who uses it.** All staff can read it. Operations (and Super Admin) start jobs, withdraw offers and remove cars from campaigns; the buttons show only for staff who can manage jobs.

**Lists and tabs.** One table, with no tabs. A search box **Driver, plate or campaign** (with **Search**) and the filter **Status**, which applies at once, work together; **Clear** appears when either is set. 25 a page. Five choices show their number in brackets when above 0, for example "Ready to start (2)"; with a search typed, each number counts the jobs that choice would list with that search.

| Status choice (address value) | Lists | Number in brackets |
|---|---|---|
| **All current** (default, none) | Jobs Offered and not expired, Accepted or Running, on campaigns neither ended nor cancelled; a paused campaign's jobs are included. | None. |
| **Offer sent** (`offer_sent`) | Offers not yet answered: Offered, the expiry time not passed (or none), on a campaign neither ended nor cancelled. | The same rule as the Dashboard's **Offers waiting**, so without a search the two always match. |
| **To fit** (`to_fit`) | The jobs counted as **Jobs to fit**: accepted, on an open campaign, with no installation photos sent or only photos that were not approved; and the cars still to change to a new design. Late ones come first. | Without a search, the same count as the Dashboard's **Jobs to fit** chip. |
| **Ready to start** (`to_start`) | The jobs counted as **Jobs ready to start**: accepted, with an approved set of installation photos, on an open campaign whose start date has come (see the Dashboard). | Without a search, the same count as the Dashboard's **Jobs ready to start** chip. |
| **Running** (`running`) | Running jobs: Running and not past the job's own end, on a campaign that is Active, not paused and not past its end date (the rule of "cars on running jobs"). | None. |
| **Not driving 7+ days** (`not_driving`) | Running jobs with an open 7 day inactivity flag, except jobs on a paused campaign, or one whose price is owed or whose funding isn't approved (no trip can start there). | Without a search, the same count as the Dashboard's **Jobs to check** row. |
| **Car approval expired** (`car_approval_expired`) | Running jobs whose car's approval end date has passed. | Without a search, the same count as the Dashboard's **Jobs to check** row and the Overview's "car approvals expired on a running job". |

| Column | What it shows |
|---|---|
| **Driver** | The driver's name; opens the driver record's Jobs tab. |
| **Car** | The plate. |
| **Campaign** | The campaign; opens its Cars tab. |
| **Status** | The state and the lines under it, one fact each, from the table below. |
| **Action** | The row's one button, for staff who can manage jobs; empty when the row has none. |

| A row that is | Chip | Line under it | Action |
|---|---|---|---|
| An offer | **Offer sent** | "Expires <day>" | **Withdraw offer** |
| Accepted and still to be fitted, in any list | **To fit** (gold), or **Late** (red) once its time has passed | "Fit by <day, time>", or "Fit the new design by <day, time>" when a new design is being printed, with what holds the fitting up, if anything, in the Dashboard's words: money before the time, the rest after it | None |
| Accepted and able to start now | **Accepted** (gold) | "Photos approved <day>" | **Start job** |
| Accepted, fitted, but not able to start | **Accepted** (gold) | What it waits for, money first, in the Dashboard's words, for example "Driver pay limit too low. Finance raises it on the Money tab", "Photos expired" or "Car approval expired"; "Couldn't check if it can start" when the check cannot be read | None |
| Running | **Running** (plain text) | "Since <day>" | None |
| Running, on a paused campaign | **Campaign paused** (gold) | "Since <day>" | None |
| Running, when its car can't start new trips | **New trips stopped** (red) | Why, for example "Waiting for the advertiser's payment" | None |
| Any accepted or running job that ends before its campaign | As above | Two more lines, "Ends <day>" and why, as on the campaign's Cars tab | As above |
| Running with an open inactivity flag (on any choice) | **Not driving 7+ days** (red), **Campaign paused** (gold) when the campaign is paused, or **New trips stopped** (red) with why | "Last drove 41 days ago", or "Not driven since the job started" | **Remove from campaign** |
| Listed under **Car approval expired** | **Car approval expired** (red) | "Ended <day>" (the day the car's approval ended) | **Remove from campaign** |
| Waiting for a [new design](#a-new-design), in any list | The job's own chip, and **Needs the new design** (gold) | The job's own line; also "Photos not approved, waiting for new ones" when Compliance sent photos of it back | The job's own button |

Empty messages: "No current jobs.", "No offers waiting for an answer.", "No jobs are waiting to be fitted.", "No jobs are ready to start.", "No jobs running.", "No car on a running campaign has gone 7 days without driving.", "No running job has a car whose approval expired." and, after a search, "No match for …"

**Statuses.** As in the job life cycle.

**Actions**

| Action (pop-up) | Offered to | When offered | What happens | Messages | Undo |
|---|---|---|---|---|---|
| **Start job** ("Start [driver]'s job?") | Operations | An accepted job the server says can start now. | As on the campaign Cars tab: the job becomes Running, money is set aside for it, and the campaign becomes Active if it was Approved. It leaves Ready to start. Nobody is told. | "Job started", or the reason it cannot start. | Remove from campaign (on the campaign Cars tab). |
| **Withdraw offer** ("Withdraw this offer?", with driver, plate and campaign) | Operations | Every offer. | **Reason** (required). The offer becomes Cancelled and leaves the list and the Offers waiting figure; the driver's offer notice changes to "Job offer withdrawn". | "Offer withdrawn". | No; send a new offer. |
| **Remove from campaign** ("Remove this car from the campaign?", with driver, plate and campaign) | Operations | Rows marked Not driving 7+ days or Car approval expired. | **Reason** (required). The job becomes Cancelled, as on the campaign Cars tab, and leaves the list. The driver is not told. | "Removed from campaign". | No. |

**Automatic and by hand.**
- *Not driving 7+ days:* the inactivity check (every 5 minutes) opens a flag when a running job has had no verified trip for 7 days since its last verified trip (or since the job started). Operations staff get an in-app notice "No trips for 7 days" ("No verified trips were recorded for this job for 7 days. Follow up with the driver."). While the campaign's price is owed or no funding approval is in force, no flag is opened and nobody is told. The flag closes by itself when a new verified trip arrives. The driver is not told.
- *Car approval expired:* the car approval expiry check (every 5 minutes) ends the car's approval; the job stays Running until someone removes the car, but no new trips can start. Nobody is told.
- *To fit:* the time is worked out from when the driver accepted. Nothing happens by itself when it passes. The job leaves the list when the driver sends installation photos, and comes back with the same time if they are not approved and no earlier set was.
- *Ready to start:* the automatic start (every 5 minutes) starts ready jobs; the rest stay listed with what they wait for.
- *Offer sent:* an offer leaves when the driver answers, it is withdrawn, or its expiry time arrives.
**Links to other pages.** Driver records (Jobs tab), campaign records (Cars tab). The Dashboard's **Offers waiting** and **Jobs to check**, the Overview's two job lines and its **Jobs to fit** and **Jobs ready to start** rows open this page with the matching Status.
**How complete it is.** Complete.
**Behind the screen.** `frontend/src/app/admin/jobs/page.tsx` (`LISTS`, `rowState`); `GET /api/v1/admin/campaign-assignments?scope=current|open_offers|running` and `?attention=jobs_to_fit|jobs_to_start|inactive_car|car_approval_expired` (clauses in `app/services/work_sources.py`, `open_offer_clause` for Offer sent); readiness `GET /api/v1/admin/campaign-assignments/{assignment_id}/readiness`, words `jobBlocker` in `frontend/src/lib/assignments/start-message.ts`; actions `startJobAction`, `cancelJobAction` in `frontend/src/app/admin/assignments/actions.ts` with `job-cancel-dialog.tsx`; inactivity `app/services/assignment_activity.py`.

---

### Tracking

*Menu: Operations > Tracking; address: /admin/tracking.*
**What it is for.** Trips whose driver's app has stopped reporting, and the Operations tracking alert about them.
**Who uses it.** All staff can read it. Operations (and Super Admin) mark alerts followed up.

**Figures.** The number beside **Tracking** in the menu counts open Operations tracking alerts (usually 0 or 1), not trips.

**Lists.** The page reads up to 100 open Operations alerts, oldest first; when more are open, a line says "Showing the oldest N of M alerts." First, only when there are any, a panel **Alerts** with a row for each other open Operations alert: its name, its reason, "Raised <time> ago" and **Mark followed up**. Then the panel **Trips not reporting**, with "Alert raised <time> ago" for the open "trips have not ended properly" alert (and, when every trip reports again, "It stays open until it is marked followed up.") and its **Mark followed up** button when there is one. The table lists trips still running with no location for 30 minutes, or ended but not closed after the grace period, whether or not an alert is open, 25 a page. Columns: **Driver** (opens the driver's Trips tab), **Car**, **Campaign** (opens the campaign record), **Started**, **Last location** ("2 hours ago", or "No location yet"). Empty: "Every trip is reporting its location."

**Statuses.** Tracking alert wording: Operations owns only "N trips have not ended properly" ("No location for 30 minutes, or not closed after ending"). The two GPS alerts, "GPS check is not working" ("It could not read location updates, so GPS health is unknown") and "N location updates refused" ("A quarter or more of updates in 15 minutes"), belong to Super Admin and are explained under Administration > System; they do not appear here.

**Actions**

| Action (pop-up) | Offered to | When offered | What happens | Messages | Undo |
|---|---|---|---|---|---|
| **Mark followed up** (pop-up "Mark followed up") | Operations | On each open Operations tracking alert. | **What did you do about it?** (required, 3 to 500 characters). Closes the alert with the note, as Mark followed up does for Finance's and Super Admin's alerts. The tracking check runs every 5 minutes but raises at most one such alert per calendar day (UTC), so after it is marked followed up no new alert appears until the next day even if trips are still not reporting; the trips stay in the table either way. | "Marked followed up". | No. |

**Automatic and by hand.** The tracking check (every 5 minutes) raises the alert when any trip is not reporting. Operations staff get an in-app notice, whose **Open** link opens Tracking, and whose words are the generic payout alert text "Automatic payout needs attention" (see the gaps).
**Links to other pages.** Driver records (Trips tab), campaign records. The Dashboard's **Tracking alerts** rows, the Overview's **Tracking alerts** link and the Operations tracking alert notice open this page.
**How complete it is.** Complete.
**Behind the screen.** `frontend/src/app/admin/tracking/page.tsx`; alerts `GET /api/v1/admin/payouts/automatic/alerts?alert_status=open&department=operations`; trips not reporting `readQuietTrips` in `frontend/src/lib/staff/trips.ts`, `stale_trip_clause`, `list_trips_not_reporting` in `app/services/business_health.py`; alerts `raise_alert` in `app/services/automatic_payouts.py`, owner `alert_department` in `app/core/staff_access.py`; resolve `POST /api/v1/admin/payouts/automatic/alerts/{id}/resolve` (`followUpAlertAction` in `frontend/src/app/admin/alert-actions.ts`).

## 7. Compliance

Compliance decides whether the people, cars, artwork and installations on Cardvert are genuine and acceptable, and whether trips the system thinks look wrong should be paid. All of that work waits in one list, **Reviews**. The Compliance menu has three items: **Reviews**, **Drivers** (the driver list Operations also uses, where Compliance suspends and restores drivers) and **Cars** (the car list, opening with **Status** set to **Approval expired**: active cars whose approval has ended, which Compliance follows). Drivers and Cars add no page and no permission: they are the shared pages explained under Operations. Only Reviews carries a number, the total of everything waiting there, and that is also Compliance's number on the Super Admin's list and in the switcher.

A review record is always one stage of one thing, never a whole driver or a whole campaign:

| Kind (as on screen) | One record is | Where it comes from | When it is waiting | What approving it leads to |
|---|---|---|---|---|
| **Driver** | One identity and bank submission from a driver: driving licence, driver photo, NIN and bank account together. It is either a new **Application** or a **Renewal** from a driver who was approved before. | The driver's apply form or app. | The driver's newest submission is waiting for a decision, Finance has already checked the bank account, a new applicant has also sent their car, and the driver has not been finally rejected. | The identity stage is approved. If the driver also has a current approved car, the driver becomes approved; for a new applicant the application closes as approved and the account set-up link is emailed at once. |
| **Car** | One car's newest set of documents: registration, insurance and a car photo. | The driver's apply form or app. | The car is waiting for approval and its newest submission is waiting for a decision, for a driver not finally rejected. A new applicant must also have sent their identity and bank details. A car with no documents yet is not counted: it waits on the driver. | The car becomes Active until the earliest document expiry date the reviewer typed. If the driver's identity is also approved, the driver becomes approved. |
| **Artwork** | One artwork file on one campaign. | The advertiser's site. | The artwork was sent for review and its campaign is neither cancelled nor ended. | The artwork is approved and the advertiser is told. Operations can then offer jobs with it. |
| **Installation** | One set of five installation photos for one job (one car on one campaign). | The driver's app, after accepting a job. | The photos were sent for review, the job is accepted or running, and the campaign is neither cancelled nor ended. | The photos are approved for 7 days and the system tries to start the job at once. |
| **Trip** | One trip with at least one open flag. | The automatic trip checks, or a failed in-person check recorded by Compliance. | At least one flag on the trip is open. | Cleared: the hold on that trip's pay ends (if no other flag holds it) and the pay goes to Finance to be paid by hand. |

Words used in this part:

- A **flag** is one reason the system gave for doubting a trip. One trip can have several flags; each is decided on its own.
- **Pay on hold** is the trip's pay that has not been released to the driver because a flag on that trip is open or confirmed.
- "Every 5 minutes" means the background schedule that runs the automatic checks.

---

### Reviews

*Menu: Compliance > Reviews; address: /admin/compliance.*
**What it is for.** The one list of everything waiting for a Compliance decision, oldest first, so nothing is missed. Each row opens its review page, where the decision is made.
**Who uses it.** Compliance and Super Admin. Anyone else who opens the address sees the page "This belongs to Compliance". (Customer Service can open the trip review pages only, to answer disputes; see Trip review.)

**Figures** (the number in brackets after each **Type** choice, for example "Trips (6)"; it is left out when the counts could not be read)

| Figure | What it counts, exactly | Opens when chosen |
|---|---|---|
| **All** | The sum of the five counts below. The same number sits beside **Reviews** in the menu. | Every kind |
| **Drivers** | Drivers not finally rejected whose newest identity and bank submission is waiting for a decision and whose bank account Finance has already checked. | Drivers only |
| **Cars** | Cars waiting for approval whose newest document submission is waiting for a decision, for drivers not finally rejected. | Cars only |
| **Artwork** | Artwork files waiting for review on campaigns that are neither cancelled nor ended. | Artwork only |
| **Installations** | Installation photo sets waiting for review on jobs that are accepted or running, on campaigns that are neither cancelled nor ended. | Installations only |
| **Trips** | Trips (not flags) with at least one open flag. A trip with two open flags counts once. | Trips only |

Each kind's list is read with the same rule as its count, so the number and the list agree. On the preview on 7 Dec the counts read All 11, Drivers 0, Cars 1, Artwork 2, Installations 2, Trips 6.

**Lists and tabs**

- One table, with no tabs and no search. The filter **Type** (**All**, the default, **Drivers**, **Cars**, **Artwork**, **Installations**, **Trips**) applies at once. With **Trips** chosen a second filter appears, **Review by**: **Any day** or **Late**. Late keeps only trips with an open flag raised 7 or more days ago, chosen by the server before paging, so its total equals the Overview's "suspicious trips past the 7-day review", which opens it. Empty under Late: "No late trips."
- A row is one review record. All rows are oldest first, 25 a page, with page controls. On **All** the five kinds are merged into one list by the time each started waiting.
- The table is captioned "Everything waiting" on All, or "<Kind> waiting for review" on one kind. With nothing waiting it reads "Nothing waiting."
- Columns:
  - **Name**: the driver's name for drivers, installations and trips; the plate for a car; the artwork's name for artwork ("Artwork" when it has none): the same name its review page has. Clicking anywhere on the row opens the review page.
  - **Type** (on **All** only; otherwise the filter says it): the kind (**Driver**, **Car**, **Artwork**, **Installation**, **Trip**).
  - **Details**: "Application" or "Renewal" for a driver; make and model for a car, with its driver beneath; the campaign for artwork, with the company beneath when the campaign name does not already contain it; the campaign for an installation; the campaign for a trip, with "Trip <day>" beneath. With **Drivers** chosen only "Renewal" is written, since an application is the usual case, and the column is left out when no driver on the page is renewing.
  - **Received**: the day it started waiting, for example "Thu 3 Dec". It is the day of the driver's or car's newest submission, the artwork's first upload, the photos being sent, or the trip's oldest open flag being raised. On **All**, a trip past its review date has the red **Late** chip beside the day.
  - **Review by** (with Type **Trips** only; the other kinds have no such date): the review date, 7 days after the flag was raised (for example "Fri 11 Dec"), with a red **Late** chip beside it once that date has passed.
- On a phone each row stacks: the name with "Received Thu 3 Dec" at its right, then the kind and details on one line, for example "Car, Toyota Corolla", then "Review by Fri 11 Dec" on Trips.

**Statuses.** None on this page. A row leaves the list when it is decided, when the driver or advertiser withdraws or replaces it, or (artwork and installations only) when its campaign is cancelled or ends, or its job is cancelled.

**Actions.** None on the list.

**Automatic and by hand.** The lists fill by themselves as drivers, advertisers and the trip checks send work in. Every decision is a person's. The only automatic step after a row arrives is the trip escalation: 7 days after a flag is raised, the every 5 minutes schedule marks it escalated in the record's history. Nobody is told and nothing on this page changes except the red **Late** chip and the trip's place under **Review by** **Late**.
**Links to other pages.** Each row opens its review page below.
**How complete it is.** Complete. On the preview the records are seeded demonstration data.
**Behind the screen.** Page `frontend/src/app/admin/compliance/page.tsx`; lists `readReviews` in `frontend/src/app/admin/compliance/queue.ts`, which call `GET /api/v1/admin/drivers?review=person`, `GET /api/v1/admin/vehicles?status=pending&oldest_first=true`, `GET /api/v1/admin/creatives/pending-review`, `GET /api/v1/admin/installation-evidence/pending` and `GET /api/v1/admin/fraud-flags?unresolved_only=true&group_by_trip=true&oldest_first=true` (with `late=true` for the Late filter, `trip_review_late_clause` in `app/services/work_sources.py`, the Overview's rule). Counts from the work sources `people`, `cars`, `artwork`, `photos`, `trips` in `app/services/work_sources.py` (`person_review_ready_clause`, `car_review_ready_clause`, `artwork_waiting_clause`, `photos_waiting_clause`). Escalation `escalate_fraud_flag_if_due` in `app/services/earnings_release.py`, run by `sweep_earnings_release_reviews` in `app/jobs/worker.py`.

---

### The parts every review page shares

- **Top line.** The Back link returns to the page the person came from, as they left it (see [Going back from a record](#going-back-from-a-record)); opened directly, it is "‹ **Reviews**" with **Type** set to that kind for Compliance and Super Admin, and "‹ **Inbox**" for Customer Service on a trip review. Beside it, for Compliance and Super Admin, the place in that kind's list, for example "2 of 5", with arrows to the previous and next record of the same kind. After any number of arrows, Back still leads to the page the first review was opened from. Customer Service on a trip review sees no place and no arrows.
- **Title.** The driver's name (driver, installation and trip reviews), the car's plate, or the artwork's name. On installation and trip reviews the name links to the driver record. Under it one line says what the review is and the day it came, for example "Driver application, received Sat 28 Nov", "Driver renewal", "Car review", "Car renewal", "Artwork review", "Installation photos" or "Trip review". Only a decided trip has a chip beside its name.
- **Two columns.** The evidence on the left, the facts to compare and the decision on the right. On a phone they stack, with what the reviewer needs first at the top: the approved artwork above the installation photos, and on a trip the reason, the dispute and the trip's facts above the route.
- **Decision bar** at the bottom, kept in view, with the buttons and, when something is still needed, one status line (for example "Add the expiry dates to approve."). A driver or car review starts with one button there, **Show documents**; **Ask for changes** and **Approve** take its place once it is pressed.
- **After a decision** the page opens the next item of the same kind, or goes back to the first remaining item of that kind. Once that queue is empty, it opens the oldest item in another queue, or returns to Reviews if nothing waits.
- **Nothing to decide.** If the record was already decided, or replaced, the page says "Nothing to review for this driver." (or car, artwork, "these photos") with a link to open the driver or campaign. If the campaign was cancelled or has ended, or the job is no longer open, it says, for example, "This campaign was cancelled. This artwork needs no decision." or "This campaign has ended. These photos need no decision."
- Staff who can open a review page but not decide see the evidence without the decision bar.
- Every file read is recorded on the server with its purpose.

---

### Driver review

*No menu item, opened from Reviews; address: /admin/compliance/drivers/[driverId].*
**What it is for.** Checking, in one decision, that a driver is who they say they are and that the bank account is theirs.
**Who uses it.** Compliance decides; Super Admin too.

**Panels**

- **Documents** (left): one tile per document the driver sent, in reading order: **Driving licence**, **Driver photo**, then any other. Files stay hidden until **Show documents** is pressed. The licence tile has a date box headed **Expires** (its screen-reader name is "Driving licence expires").
- **Details to check** (right), what is compared with the documents first: **NIN** (masked until the documents are shown), **Account name**, **Bank** and **Account number** (each "Hidden" until then), then **Phone**, **Email**, **Usual areas** and **Driver agreement** ("Accepted Sat 28 Nov (version 2026-10)", or "Not recorded" in coral). If the bank details cannot be read one line, **Account**, gives the reason. A fleet's driver sent no bank details: there are no bank lines, nothing waits for Finance, **Bank details** is not among the things to ask for, and the list names the **Fleet**.

**Show documents.** The first button in the decision bar. One press loads every document, the full NIN and the bank details together, each read recorded with its purpose. Everything hides again after 60 seconds, or as soon as the person leaves the tab or page; after the first press **Hide** and **Show** stand beside the Documents heading. A tile that fails to load has its own retry. If something fails the bar says "Some details didn't load. Try again."

**Actions**

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Approve** (pop-up "Approve <name>?", button **Approve**) | Compliance | Offered once **Show documents** has been pressed, and enabled once it has actually loaded every document, the NIN and the bank details, Finance has checked the bank account ("Waiting for Finance's bank check." otherwise) and the driver agreement is recorded ("Driver agreement not recorded." otherwise). The server checks the same reads again ("Show the details first."). | Every document is recorded as accepted, with any licence expiry date typed (optional; it must not have passed: "An expiry date has already passed."). The identity stage becomes approved. A renewing driver is told in the app and by email: "Your ID and bank details are approved"; an applicant is not told about one part. If the driver also has a current approved car, the driver becomes approved at once; for a new applicant the application closes as approved and, when email is connected and the login is not set up yet, the account set-up email is sent ("Choose a password to finish setting up your driver account. This link works once, for 24 hours."). Operations can then offer jobs. Message: "<name> approved". | No. |
| **Ask for changes** (pop-up "Ask for changes", button **Send to driver**) | Compliance | Once **Show documents** has been pressed, whatever loaded. | Tick **What needs to change**: **NIN**, each document, **Bank details**. NIN and Bank details cannot both be ticked ("Ask for a new NIN or new bank details, one at a time."). A document that did not load says "Couldn't load. Try again first, or tick to ask for a new copy." and must be ticked. When a document is ticked, choose a **Reason**: **Hard to read**, **Expired**, **Missing**, **Not acceptable**. The submission is sent back. The driver is told in the app and by email, "Your details need changes", with a sentence for the reason (for example "We could not read a document. Please send a clearer copy.") and a link to continue. An applicant's earlier link keeps working and is sent again; a new one is made only when it has expired. The record leaves Reviews and comes back when the driver sends new details. Elsewhere (for example the driver record's Documents tab) the reason shows as **New NIN needed**, **New bank details needed**, or **File failed its safety check** when a file was refused by the safety scan. Message: "Changes asked of <name>". | The driver sends new details. |
| **More > Don't approve** (pop-up "Don't approve <name>?" with "This closes the application for good. The driver isn't told.", button **Don't approve**) | Compliance and Super Admin can press it here. Operations presses the same button on the driver record. | New applicants only. | The driver is finally rejected: the application closes as rejected, the driver's stage becomes **Not approved**, and they leave every queue. A rejected driver cannot be restored. No message is sent to the driver. Message: "<name> not approved". | No. |

**Statuses.** None beside the name; the line under it says "Driver application" or "Driver renewal". A **renewal** is a driver who was approved before and sent new details because a document expired or a new driver agreement was needed; while it waits, the driver is not approved for work. If Finance has not yet checked the bank account (reachable only by a direct link, because the list leaves such drivers out) the page says "Waiting for Finance's bank check. Open driver". Opened for an applicant who has not finished, it says "Waiting for the driver's documents." with "Open driver", and for one turned down "This application was not approved."; neither shows documents, the NIN, bank details or decisions. The car review does the same.
**Automatic and by hand.** The driver becomes approved automatically when both the identity and a car are currently approved. A licence expiry date, when recorded, makes the identity approval lapse once the date passes; there is no reminder before it. Once approved, a driver stays approved: a lapse shows as **Needs renewal** on Drivers until it is renewed.
**Links to other pages.** "Open driver" in the empty states. Next: Operations offers jobs once the driver is approved and has set up their login. Finance's bank check comes before this page (Finance > Driver payouts > Bank checks).
**How complete it is.** Complete.
**Behind the screen.** Page `frontend/src/app/admin/compliance/drivers/[driverId]/page.tsx` with `frontend/src/app/admin/compliance/evidence-review.tsx`; actions `revealEvidence`, `decidePersonAction` in `frontend/src/app/admin/compliance/actions.ts`; reject `driverStatusAction` in `frontend/src/app/admin/drivers/actions.ts`. Routes `POST /api/v1/admin/drivers/{driver_profile_id}/documents/person-payee-decision` (`review_application_person_payee` in `app/services/driver_onboarding.py`), notices `create_driver_review_notices` in `app/services/driver_review_notifications.py`, eligibility `reconcile_driver_work_eligibility` and `reconcile_application_approval` in `app/services/vehicle_onboarding.py`, set-up link `send_account_setup_on_approval` in `app/services/driver_account_setup.py`.

---

### Car review

*No menu item; address: /admin/compliance/cars/[vehicleId].*
**What it is for.** Checking one car's documents and setting how long its approval lasts.
**Who uses it.** Compliance decides; Super Admin too.

**Panels**

- **Documents**: **Registration**, **Insurance**, **Car photo** (and any other), with an **Expires** date box on Registration and on Insurance. The same **Show documents**, then Hide and Show, as the driver review, documents only.
- **Details to check**: **Make and model**, **Year**, **Colour**, for a fleet's driver **Papers must name** (the fleet, because the car must belong to it), **Driver** (links to the driver record), **Usual areas** and **Identity** ("Approved Wed 14 Oct", "In review" or "Not approved"). If the driver could not be read, **Papers must name** and **Usual areas** say "Unavailable. Try again".

**Actions**

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Approve** (pop-up "Approve <plate>?") | Compliance | Offered once **Show documents** has been pressed; enabled after every document has loaded and both expiry dates are filled in ("Add the expiry dates to approve."). The dates must not have passed ("Enter an expiry date that has not passed."). | The car becomes **Active**. Its approval runs to the end of the earliest expiry date typed (Nigeria time). A driver already approved is told in the app and by email: "Your car is approved"; an applicant is not told about one part. If the driver's identity is also approved, the driver becomes approved, with the same set-up email for a new applicant as on the driver review. Message: "<plate> approved". | No. |
| **Ask for changes** (button **Send to driver**) | Compliance | Once **Show documents** has been pressed. | Tick the documents that need a new copy and choose one **Reason**: **Hard to read**, **Expired**, **Missing**, **Owner doesn't match**, **Car doesn't match**, **Not roadworthy**, **Car not suitable**. The car stays waiting for approval. The driver is told in the app and by email, "Your car needs changes", with the reason and a link to send new documents. Message: "Changes asked for <plate>". | The driver resubmits. |

There is no final rejection of a car.

**Statuses.** None beside the plate; the line under it says "Car renewal" instead of "Car review" whenever the car's documents have been sent more than once.
**Automatic and by hand.** Every 5 minutes the system ends each car approval whose end date has passed: the car goes back to waiting for approval and, if it was the driver's only approved car, the driver is no longer approved. Nobody is told. The driver must send new documents, which come back here. A running job on such a car shows on Jobs with **Status** **Car approval expired**, where only Operations can act.
**Links to other pages.** The driver's name opens the driver record. "Open driver" in the empty state opens the driver record's Cars tab.
**How complete it is.** Complete.
**Behind the screen.** Page `frontend/src/app/admin/compliance/cars/[vehicleId]/page.tsx`; action `decideCarAction` in `frontend/src/app/admin/compliance/actions.ts`; route `POST /api/v1/admin/drivers/{driver_profile_id}/vehicles/{vehicle_id}/submissions/{submission_id}/decision` (`review_application_vehicle`, `approval_valid_until` in `app/services/vehicle_onboarding.py`); expiry `expire_due_vehicle_approvals`, run by `sweep_vehicle_approval_expiries` in `app/jobs/vehicle_approvals.py`.

---

### Artwork review

*No menu item; address: /admin/compliance/artwork/[creativeId]?campaign=….*
**What it is for.** Approving the advertiser's artwork before it is used on cars.
**Who uses it.** Compliance decides; Super Admin too.

**Panels**

- The artwork itself, shown whole, without a heading. It loads as the page opens (it is not private), and the read is recorded.
- Its details: for a new design first **For** ("New design on a running campaign") and **Replaces** (the design it replaces); **Campaign** (links to the campaign record), **Company** (only when the campaign's name does not already say it), **Placement** ("Outside of the car" or "Inside the car"), **Size** ("1600 × 900 px").
- **Changes asked before** (only when they were): each reason with its date, or "Couldn't load the earlier requests." when they could not be read.

**Actions**

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Approve** (pop-up "Approve this artwork?") | Compliance | Once the image has loaded, and only if the file passed its safety scan (otherwise the bar reads "This file hasn't passed its safety check.", or "There is no file to approve. Ask for changes." when there is none). | The artwork becomes approved. Every active user of the company gets an in-app notice "Artwork approved" and, if the company allows notice emails, the email "Campaign artwork approved". Operations can now choose this artwork when offering jobs. Message: "<artwork> approved". | No. |
| **Ask for changes** (box **What needs to change**, up to 2,000 characters; button **Send to advertiser**) | Compliance | Always. | The artwork is sent back with the reason. The company's users get "Artwork needs changes" in the app and, by their setting, by email; they read the reason on their campaign page and send the artwork again, which brings it back here. Message: "Changes asked for <artwork>". | The advertiser sends it again. |

The server refuses a decision on a cancelled or ended campaign ("This campaign was cancelled." or "This campaign has ended.").

**How complete it is.** Complete.
**Behind the screen.** Page `frontend/src/app/admin/compliance/artwork/[creativeId]/page.tsx` with `AutoReview` in `frontend/src/app/admin/compliance/auto-evidence.tsx`; action `decideArtworkAction`; routes `POST /api/v1/admin/creatives/{creative_id}/approve` and `/reject` (`decide_creative_review`, `ensure_campaign_open_for_review` in `app/services/campaigns.py`); notices `create_advertiser_business_notifications` in `app/services/notifications.py`.

---

### Installation review

*No menu item; address: /admin/compliance/installations/[submissionId]?job=….*
**What it is for.** Checking the driver's photos that the wrap is fitted correctly. Approval is what lets the job start.
**Who uses it.** Compliance decides; Super Admin too.

**Panels**

- **Photos**: one tile per required view (Front, Back, Left side, Right side, Close-up of the advert).
- **Approved artwork**: what the photos are compared with, at the top of the right column and, on a phone, above the photos. If it could not be read the panel says so with **Try again**. Approval waits for the five photos only, not for the artwork.
- **Job**: **Campaign** (link), **Car** (plate), **Design**, **Campaign starts**. While a new design replaces another, **Design** says which one the photos were sent for ("New design: …" or "Old design: …"): check it against the photos.
- **Changes asked before** (only when they were): the reason earlier photo sets were sent back, with the date.

**Actions**

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Approve** (pop-up "Approve these photos?") | Compliance | Once every photo has loaded ("Some photos didn't load. Try again." otherwise). | The photos are approved for 7 days (168 hours); any older approved set on the job lapses. The system then tries to start the job at once, with the same checks as Operations' Start job. The message says "Installation approved, job started", or "Installation approved, job not started. <Reason>" (for example "Driver pay limit too low. Finance raises it on the Money tab" or "Campaign not started"). A job not started stays Accepted and is listed on the Operations Dashboard's To do list under **Jobs ready to start** once its campaign's start date has arrived (it stays there even if the photos later expire, as long as the campaign remains open), and the every 5 minutes schedule starts it once everything is ready, provided the photo approval is still within its 7 days. No notice is sent to the driver; the driver's Jobs page shows the job's state. | No. |
| **Ask for changes** (box **What needs to change**; button **Send to driver**) | Compliance | Always. | The set is sent back with the reason. No notice is sent; the driver sees the reason on the job in their app and sends new photos, which come back here. Message: "Changes asked of <driver>". | The driver resubmits. |

The server refuses a decision when the campaign is cancelled or ended, or the job is no longer accepted or running or has passed its own end ("This job is no longer open, so these photos need no decision.").

**How complete it is.** Complete.
**Behind the screen.** Page `frontend/src/app/admin/compliance/installations/[submissionId]/page.tsx`; action `decideInstallationAction`; routes `POST /api/v1/admin/installation-evidence/{submission_id}/approve` and `/reject` (`app/services/installation_evidence.py`, `INSTALLATION_PHOTO_VALIDITY_HOURS`, `_activate_approved_installation`; job start `activate_admin_assignment` in `app/services/campaign_assignments.py`).

---

### Trip review

*No menu item; address: /admin/compliance/trips/[flagId].*
**What it is for.** Deciding whether a flagged trip was genuine. The decision decides whether the driver is paid for that trip.
**Who uses it.** Compliance decides; Super Admin too. Customer Service can open the page to answer the driver's dispute: they see everything except the route map, with no decision buttons and no place in the Reviews queue or arrows.

**Why trips are flagged.** The automatic checks run when a trip is processed. Each check that fires raises its own flag, and the driver is told in the app at once: "Trip pay on hold". The panel **Why it was flagged** names the check and gives its numbers. Where the check's own number already says what was found ("Top speed 260 km/h (limit 198 km/h)"), only the number is shown:

| Words on screen | What fires it |
|---|---|
| "Speed higher than the review limit" | Any stretch faster than about 198 km/h. Shows the top speed and the limit. |
| "Too much of the trip was spent stopped" | More than 80% of the time measured between usable readings was below 3.6 km/h. |
| "Long gaps between location readings" | A gap of more than 15 minutes between consecutive usable readings. |
| "Driving recorded in an excluded area" | Any distance or time inside an area the campaign excludes. |
| "Route matches an earlier trip" | The recorded route matches one submitted by another driver, at the same or different times. A match is a reason to look, not proof. The panel **Same route as** lists up to three such trips with driver, time, plate and campaign. |
| "An in-person check found a problem" | Compliance recorded a failed in-person check on this trip. |

**Panels**

- **Route** (left; Compliance and Super Admin only): the recorded route on a map with its start and end, and the number of recorded locations.
- **Why it was flagged**, and **Same route as** when it applies.
- **In-person checks**: each check recorded on this trip, **Passed**, **Failed** or **Waiting**, with what was seen and the date, and the button **Record in-person check** while the flag is open. If the checks could not be read the panel says so.
- **Trip** (right): **Started** (date and time), **Car**, **Campaign** (link), **Pay on hold** (the trip's pay not yet released, or "None"), then **Review by** (the date 7 days after the flag was raised, red when passed) while open, or **Decided** (the date) and **Note** (the decision note) afterwards.
- **Driver's dispute** (when the driver disputed): the driver's message and date, then either "Reply: …" or a **Reply** link for Customer Service. If the dispute could not be read the panel says so, never that there is none.

**Statuses.** No chip while open. After a decision **Problem confirmed** (red) or **Cleared** (green).

**Actions**

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Clear trip** (pop-up "Clear this trip?" with "Its pay is released once no other review on this trip is open or confirmed as a problem and its figures are up to date. Finance then pays it by hand, never automatically. A release time already set for a pay correction still applies.", required **Decision note**) | Compliance | The flag is open. | This flag becomes Cleared. The driver is told in the app: "Trip check finished". Clearing the last open flag removes the hold if no flag is confirmed. The next check can release pay once the trip's checks are up to date and any release time has arrived; then the driver gets "Pay ready" in the app, and Customer Service gets a **Pay released** task on Driver contact if the driver has a verified phone and current WhatsApp consent for contact about pay on that number. Because the trip was flagged, the automatic payment run never pays it: it appears in Finance > Driver payouts > **To pay** with the reason "Trip was flagged", for Finance to pay by hand. Message: "Trip cleared". | No. |
| **Confirm problem** (pop-up "Confirm problem?", "₦X stays on hold for good. This can't be undone.", or "This trip's pay stays on hold for good. This can't be undone." when none is held yet, required **Decision note**) | Compliance | The flag is open. | This flag becomes Problem confirmed. The trip's pay stays held for good: no screen releases it. The driver is told in the app: "Trip check finished". The driver can still dispute it from the app if they have not already. Message: "Problem confirmed". | No. |
| **Record in-person check** (in the **In-person checks** panel; pop-up "Record in-person check": **Result** Passed or Failed, required **What was seen**; button **Record**) | Compliance | The flag is open. | Saves the check on the trip. A passed check changes nothing else. A failed check raises a new open flag, "An in-person check found a problem", on the same trip, and the driver is told "Trip pay on hold". Message: "Check passed" or "Check failed". | No. |
| **Reply** (pop-up "Reply to driver", **Reply** box up to 2,000 characters, button **Send reply**) | Customer Service | A dispute with no reply yet. | The reply is saved and the dispute moves to Replied. The driver is told in the app: "Reply about your trip". The reply is the only one: it cannot be changed, and the driver cannot dispute that flag again. It does not change the flag or the hold. Message: "Reply sent". | No. |

**What a second flag on the same trip means.** Each flag is a separate reason and needs its own decision. Reviews counts and lists the trip once and opens its oldest open flag. While another flag on the trip is open, the review page says so before the decision to those who can decide trip reviews (not to Customer Service, who has no Reviews page), with one line, "1 more review on this trip will show in Reviews once this one is decided." (or "N more reviews…"). On a decided review it reads "1 more review on this trip is waiting in Reviews." It counts the trip's other open flags: the flag being reviewed is left out while it is open. When that flag is decided the trip stays in Reviews, now opening the next open flag. The trip's pay stays held while any of its flags is open or confirmed: clearing one flag releases nothing while another is still open, and confirming any one flag keeps the pay held whatever is decided on the others.

**Cancelled and ended campaigns.** A flagged trip on a cancelled or ended campaign stays in
Reviews (Type **Trips**) and is decided here in the same way: its pay is held until it is.

**What each decision does to the driver's pay, in short.** Open: held. Cleared on the last open flag, with none confirmed: released once the trip's checks are up to date and any release time has arrived, then paid by Finance by hand. Confirmed: held for good. While a driver has any unanswered dispute, none of that driver's pay (on any trip) is sent, by the automatic run or by Finance, until Customer Service replies.

**Automatic and by hand.** Flags are raised by the automatic checks or by a failed in-person check. Seven days after a flag is raised it is marked escalated in its history (nobody is told), and the Overview's attention list counts the trip among "suspicious trips past the 7-day review". Every decision is a person's.
**Links to other pages.** The driver's name opens the driver record; Campaign opens the campaign record. A decided trip can be found again only from the driver record's Trips tab (the Trip review column). Finance pays cleared trips from Driver payouts > To pay.
**How complete it is.** Complete.
**Behind the screen.** Page `frontend/src/app/admin/compliance/trips/[flagId]/page.tsx` (`CLEAR_WORDS`; the other flags from the read's `problem_count`), map `frontend/src/app/admin/compliance/trips/route-map.tsx`, wording `tripReviewLines` in `frontend/src/app/admin/fraud/evidence.ts`; actions `decideTripAction`, `recordSpotCheckAction` in `frontend/src/app/admin/compliance/actions.ts` and `replyFraudDisputeAction` in `frontend/src/app/admin/fraud/actions.ts`. Routes `POST /api/v1/admin/fraud-flags/{flag_id}/review/resolve` (`resolve_fraud_flag` in `app/services/fraud_holds.py`), `POST /api/v1/admin/evidence-verifications/physical-spot-checks` (`record_physical_spot_check` in `app/services/evidence_verification.py`), `POST /api/v1/admin/fraud-disputes/{id}/reply` (`reply_to_dispute` in `app/services/fraud_disputes.py`). Checks `build_fraud_flags` in `app/services/trip_analytics.py`; release `release_pending_earnings_for_trip` in `app/services/earnings_release.py`; automatic run exclusions in `app/services/automatic_payouts.py`.

---

### Shared records: what Compliance can do there

The campaign record and the driver record are explained in the Operations part; the Drivers and Cars lists too. The company record is explained in the Customer Service part below. The Drivers and Cars lists are in the Compliance menu; the campaign and company records are not: Compliance reaches them through links (or by typing the address) and keeps its own menu on a campaign record.

- **Driver record.** Compliance reads every tab. It can press **Review** (opens the driver or car review when one is waiting), **Suspend driver** (approved drivers) and **Restore driver** (suspended drivers). On the Trips tab the **Trip review** column opens each flagged trip's review, open or decided. Everything else is Operations' or Finance's.
- **Campaign record.** Compliance reads every tab. On the Artwork tab, artwork waiting for review has a **Review** button; on the Cars tab, **Review photos** and a single trip under review link to their review pages. It cannot download reports or take any campaign action.
- **Drivers list.** Read only; a name opens the driver record, where Compliance suspends and restores.
- **Cars list.** Read only. Compliance's menu opens it with **Status** set to **Approval expired**; it has no decision button there (renewing an approval is a car review).
- **Company record.** Read only. Its Back link returns to the page Compliance came from, or, opened directly, to Reviews (Companies is not Compliance's page).

---

## 8. Finance

Finance has three pages of its own (**Dashboard**, **Advertiser payments**, **Driver payouts**) and does most advertiser money work on one campaign's **Money** tab. It also uses the **Money** tab of a company record and the **Payments** tab of a driver record. All three are explained in this part.

The three Finance pages open only for a login that holds Finance or Super Admin. Anyone else who opens their address sees "This belongs to Finance". The campaign, company and driver records open for every staff login. Every staff login can open an issued or void invoice from the campaign's Money tab; the other buttons that change money appear only for a login that holds the matching Finance permission. A company's billing details are the exception: Finance changes them with **Edit billing details**, and Customer Service and Super Admin change the same fields through **Edit details**. Finance holds these permissions: checking bank details and showing bank numbers, quotations, invoices, recording and reversing payments, recording refunds, approving funding, restarting a campaign paused by budget, pay terms, paying drivers (preparing and approving), the automatic payouts switch, pay corrections, and editing a company's billing details. Super Admin holds every permission.

---

### Finance Dashboard

*Menu: Finance > Dashboard; address: /admin/finance.*
**What it is for.** Finance's home page. Four cash figures at the top, then one table, **Waiting for Finance**, with one line per kind of work waiting.
**Who uses it.** Finance and Super Admin. It is read only: nothing is done on this page, and every line opens the tab where the work is done.

**Figures** (the band is titled **Cash**; the same four figures, from the same rules, appear on the Super Admin Overview, and the same three open the same lists there; a linked figure looks like a link as on the Overview)

| Figure | What it counts, exactly | Opens when clicked |
|---|---|---|
| **Received this month** | The total of advertiser payments in naira, online or bank transfer, that were confirmed (counted) between the 1st of this month and now, Nigeria time, and have not been reversed since. It adds up each payment's full amount, including money confirmed by the payment provider even if some or all of it could not be applied to a campaign; the campaign's Received figure counts only the money applied to that campaign. A payment recorded but not counted is left out. A payment reversed later drops out of the month it was counted in. It goes by the day the payment was counted, not the day the money arrived. On the preview: ₦1,000,000.00. | Advertiser payments > **Received**, **Month**: **This month**, which uses the same rule. |
| **Owed by advertisers** | The unpaid part of every issued invoice in naira: for each invoice, its amount after credit and debit notes, less the payments still applied to it, never below zero. An invoice whose campaign was cancelled in a way that takes no more payment (a refund was due, or there were no accepted terms) is left out. On the preview: ₦3,500,000.00. | Advertiser payments > **Invoices**, **Status**: **Owing** and **Currency**: **Naira only**, which lists owing and part paid naira invoices; their outstanding amounts add up to the figure. An invoice in another currency is in neither. |
| **Paid to drivers this month** | Driver payments in naira that the bank confirmed as paid, counted on the day that confirmation was recorded, from the 1st of this month, Nigeria time. Payments still being sent and payments the bank returned are not in it. On the preview: ₦33,378.31. | Driver payouts > **Paid**, **Month**: **This month**. |
| **Earned, not yet paid** | Unsettled trip earnings in naira. It includes pay that has yet to be released (the trip check has not finished, or the trip is held) and released pay still waiting (in To pay or for the next automatic run), sending or returned by the bank. Confirmed payments and pay used to settle a driver's debts reduce the figure. Nothing in it is overdue by definition. When part of it sits on trips with an open or confirmed trip flag, the note reads "₦X of it on hold."; otherwise there is no note. On the preview on 7 Dec: ₦295,397.26, of which ₦1,964.07 on hold. | Nothing: no list holds exactly this total. To pay lists ended weeks only, less money owed back, so it cannot equal a share of it. |

**Waiting for Finance**

One table with three columns: **Kind** (the kind's name, a link to the tab that lists exactly that kind), **Waiting** (how many) and **Oldest** (the day the oldest one started waiting). One line per kind with something waiting; a kind with nothing waiting is left out, and a kind whose count could not be read shows a dash. A kind whose oldest item could not be read but whose number is known shows the number and **Unavailable** for the day. When neither could be read, a notice says "Couldn't load" and names it. With nothing waiting: "Nothing waiting."

The kinds, in this order (problems first, then driver pay, then advertiser money; a refund is advertiser work, though the money goes out):

| Kind | What it is | Opens |
|---|---|---|
| **Failed driver payments** | Payments the bank returned, still waiting for Finance. | Driver payouts > Problems |
| **Other payout problems** | Open Finance payment alerts, about payouts as a whole or about one driver. | Problems > Other problems |
| **Drivers to pay** | Drivers' pay waiting for a person. | Driver payouts > To pay |
| **Bank checks** | Drivers' new bank details waiting for Finance's check. | Driver payouts > Bank checks |
| **Pay corrections** | Worked out corrections not yet applied. | Driver payouts > Corrections |
| **Quotations to send** | A campaign was approved and no quotation has been sent. | Advertiser payments > Quotations |
| **Invoices to issue** | Accepted terms with no issued or void invoice, on a campaign that was neither cancelled nor rejected. Cardvert tries to issue the invoice when the advertiser accepts the quotation, so a line here usually means Terrax's invoice details were missing at that moment. An ended campaign can still have an invoice to issue. | Advertiser payments > Invoices, To issue |
| **Funding to approve** | An open campaign whose full price is paid, with no funding approval in force. | Advertiser payments > Funding, on that kind |
| **Changes waiting for funding** | Operations approved a campaign change that needs a higher driver pay limit than the campaign has. | Advertiser payments > Funding, on that kind |
| **Paused by budget** | The system paused the campaign because what is booked passed its budget. | Advertiser payments > Funding, on that kind |
| **Paid designs not printed** | An invoice with money received for a new design whose campaign was cancelled or ended before it was printed. | Advertiser payments > Invoices with that **Status** |
| **Refunds due** | A cancelled campaign with money to return. | Advertiser payments > Refunds |

**Statuses.** None of its own.

**Actions.** None on this page.

**Automatic and by hand.** Everything here is worked out when the page opens. Nothing is scheduled from this page.
**Links to other pages.** Advertiser payments, Driver payouts, the campaign Money tab. When Finance approves funding, Cardvert checks waiting changes oldest first. It rejects changes whose original details are no longer valid, applies those that still fit, and stops at the first valid change that still needs more funding. (See Approve funding.)
**How complete it is.** Complete. The preview shows seeded demonstration data.
**Behind the screen.** Figures: `GET /api/v1/admin/finance-summary` → `finance_summary` in `app/services/staff_overview.py` (`received_in_month_clause`, `_received_this_month`, `_owed_by_advertisers`, `_paid_to_drivers_this_month`, `_owed_to_drivers`). Counts: `GET /api/v1/admin/badge-summary` → `work_sources` in `app/services/work_sources.py`. Each kind's count and oldest day: `readOldestAcross` in `frontend/src/app/admin/work-queue.ts`. Page: `frontend/src/app/admin/finance/page.tsx` (`KINDS`, `WaitingForFinance`); kind names and links `WORK_SOURCES` in `frontend/src/lib/staff/workspaces.ts`.

---

### Advertiser payments

*Menu: Finance > Advertiser payments; address: /admin/finance/payments.*
**What it is for.** The lists of money from advertisers: quotations waiting to be sent, invoices, funding work, payments received and refunds due. Almost every action happens on the campaign's Money tab; this page lists and links. The one action here is issuing an invoice that could not be issued automatically.
**Who uses it.** Finance and Super Admin.

**Lists and tabs.** Five tabs: **Quotations**, **Invoices**, **Funding**, **Received**, **Refunds**. Each tab except Received shows a number when something waits; the menu number beside Advertiser payments is the sum of the four tab numbers. Lists show 25 rows a page.

What each tab's number counts:
- **Quotations**: quotation requests not yet answered, on a campaign that is neither cancelled nor ended. It equals the list.
- **Invoices**: accepted terms with no issued or void invoice, on a campaign that was neither cancelled nor rejected ("Invoices to issue"), not the number of invoices. While the number is above zero, the tab opens on the To issue view.
- **Funding**: the three kinds of funding work added up: Funding to approve, Paused by budget and Changes waiting for funding. It equals the rows of its three views together.
- **Received**: no number. It is a plain list of payments.
- **Refunds**: refunds due. It equals the list.

#### Quotations tab

*Address: /admin/finance/payments.*
**What it is for.** Approved campaigns whose quotation Finance has not sent.
- A row is one campaign's request. Columns: **Campaign** (opens the campaign's Money tab, where **Write quotation** or, for a new design, **Write price** is), **Company** (on a phone, left out when the campaign name already starts with it), **Asked for** ("5 cars, guaranteed"), **Requested** (date). A price for a new design has **New design** under the campaign's name. Oldest first.
- No filters and no row actions. Empty: "No quotations to send." On the preview: two requests from Fri 4 Dec.

#### Invoices tab

*Address: ?tab=invoices.*
**What it is for.** Every issued invoice and, as a second view, accepted campaigns still waiting for an invoice.
- Filters: **Show** (**Issued** or **To issue**; offered while the To issue count is above zero or cannot be read, and always while the To issue view is open, even if its count drops to zero), **Status** (**All**, **Owing**, **Paid**, **Cancelled**, **Paid designs not printed**; on the Issued view only), **Currency** (**Naira only** or **All**; offered only while the list is limited to naira, as it is when opened from Owed by advertisers), and a search box **Invoice, company or campaign**, on the Issued view only. A filter applies as soon as it is chosen; **Clear** resets the Issued view.
- **Issued view.** A row is one invoice (issued, or void; drafts are never shown). Columns: **Invoice** (its number, kept on one line; the link opens the campaign's Money tab with that invoice's own pop-up already open, so the invoice is what the person sees first; closing it leaves the Money tab, and Back returns to this list), **Campaign** (with the company beneath when the campaign's name does not already say it, and **New design** when the invoice is for one), **Issued** (date), **Total** (the amount after credit and debit notes, including VAT: the same figure the campaign's Invoiced and Owed by advertisers use), **Paid** (payments still applied to the invoice), **Status**. Newest first. A cancelled invoice's amounts are shown in grey. On a phone the total is followed by what was paid of it only when the status and the total do not already say it, for example "₦500,000.00 of ₦1,000,000.00 paid". Empty: "No invoices.", "No owing invoices." (or paid, or cancelled), "No paid designs waiting." or "No match for …".
- **To issue view** (`&show=to-issue`). Accepted quotations with no issued or void invoice, on campaigns that were neither cancelled nor rejected; an ended campaign can still be here. A row is one accepted price. Columns: **Campaign** (with **New design** under it when the price is for one), **Company**, **Accepted** (the day the terms were accepted), **Total**, and **Action** with **Issue invoice** for a login that may issue invoices. When Terrax's invoice details are missing, the line "Invoices can't be issued yet: Terrax Media's invoice details are missing. Tell the developer." appears and Issue invoice is not offered. Oldest first. Empty: "No invoices to issue."

**Statuses** (an invoice). They move automatically as payments are counted or reversed, notes are added or the campaign is cancelled. Nobody sets them by hand.

| Status | Meaning |
|---|---|
| **Owing** | Issued, nothing counted yet. |
| **Part paid** | Some payment counted, less than the amount after notes. Listed under the Owing filter too. |
| **Paid** | Payments still applied to the invoice cover the amount after notes, which is more than zero. |
| **Nothing to pay** | Credit notes brought the amount to zero, so nothing is owed and nothing was paid. Listed under **All** only. Funding can't be approved until a debit note gives it a price and the advertiser pays it. |
| **Cancelled** | The invoice is void, or its campaign was cancelled in a way that takes no more payment and it was not fully paid. |
| **Other** | A state the screen does not recognise. |

The filters work on the same status the rows show, before the list is split into pages: **Owing** holds owing and part paid invoices, and **Cancelled** holds exactly the invoices shown as Cancelled, void ones and those of cancelled campaigns. An invoice paid in full whose campaign was cancelled later stays **Paid** and is not under Cancelled. The campaign's Money tab shows the same status word for its invoice. **Paid designs not printed** holds the invoices with money received for a new design whose campaign was cancelled or ended before it was printed. It is oldest first and is waiting work for Finance. Whether that money goes back to the advertiser is not decided yet; the campaign's Money tab says what to do, in order, if it does.

#### Funding tab

*Address: ?tab=funding.*
**What it is for.** The home of Finance's funding work: the three kinds that stop a campaign's money from becoming usable driver pay. Before REQ-359 they had no tab: Funding to approve sat behind the Received tab and the other two only on the Dashboard.
- Filter **Show**: **Funding to approve**, **Paused by budget**, **Changes waiting for funding**, each with its count, for example "Paused by budget (1)". One kind is shown at a time; with none chosen, the tab opens on the first kind with rows. Each kind's list pages on its own, 25 a page.
- Columns: **Campaign** (opens its Money tab), **Details** (what else there is to know; a dash on a row with nothing), a day column named for what happened that day (**Since**, **Paused** or **Approved**) and **Amount**. Details and Amount are each left out when no row of the kind has one. Oldest first.
- **Funding to approve** (`&show=to-fund`): an open campaign whose full price is paid, with no funding approval in force: none was given yet, or one of its payments was reversed. A part-paid campaign is not here; it is under Invoices, **Owing**. **Since** is the day of the payment or credit note that completed the price. **Details** says the company when the campaign's name does not already carry it. Amount: the money received. Finance acts with **Approve funding** on the Money tab. Empty: "No funding to approve."
- **Paused by budget** (`&show=budget-paused`): campaigns paused (and not past their end date) whose latest budget step was a pause. **Details**: the company, when the campaign's name does not already carry it. **Paused** is the day of the campaign's last change. No amount. Finance acts with **Resume** on the campaign. On the preview: one campaign, Cedar Bay Furnishings' Jabi Showroom. Empty: "No campaign is paused by its budget."
- **Changes waiting for funding** (`&show=changes-funding`): change requests Operations approved that wait for funding, on a campaign neither cancelled nor ended. **Approved** is the day of Operations' approval. **Details** says the driver pay limit the change needs in total ("needs a driver pay limit of ₦576,000.00 in total") and the day and time it must be approved before: the campaign's end; or that it is covered now and Operations applies it; or "can no longer be applied" when the campaign changed after the request. No amount, because two changes of one campaign don't add up. They are applied when Finance next approves funding. Empty: "No change is waiting for funding."

#### Received tab

*Address: ?tab=received.*
**What it is for.** Every payment from advertisers. It carries no number: payments here are a record, not waiting work (funding to approve moved to the Funding tab).
- Filters: **Month** (**All**, **This month**, **Last month**) and a search box **Company** (company name). The month applies as soon as it is chosen. The toolbar is labelled **Find payments**.
- Table **Payments received**. A row is one payment. Columns: **Date** (the day the money arrived, as recorded; beneath it "Recorded <day>" when the payment was counted on a different day, Nigeria time), **Company**, **Campaign** (each campaign the payment was applied to, each a link to its Money tab with this payment marked at the top of the Payments list, with **New design** beneath when it paid a new design's invoice; pressing the row opens the first), **How** (**Online** or **Bank transfer**), **Status**, **Amount** (grey unless the payment is Received). Newest arrival first. The month filter uses the day the payment was counted, the same rule as Received this month, so a payment that arrived on 30 Nov and was counted on 1 Dec is under This month in December and reads "Recorded 1 Dec" beneath its date.

**Statuses** (a payment)

| Status | Meaning |
|---|---|
| **Received** | Confirmed and not reversed. On this list a payment reads Received even when some or all of it could not be applied to a campaign; the Campaign column is then blank or names only the campaigns it was applied to. A campaign's own Received figure counts only the amount applied to that campaign. |
| **Reversed** | No longer counted: returned to the advertiser (Reverse, or Record refund). |
| **Not received** | No longer counted because the money never arrived or was later taken back. |
| **Being checked** | The transfer was saved but its amount or currency did not match the confirmation details. The Record payment form makes this very rare. |
| **Not applied** (campaign Money tab only) | An online payment none of which could be applied, on a campaign whose cancellation stops further payments. |

#### Refunds tab

*Address: ?tab=refunds.*
**What it is for.** Cancelled campaigns that still owe the advertiser money back.
- Table **Refunds due**. A row is one cancelled campaign. Columns: **Campaign** (opens its Money tab, where **Record refund** is), **Company**, **Cancelled on**, **Amount** (refund still due). Oldest first. No filters and no row action. Empty: "No refunds due."
- A row leaves when the refund still due reaches zero. Refunds already recorded are listed only on each campaign's Close-out.
- On the preview: Marula Kitchens' Lugbe Lunch Collection, cancelled Fri 4 Dec, refund ₦1,000,000.00.

**Actions**

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Issue invoice** (Invoices > To issue) | Finance (invoices) | On each To issue row while Terrax's invoice details exist | Pop-up "Issue invoice for ₦X?" naming the campaign, and its company when the campaign's name does not say it; button **Issue invoice**. Issues the invoice with the next number. The advertiser sees it on their billing page and on the campaign. Nobody is notified. The row leaves the list. Message: "Invoice issued". | No. A credit note reduces it. |

**Automatic and by hand.** Cardvert tries to issue the invoice the moment the advertiser accepts a quotation; a campaign that was neither cancelled nor rejected reaches To issue when that fails, usually because Terrax's invoice details were missing. Online payments are confirmed automatically when Cardvert processes the payment provider's confirmation, and only the part that can go towards the invoice is applied. Everything else is done by hand on the campaign Money tab.
**Links to other pages.** Every row opens the campaign Money tab (an invoice with its pop-up open, a payment marked).
**How complete it is.** Complete for listing. Demonstration only for real money: online payments use payment test keys on the preview, and the invoice issuer details there are demonstration details.
**Behind the screen.** `GET /api/v1/admin/quote-requests/open`, `GET /api/v1/admin/invoices`, `GET /api/v1/admin/receipts`, `GET /api/v1/admin/money-queues?queue=to_invoice|to_fund|refunds_due` in `app/api/v1/billing.py`; row builders in `app/services/finance_reads.py` (`invoice_rows`, whose `currency` filter applies before paging, `invoice_row` with `amount_after_notes`, `receipt_rows` with `confirmed_at`, `money_queue_rows`, `refunds_due_rows`); the Funding tab reads its three kinds with `readQueueSource` (`frontend/src/app/admin/finance/payments/funding.tsx`, `FUNDING_SOURCES` in `frontend/src/lib/staff/workspaces.ts`); queue rules `to_invoice_clause`, `to_fund_clause` in `app/services/work_sources.py`; Issue: `POST /api/v1/admin/commercial-terms/{id}/invoice` → `issue_terms_invoice` in `app/services/billing/invoices.py`. Page: `frontend/src/app/admin/finance/payments/`.

---

### Driver payouts

*Menu: Finance > Driver payouts; address: /admin/finance/payouts.*
**What it is for.** Paying drivers: pay that waits for a person, what was paid, what went wrong, pay corrections, and bank checks.
**Who uses it.** Finance and Super Admin.

**The header sentence** under the title, one of:
- "Automatic payouts are paused since <day>." (or "Automatic payouts are paused.")
- "Automatic payouts are on, but payments aren't connected." (on, but the payment provider is not set up or its settings are not right)
- "Automatic payouts are on." (no run yet)
- "Automatic payouts are on. Last sent <day>, <time>: N payments, ₦X." (the latest automatic run). On the preview: "Automatic payouts are on. Last sent Mon 7 Dec, 00:00: 0 payments, ₦0.00."
- "Couldn't load whether automatic payouts are on." (could not be read)

**The automatic payouts switch.** Beside the sentence, for a login with the automatic switch permission: **Pause** (shown while on) or **Resume** (shown while paused). Pop-up "Pause automatic payouts?" or "Resume automatic payouts?" with a required **Reason** (at least 3 characters).
- Pause: stops new automatic runs. While paused, pay that staff can already send shows **Automatic payouts paused** in To pay. Automatic transfers already queued stay reserved and are not sent; use **Move to To pay** to cancel eligible ones Cardvert has never tried to send (a flag, a deduction or a correction on one trip also cancels an unsent transfer). Transfers already underway can still finish. Message "Automatic payouts paused".
- Resume: queued automatic transfers can be sent again if they still pass Cardvert's checks. The next worker check (every five minutes) pays the drivers whose ended week has not been sent yet. Message "Automatic payouts resumed".
- Both are recorded with who, when and why, and send an in-app notice to the other Finance staff (or to Super Admin when Finance has nobody): "Automatic payouts paused: Terrax Media paused automatic driver payouts. Open Driver payouts to see why." or "Automatic payouts resumed". The notice opens Driver payouts.
- If automatic payouts stay paused for more than a day, an alert "Payments need checking" ("Automatic payouts have been paused for over a day") appears under Problems.
- Refusals include "Automatic payouts aren't set up, so there is nothing to switch." when the automatic payouts are not installed.
- Undo: press the other button.

**Tabs:** **To pay**, **Paid**, **Problems**, **Corrections**, **Bank checks**. What each tab's number counts:
- To pay: rows of pay waiting for a person. It equals the default list.
- Paid: no number.
- Problems: failed payments waiting for Finance plus open Finance payment alerts. Both lists are on the tab's one page, so the number equals their two totals (on the preview on 7 Dec: 5, of which 1 failed payment and 4 other problems). Still sending is in no number.
- Corrections: corrections worked out and not yet applied. It equals the default list.
- Bank checks: drivers and fleets whose bank details wait for Finance's check. It equals the two lists.

#### To pay tab

*Address: /admin/finance/payouts.*
**What it is for.** Pay that Pay would accept now and that the automatic run will not send, for a lasting reason a person must look at.

A row is listed only for a week that has ended (Monday to Sunday), when the driver has no open dispute. It can be paid once the newest bank account of whoever is paid, the driver or the fleet, has been checked; until then it is listed with the reason and has no **Choose** or **Pay**. In it are the trips whose pay is released, not held and still owed. A driver whose ended week is not ready yet (a trip still open, not worked out or waiting for its release check) is not listed for up to one day after the week ends. Pay already being sent is not listed. Pay the bank returned is.

- Filter **Show**: **By hand** (default: pay the automatic run will not send) or **By hand and automatic**, which adds rows whose whole pay is **Automatic** (their Why reads Automatic); they cannot be chosen or paid here, and the next run still checks whether it can send that pay. Search box **Driver name**; the toolbar is labelled **Find pay**. Empty: "Nothing to pay.", "No pay is waiting." (By hand and automatic) or "No match for …".
- Table **Pay waiting for a person**. A row is one transfer: everything Pay would send now for one driver to one payee. A driver with pay from jobs in a fleet and from other jobs has a row for each. Columns: **Choose** (tick box; the header box chooses every payable row on the page and skips **Automatic** rows), **Driver** (opens the driver record; "to [fleet]" under the name when the fleet is paid), **Trips** (the number and the oldest trip day, for example "43 trips since Sun 29 Nov"; it opens to the trips by week, each with its date, campaign, hours, amount and, when some of its pay goes to money owed back, "₦X went to money owed back"), **Why**, **Amount** (what will be sent, after any money owed back is taken; a driver's own debt never touches a fleet's pay, nor the other way round), **Action** (**Pay**). Oldest first.
- Choosing rows shows a bar (**Chosen pay**) with "N payments, ₦X" and **Clear** and **Pay**.

**Why** words (when a row has several reasons, the first in this order shows):

| Why | Meaning |
|---|---|
| **Automatic payouts paused** | The switch is paused. Every row Finance can pay shows this reason while it lasts. Automatic transfers already queued stay reserved and are not listed here. After **Resume**, Cardvert can send them if they still pass its checks; while paused, **Move to To pay** cancels eligible ones Cardvert has never tried to send, and a flag, a deduction or a correction on one trip also cancels an unsent one. |
| **The bank refused the last payment** | The bank returned the last payment that held some of this pay. Pay sends it again with everything else ready in that row, to the bank account that is checked now. The automatic run never sends it. |
| **New bank account** | The first payment to the current checked bank account of the driver or the fleet. The automatic run never makes a first payment to an account; a person pays it once, and for a fleet that opens it for all its drivers. |
| **An earlier payment was cancelled** | The pay was in a payment that was cancelled: the provider refused it, Finance moved it with Move to To pay, or the bank never received it and the driver is owed less than it now. It shows here only while it meets this list's conditions, and shows this reason only while automatic payouts are on (while they are paused every row says **Automatic payouts paused**). The automatic run never takes it again. |
| **Trip was flagged** | The trip has had a trip flag. |
| **Pay was corrected** | The trip's pay was changed after it was first worked out (a correction or deduction). |
| **Not on weekly pay** | Pay that is not ordinary weekly pay for a trip. |
| **Not in naira** | Pay in another currency. |
| **Weekly amounts differ** | The driver's jobs had different weekly amounts that week. |
| **No weekly amount** | No weekly amount is on record to check the week's pay against. |
| **Over the weekly limit** | The driver's pay for that week, Monday to Sunday, to them and any fleet together, is more than the weekly amount. |
| **New bank details waiting for a check** | Whoever is paid sent bank details that Finance has not checked. The link **Bank checks** opens them. The row can't be paid yet. |
| **Bank details needed** | Whoever is paid has no checked bank account and none waiting for a check, so they must send one. The row can't be paid yet. |
| Needs a person | Any other reason. |

**The Pay pop-up.** Offered from a row's Pay or the bar's Pay.
- Title for one row: "Pay ₦X to <driver>?" or "Pay ₦X to <fleet> for <driver>?". For several: "Pay ₦X in N payments?" with up to five lines "<driver> ₦X" or "<fleet> for <driver> ₦X" and then "and N more".
- When pay goes against money owed back: "No payment will be sent: this pay goes against money owed back." or, for some of several rows, "N of M payments won't be sent: that pay goes against money owed back." Every other row is one transfer.
- One short warning when it applies (the row already says **New bank account**, so the pop-up does not explain it again): "First payment to a new bank account." (one row) or "First payment to a new bank account for N of M payments." This comes from the account itself, so it shows even when the row's Why says "Automatic payouts paused".
- When the bank returned the last payment to the account the row pays: "The bank refused the last payment to this account. Ask the driver to check their bank details first." (one row; for a fleet, "Ask the fleet to check its bank details first.") or "For N of M payments, the bank refused the last payment to the same account. Ask the driver or fleet to check the bank details first." It replaces the new-account warning for that row, and does not show once the account has changed.
- Button **Pay**.

Example: choosing Ifeanyi Nwosu (₦2,816.24) and Kemi Balogun (₦749.55) on the preview gives "Pay ₦3,565.79 in 2 payments?", their two lines and "First payment to a new bank account for 2 of 2 payments."

**On confirm.** In one step the system creates the payment, approves it with the fixed reason "Paid by Finance" and queues every transfer; the transfers go to the bank within minutes. Before anything is saved it works every row out again; if who is paid, the bank account or the amount of any row differs, nothing is sent and the message reads "This pay changed since you opened it. The list is up to date again." Each pop-up carries its own request number, so a repeated click pays once.

**The result message:**
- "Sending N payments, ₦X". Example: "Sending 2 payments, ₦3,565.79".
- When some chosen rows' pay all went against money owed back: "Sending 1 of 2 payments, ₦X. The rest went against money owed back."
- When all of it went against money owed back: "Nothing needed sending: it all went against money owed back".
- Each sending message has a link **See in Paid**, which opens Paid with Status: Sending.
- Refusals: "Payments aren't connected, so nothing was sent." (only Close is offered); "The driver's bank details haven't been checked."; "The driver's bank details changed. Check them first."; "Some of this pay is now on hold.", "Some of this pay is already being paid." or "Some of this pay can no longer be paid." (each followed by "The list is up to date again."); "Some of this pay failed before. Send it again from Problems."; "This pay is being recalculated. Try again in a minute."; "Your login can't pay drivers."; "We couldn't confirm the payment. Check Paid before trying again."

**Effects beyond the page.** The driver is not sent a notice when a payment is sent or paid. Each confirmed transfer moves to Paid and reduces what is owed. On the driver's Earnings page the payment and its trips read "Being sent", then "Paid" with the date, or "Returned by the bank". Pay that went to money the driver owed reads "Went to money you owed". Pay to a fleet names it: "Being sent to [fleet]", "Paid to [fleet]", "Went to money your fleet owed". The fleet owner sees each driver's weekly hours and pay on the fleet's page. The pay leaves To pay at once and appears under Paid > Sending, then Paid when the bank confirms, or under Problems, and again in To pay, if the bank returns it.

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Pay** (row or bar) | Finance (needs both preparing and approving payments) | On To pay rows (not on Automatic rows) | As described above. | No. Once queued it goes to the bank. |

#### Paid tab

*Address: ?tab=paid.*
**What it is for.** Payments the bank confirmed, and payments on their way.
- Filters: **Show** (**Paid** or **Sending**), **Month** (**All**, **This month**, **Last month**; Paid only, by the day the bank's confirmation was recorded), search box **Driver** (with **Search**); the dropdowns apply at once. The toolbar is labelled **Find payments**. A driver can also arrive in the address.
- Table **Payments the bank confirmed** (Paid) or **Payments on their way** (Sending). A row is one transfer. Columns: **Driver** (opens the driver's Payments tab; "to [fleet]" under the name when the fleet was paid), **Trips** (the number; it opens to the trips by week, as in To pay), **Paid** (the day the bank confirmed) or **Sent** (the day the payment was approved; "Not yet" if not approved), **By** ("Automatic" or the person who paid), **Amount**. The list's title says which it is, so there is no Status column. Paid: newest confirmation first.
- Empty: "No payments.", "No payments this month.", "No payments last month." or "No match for …".

#### Problems tab

*Address: ?tab=problems.*
**What it is for.** Everything in driver pay that went wrong and is not cleared, on one page.
- Three lists, one under the other, each under its own heading with its count: **Failed payments**, **Other problems**, then **Still sending**. A list with nothing in it is left out; when all three are empty the tab says "No problems." Each list pages on its own, 25 a page: moving one list to its next page leaves the others where they were. The tab's number is the first two counts together.
- Above the lists, when the automatic run left payments it never tried to send: "N payments weren't sent by the automatic run." While automatic payouts are paused it is followed by **Move to To pay**; while they are on, by "Pause automatic payouts to move them to To pay." instead. This line is in no count.
- Columns in every list: **Driver** (**Automatic payouts** or **Driver payments** where a problem is about a whole run), **What happened**, a day column (**Failed on** for Failed payments, **Raised** for Other problems, **Sent** for Still sending), **Amount**, **Action**.

**Failed payments.** Payments the bank returned, while their pay is still owed and has not gone into a later payment. What happened: the bank's reason when it gave one, otherwise "The bank returned it"; then "₦X is still owed. Ask the driver to check their bank details, then pay it from To pay." (for a fleet, "Ask the fleet to check its bank details"); then the number of trips, which opens to them. Once newer bank details were sent it says instead "New bank details are waiting for a check. Check them in Bank checks, then pay it from To pay.", or "New bank details are checked. Pay it from To pay." Action: **Find in To pay**, which opens To pay with that driver searched, or **Bank checks** while the new details wait. The driver can be missing from To pay for now: while a dispute is open or the trips are held. On the preview: one, Amina Bello, ₦562.34, "The bank returned it", 3 days.

**Failed and refused, kept apart.** The pay of a transfer the bank *returned* (listed here) goes back to To pay as **The bank refused the last payment**. A transfer the payment provider *refused* when it was submitted is cancelled once the provider confirms no transfer exists, raises **Couldn't be sent** under Other problems, and its pay goes back to To pay as **An earlier payment was cancelled**. In both cases a person pays it, as a new payment. When the outcome of a submission is unknown, Cardvert checks it under the same reference rather than sending a second transfer. Whether the automatic run should ever send such pay again is an open question to the owner (REQ-364).

**Other problems.** Open Finance payment alerts. Driver: the driver, or "Automatic payouts", or "Driver payments" for a refusal that covered several drivers. What happened, the trips it is about (campaign and day; several open from their number), and a second line where there is detail:

| Alert | When it is raised | Second line |
|---|---|---|
| **Paid twice** | Confirmed transfers paid the same trip more than it is owed, or the provider returned, for an automatic transfer, a reference already used by another transfer. | none |
| **Weekly pay to check** | Pay the automatic run would otherwise send fails its weekly-limit check: the week's earnings or transfers would exceed the weekly amount, the driver's jobs that week have different weekly amounts, or Cardvert cannot establish a safe weekly limit. | For example "Earned ₦X that week. The weekly amount is ₦Y." or "The driver's jobs pay different weekly amounts that week." |
| **Trip pay not worked out** | A finished trip still has no pay 24 hours after its data was complete. Its driver's week was sent without it. Cardvert keeps trying every five minutes. | "Cardvert keeps trying. If this stays, tell the developer." |
| **Trip pay not released** | A trip's pay is worked out and not held, but still not released 24 hours after it was due. Its driver's week was sent without it. | "The pay is worked out but not released yet. Cardvert keeps trying. If this stays, tell the developer." |
| **Automatic payouts didn't finish** | The automatic run could not run (for example the payout account settings are not valid). | "Restore the payout account settings to continue." (nothing when payments are simply not connected) |
| **Couldn't be sent** | The payment provider refused a transfer outright, or an automatic transfer was blocked and can still be waiting to send. Once Cardvert has confirmed no transfer exists after a provider refusal, the payment is cancelled; its pay returns to To pay only if it still meets that list's conditions (as "An earlier payment was cancelled" for an automatic payment, or as "Automatic payouts paused" while the switch is paused). Other blocked automatic transfers can stay queued. | After a confirmed refusal cancels the transfer: the provider's words when available, then "The pay is back in To pay." On the preview: "Bank is invalid. The pay is back in To pay." Other blocked transfers do not carry that line. |
| **Payments need checking** | The worker's payment health check, every five minutes: payments have stopped making progress, or automatic payouts have been paused for over a day. It raises at most one alert for each health problem per UTC calendar day. | "Payments have stopped making progress (N). Check the pending payments." or "Automatic payouts have been paused for over a day. Review the pause before resuming payouts." |

Action: **Mark followed up**, except on **Trip pay not worked out** and **Trip pay not released**, which close by themselves once the pay is worked out and released. Each new alert also sends an in-app notice to Finance staff (or Super Admin when Finance has nobody): "Automatic payout needs attention: Cardvert found a problem with automatic driver payouts. Open Driver payouts to follow it up." It opens this tab. A failed automatic payment sends Finance the same notice; the payment itself is listed under **Failed payments**, not here.

**Still sending.** Transfers still reserved or submitted an hour after approval, each with its trips. Action: **Check now**, on a submitted transfer with a provider reference. At 40 minutes past each hour the worker checks up to 100 of the oldest submitted transfers with a reference that were approved at least an hour earlier. The separate sending process follows up transfers that still have no reference.

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Check now** | Finance (preparing payments) | A still sending transfer that has a bank reference | Pop-up "Check the payment to <driver>?"; button **Check now**. Asks the provider now and applies the answer. Message: "Paid", "Still sending", or the bank's failure reason ("The bank returned it" if none). Refusals: "This payment hasn't been sent yet." (no payment has the bank's reference), "This payment can't be checked with the bank yet." (the payment is not at a stage the bank can be asked about), "Payments aren't connected, so the bank can't be asked.", "The bank didn't answer. Try again later.", "This changed since you opened it. Reload the page." | Nothing to undo. |
| **Mark followed up** | Finance (automatic switch permission) | Each open alert | Pop-up "Mark followed up" with a required **What was done**; button **Mark followed up**. Closes the alert with the note. It leaves the count. If the alert is gone already: "This changed since you opened it. Reload the page." | No. |
| **Move to To pay** | Finance (automatic switch permission) | When the automatic run has payments it never tried to send and automatic payouts are paused (the server moves them only then) | Pop-up "Move N payments to To pay?" with a required **Reason**; button **Move**. Cancels eligible automatic transfers Cardvert has never tried to send. If the pay still meets that list's conditions it returns to **To pay**. While payouts are paused it shows **Automatic payouts paused**, like every other row; after **Resume** it shows **An earlier payment was cancelled**. Message "N payments moved to To pay" or "Nothing was waiting to move". If automatic payouts were resumed after the page opened, nothing moves and the screen says "Automatic payouts were resumed, so nothing was moved. Pause them first." | No. |

#### Corrections tab

*Address: ?tab=corrections.*
**What it is for.** Correcting one driver's pay for a week after the facts behind it changed (trip data fixed, a late upload, a trip review outcome, a pay mistake).
- Filter **Status** (applies at once; toolbar labelled **Corrections**): **Not applied yet** (default, oldest first), **Applied**, **Out of date**, **All** (these three newest first). Button **New correction** on the right.
- Table **Corrections: Not applied yet** (or Applied, Out of date, All). A row is one correction for one driver and one week, Monday to Sunday, across campaigns. Columns: **Driver** (opens the driver record), **Week**, **Change** ("+₦1,200.00 on 2 trips": the net change; it opens to each trip with its campaign, hours and pay before and after), **Reason**, **Status** (chip **Not applied yet** in gold, **Applied** in green, **Out of date** in red), **Created** (or **Applied** on the Applied view), **Action** (**Apply**, on Not applied yet rows only, under Not applied yet or All). Empty: "No corrections waiting to be applied.", "No corrections applied.", "No corrections out of date." or "No corrections."

**Statuses** (a correction): **Not applied yet** (worked out, no money changed); **Applied** (pay differences written); **Out of date** (pay for that week changed after it was worked out, so it was not applied).

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **New correction** | Finance (pay corrections) | Always | Pop-up "New correction": **Driver** (a search picker), **Week** (any day in it; the whole week, Monday to Sunday, is corrected), **Reason**; button **Preview correction**. The picker lists only drivers with pay a correction could change: at least one finished trip with its pay worked out. It does not matter whether the campaign is now running, paused, ended or cancelled. The server refuses a week that has not started ("That week hasn't started yet. Choose this week or an earlier one.") and a week with no worked-out trip ("This driver has no trip pay in that week, so there is nothing to correct."); a trip that ran past Sunday midnight counts in both weeks. Works out that week's pay again for all the driver's trips, on every campaign, using the trips and rules as they stand now, and saves the result as Not applied yet. Changes no money. Message "Correction ready to apply". | It can be left unapplied. |
| **Apply** | Finance (pay corrections) | Not applied yet rows, under the Not applied yet or All choice | Pop-up "Apply this correction?" showing the change line and the week's trips, a required **Reason** and, when any trip gains pay, **Extra pay can be paid from** (date and time). Works the week out again. If anything changed since, it marks the correction Out of date and says "Pay for that week changed since this was worked out. Create it again." Otherwise it records each trip's own change once. Extra pay waits until the chosen time and the usual trip checks allow release, and can then be paid like any other pay (it shows in To pay as "Pay was corrected"). A reduction lowers the trip's earnings. If cash already paid plus pay already used to settle the driver's debts, less any recovery already collected for the trip, exceeds the revised earnings, the remaining excess can be taken from later pay. Message "Correction applied". If the correction was applied or removed meanwhile: "This changed since you opened it. Reload the page." Applying sends no notice to the driver. Releasing extra pay can create the trip's **Pay ready** notice if one has yet to be sent. Their Earnings page shows the new figures. | No. A new correction can change it again. |

#### Bank checks tab

*Address: ?tab=bank-checks.*
**What it is for.** Checking a driver's bank details before any pay can go to them: new applicants, approved drivers who changed their bank account, and fleets.
- Table **Fleets**, first, only when a fleet waits: **Company** (with the contact's name, phone and email), **Sent in**, **Action** (**Check bank details** and **Couldn't confirm**). Oldest first.
- Table **Bank details waiting for a check**. A row is a driver whose latest identity and bank submission waits for review and whose bank account has not been checked. A new applicant is listed only once they have sent their car too. Columns: **Driver** (opens the driver record), **Sent in** (the day the details were sent; on a phone "Sent in" and the day), **Action** (**Check bank details**). Oldest first. Empty: "No bank checks waiting." On the preview: Nneka Umeh, sent in Thu 5 Nov.

**What a bank account change does to pay.** While the newest bank account of a driver or a fleet is unchecked, none of the pay that goes to it can be paid: To pay lists it as "New bank details waiting for a check" with no Pay, the automatic run skips it, and a failed payment stays under Problems. Once Finance checks the account, pay flows again, but the first payment to that account is never automatic: it waits in To pay as "New bank account" until a person pays it. For a fleet, one payment opens the account for all its drivers. Paying needs only Finance's check; Compliance's review of the submission follows separately.

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Check bank details** | Finance (bank checks and showing bank numbers) | Each row; also in the driver record's header while the driver's latest bank details are unchecked | Pop-up "Check bank details for <driver>" with the button **Show bank details** (every showing is recorded). It shows **Bank**, **Account name** and **Account number**, then a required **Test-transfer reference**: Finance sends a small test transfer outside Cardvert and enters its reference. **Mark as checked** records it. Message "Bank details checked". The driver leaves this list and, when their identity submission still waits, moves to Compliance's Reviews. No notice to the driver. For a fleet, "Bank details checked for <fleet>": a fleet that was waiting becomes active and its owner's page shows the joining link; a suspended one stays suspended. Refused if the fleet has sent newer details ("The fleet sent new bank details. Reload the page."). | No. |
| **Couldn't confirm** (pop-up "Couldn't confirm <fleet>'s account?", button **Ask for other details**) | Finance | Each fleet row | The fleet leaves the list and is emailed to send other bank details; it comes back when they do. Message "<fleet> asked for other bank details". | The fleet sends new details. |

**Automatic and by hand.**
- From Monday 00:00, Nigeria time, the worker checks every 5 minutes and, when automatic payouts are on and connected, queues one transfer for each driver whose ended week is ready and has not been sent. An unfinished trip or check makes its driver wait at most one day. Everything is checked again before the transfer goes to the bank. See the money-out journey for what counts as clean. It takes money the driver owes back before sending.
- Pay the bank returned or the provider refused is never sent again automatically; a person pays it from To pay.
- At 40 minutes past each hour the worker asks the provider about up to 100 of the oldest transfers still submitted an hour after approval that have a transfer reference. The separate sending process follows up transfers that still have no reference.
- The payment health check runs every 5 minutes and raises at most one **Payments need checking** alert for each problem per UTC calendar day.
- A transfer the provider refuses is cancelled once the provider confirms it does not exist, and one "Couldn't be sent" alert is raised. Its pay returns to To pay only if it still meets that list's conditions.
- When a trip's pay is released, the driver gets an in-app notice "Pay ready: Pay for this trip is ready." and Customer Service gets a **Pay released** task if the driver has a verified phone and current WhatsApp consent for contact about pay on that number.

**Links to other pages.** Driver record (Payments tab), campaign record, Compliance Reviews after a bank check.
**How complete it is.** Demonstration only for real transfers. The preview's payment provider runs on test keys, so no real money moves. The seeded bank accounts are not real, so the test provider refuses them: on the preview the result is "Couldn't be sent: Bank is invalid. The pay is back in To pay." Where no provider key is set, Pay says "Payments aren't connected, so nothing was sent."
**Behind the screen.** `GET /api/v1/admin/payout-batches/eligible`, `POST /api/v1/admin/payout-batches/pay`, `GET /api/v1/admin/payout-lines`, `POST /api/v1/admin/payout-batches/lines/{id}/poll`, `/api/v1/admin/payouts/automatic/status|pause|resume|alerts|release-unsent`, `/api/v1/admin/payouts/correction-orders`. Services: `app/services/payout_operations.py` (`payable_driver_rows`, `payout_line_rows`), `app/services/payout_selection.py` (what each driver can be sent now, one rule for the run, the list and Pay), `app/services/disbursements.py` (`pay_drivers`, `failed_payments_waiting`), `app/services/automatic_payouts.py` (`run_automatic_payouts`, `to_pay_reason`, `set_automatic_payouts_paused`, `release_unsent_automatic_payments`), `app/services/payout_corrections.py`, `app/services/payout_balances.py`; schedules in `app/jobs/worker.py`. Screens: `frontend/src/app/admin/finance/payouts/` (refusal words in `actions.ts`), the trips of a transfer in `frontend/src/components/staff/transfer-trips.tsx`, words in `frontend/src/lib/staff/payouts.ts` (`payPlan`, `payReason`).

---

### Campaign record: Money tab

*No menu item; address: /admin/campaigns/<id>?tab=money.*
**What it is for.** Every advertiser money step for one campaign and, once the campaign is cancelled or ended, its close-out. Finance reaches it from every row of the Dashboard's Advertiser payments list and every invoice, payment and refund row. An invoice link (Advertiser payments > Invoices, or a company's Money tab) opens the tab with that invoice's pop-up already open, after checking the invoice is an issued or void invoice of this campaign; closing the pop-up leaves the Money tab, and Back returns to the list. When the linked invoice is an earlier one (the campaign's terms changed since), the Invoice section also shows a button **Open <number>** for it. A payment link from Received opens the tab with that payment read by itself and marked at the top of **Payments** (a screen reader hears "The payment you opened:"), even when it is older than the first 100 payments the tab lists, and only when the payment was applied to this campaign.
**Who uses it.** Every staff login can read it, and every staff login can use **Open invoice** on an issued or void invoice. Every other button changes campaign money and appears only for a login with the matching Finance permission. The rest of the campaign record (header, Overview, Cars, Artwork, Changes, Reports, Activity) is explained in the Operations part.

**The top line.** When the campaign is paused by budget (the progress line says so): "₦X spent of ₦Y." (X is what is booked, Y the campaign's budget). Beside it, the **main button**: the first that applies of Issue invoice, Record payment, and **Approve funding** or **Change driver pay limit** (only while funding or the limit is what waits). **Write quotation** and **Record refund** are never here: each is the green button of its own section (Quotation, and Close-out beside the refund due) when it is the first step waiting. Every other button sits in its own section.

**Figures** (band **Campaign money**)

| Figure | What it shows, exactly | Opens when clicked |
|---|---|---|
| **Quoted** | Only until there is an invoice: the total including VAT of the accepted terms, or of the latest quotation sent. | Nothing |
| **Invoiced** | The issued invoice's amount after credit and debit notes. | Nothing |
| **Received** | Counted payments still standing that were applied to this campaign. | Nothing |
| **Owing** | Invoiced less Received, never below zero; zero once a cancellation stops payments. Once a new design has an invoice, the note reads "Campaign invoice only, not new designs". | Nothing |
| **Driver pay limit** | The limit in the latest funding approval: the most drivers may be owed on this campaign. Note "Total for all drivers", or "From the approval that no longer counts" once a payment behind it is reversed. | Nothing |

Before there is an invoice the band shows **Quoted** alone, and nothing at all while nothing is priced. From the invoice on it shows the other four, in one row on a wide screen; a dash means no funding approval yet. On the preview's running Wuse Lunch Rush campaign: Invoiced, Received and Driver pay limit each ₦2,500,000.00, and Owing ₦0.00.

#### Sections, running campaign

- **Quotation**, chip **Requested**, **Sent** or **Accepted**. Shows what the advertiser asked for ("5 cars, guaranteed"), each line (campaign service, and printing and fitting when quoted), **VAT 7.5%** (the quoted rate), **Total**, **Guaranteed now** when the accepted quotation has a guarantee (the promise as it stands, and what it was before the advertiser shortened the campaign). With nothing yet: "The advertiser asked for a quotation." or "No quotation asked for." A sent quotation that guarantees more days than the campaign has left says that the advertiser can't accept it and Finance must send a new one. Button **Write quotation** (green, the page's main button while a quotation is asked for) or **Revise quotation**, beside the heading.
- **Invoice** (once the advertiser has accepted a quotation), chip **Owing**, **Part paid**, **Paid**, **Nothing to pay** or **Cancelled**, with its number and issue day beside the heading ("TXM-2026-000010, issued Fri 4 Dec"), and a table **Credit and debit notes** (**Date**, **Kind**, **Reason**, **Amount**) when there are any. **Open invoice**, **Issue invoice**, **Add credit note** and **Add debit note**. Empty: "No invoice yet." or "Terrax's invoice details are missing."
- **Payments** (once there is an invoice or a payment): table with **Date**, **Paid for** (**Campaign** or **New design**), **Method**, **Status**, **Amount**, **Action** (**Reverse payment** or **Mark as not received**). An online payment larger than what was owed shows the part left over, which Finance returns at the bank; **Reverse payment** on it offers only **Never arrived**, unless it paid for a design an ended campaign never printed. Button **Record payment**. Empty: "No payments."
- **Funding** (only with accepted terms): "Approved" with the day beside the heading; or "No funding approved yet."; or, once a payment behind the approval is reversed, "The approval of <day> no longer counts, because a payment behind it was reversed. Finance must approve the funding again" (and, while any of it is owed, "once the full price is paid"). For an invoice credited to zero it says "The price is ₦0.00, so funding can't be approved and nothing can start. Finance must add a debit note, and the advertiser must pay it." While any of the price is owed it says so instead of offering the approval: "₦X of ₦Y paid. The rest must be paid before funding can be approved." ("The full price" when nothing is paid yet; or "before anything new can start." when the approval is still in force), and when a change waits for that, by when. When the price is paid and a change waits: "A change needs ₦X more driver pay limit: it is ₦Y, the new total is ₦Z. Raise the limit before the campaign ends," with day and time ("Approve the funding" while no approval is in force), and **See change** (opens the Changes tab). ₦X is what the limit lacks after what is spare; when no approval is in force it says only "A change needs a driver pay limit of ₦Z". With several waiting, it shows the first that funding will try, says how many wait, and that their new totals are not added up. When the limit covers the change but not every accepted job as well, it says "The jobs and the waiting change need a driver pay limit of ₦Z in total: it is ₦Y now. Finance must raise it.", the same total as in the pop-up. While the advertiser's own change of dates is still to be decided, free extra time needs no money: the note says that change goes first and that Operations decides it. If the only one is out of date, the note says it can no longer be applied and Operations must reject it. Button **Approve funding**, or **Change driver pay limit** while an approval is in force, only once the price is paid in full.
- **New design** (one section for each new design the advertiser asked for, once it is approved), chip with its step (and "Asked for <day>" when there is more than one). Its price (printing, fitting, VAT, total), then its own **Invoice** (number and issue day), **Invoiced** when its notes changed the amount, **Received** and **Owing**, and its notes. Buttons **Write price** or **Revise price**, **Open invoice**, **Issue invoice**, **Record payment**, **Add credit note** and **Add debit note**. None of this money is in the **Campaign money** band, the funding or the driver pay limit. While money is held for a design not yet printed, a line says what to do if it is returned: reverse the payment, add a credit note for all that is left on the invoice, then Operations closes the request.
- **Pay terms**: "₦X a week for 40 hours in the campaign area." (the pay in effect now), with "since <day>" and its reason when it is the only entry; otherwise with a table **Pay history** (**From**, **Weekly amount**, **Reason**). Empty: "No pay terms yet." Button **Set pay terms** or **Change pay terms**.

#### Sections, cancelled or ended campaign

The order changes: the **Campaign money** band, then **Close-out** first (what is left to settle), then the other sections. They are the same sections, with these differences: Write, Revise, Approve funding, Change driver pay limit and the pay terms button are no longer offered. **Issue invoice** is no longer offered on a cancelled campaign, but an ended campaign can still have an invoice to issue. The Funding section is hidden when the campaign never had a funding approval or waiting change, and Pay terms is hidden when it never had pay terms. The **Close-out** section holds, with **Record refund** in its heading when a refund is due:
- **Driver pay not yet paid** (left out when no driver was paid or is owed anything on it): across every driver, what they earned on this campaign less what was paid and less money taken towards debts, never below zero. It is still paid out the normal way.
- **Refund due** (cancelled only): the refund still due (see Money words).
- **Owed back by the advertiser** (only when above zero): refunds paid on payments later found never received.
- A note when a payment also paid for another campaign: "A payment that also paid for another campaign can't be refunded here."
- Table **Driver pay on this campaign**: **Driver** (opens the driver record), **Earned**, **Paid**, **Not yet paid**; up to 100 drivers, then "Showing N of M drivers." Empty: "No driver pay on this campaign."
- Table **Refunds** (when any are recorded): **Date**, **Bank reference**, **Amount**.

On the preview, the cancelled Lugbe Lunch Collection campaign shows **Record refund** at the head of Close-out, Invoiced and Received ₦1,000,000.00, Owing ₦0.00, a dash for Driver pay limit (it never had a funding approval, so no Funding section), the invoice chip **Paid**, one Received payment of Thu 3 Dec, and a Close-out with Refund due ₦1,000,000.00 and "No driver pay on this campaign."

**Statuses.** Quotation: Requested, Sent, Accepted. Invoice and payment statuses as in Advertiser payments: the Invoice section's chip takes the same status the Invoices list shows for that invoice, so a cancelled one reads **Cancelled** in both.

#### The pop-ups and actions

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Write quotation** / **Revise quotation** | Finance (quotations) | Write: a quotation was asked for and none sent. Revise: sent and not yet accepted. Campaign neither cancelled nor ended. | Pop-up "Quotation for <campaign>": what the advertiser asked for; **Quotation reference**; **Service**, **Number of campaigns** and **Price each before VAT (₦)**; an optional **Printing and fitting** block (**What is made**, **Price before VAT (₦)**; filled in as "Printing and fitting"); **VAT (%)** (7.5 by default); **Starts**; **Ends**; **Guarantee cars and days (doubles the price)**, ticked already when the advertiser asked for it, which opens **Guaranteed cars** (at least 3), **Guaranteed days** (no more than the days from Starts to Ends, or the days the campaign has left; count only days cars will really drive) and the total with the guarantee and VAT. The pop-up says that the advertiser must pay the full price before printing starts. Button **Send quotation**. Message "Quotation sent". For a request made on the advertiser site, every active member of the company gets an in-app notice "Quotation ready: A quotation is ready for your review in the campaign." and, unless the company turned email off, an email "Quotation ready for review". The advertiser then accepts it on their site; acceptance issues the invoice automatically. The row leaves Quotations to send. | A revision replaces it until it is accepted. |
| **Write price** / **Revise price** | Finance (quotations) | A new design is approved and its price not yet accepted. Campaign neither cancelled nor ended. | Pop-up "New design for <campaign>": **Quotation reference**, **Printing before VAT (₦)**, **Fitting before VAT (₦)** and **VAT (%)**; button **Send price**. Both amounts are totals for all cars, not per car, and together they must be above zero; the pop-up shows how many offers and cars are on the old design now. The advertiser can accept it at once, and its members are told in the app and by email. Message "Price sent". | Yes, with Revise price, until the advertiser accepts. |
| **Issue invoice** | Finance (invoices) | Accepted terms, no issued or void invoice, campaign not cancelled, Terrax's invoice details available. It can also appear on a rejected campaign, where the server refuses it. | Pop-up "Issue invoice for ₦X?" showing **Before VAT**, **VAT N%**, **Total**; button **Issue invoice**. Issues the numbered invoice, which the advertiser can see. No notice. Message "Invoice issued". | No. Use a credit note. |
| **Open invoice** | Every staff login | An issued or void invoice exists | A pop-up with the invoice document and a **Print or save as PDF** button (see below). It is already open when the person came from an invoice link. | Nothing to undo. |
| **Add credit note** | Finance (invoices) | An issued invoice, whatever the campaign's state | Pop-up "Credit note": **Amount before VAT (₦)** ("VAT is added at the invoice's rate.") and **Reason** ("The advertiser sees this."); button **Add credit note**. Lowers the invoice amount, Owing and Owed by advertisers. Refused if larger than what is left ("A credit note can't be larger than what is left on the invoice.") or if it would take the invoice below the money already received ("…Credit less, or record a refund."). Message "Credit note added". The company's users get "Your invoice went down" in the app and by email (unless email is off), with what is still to pay. | No. A debit note adds back. |
| **Add debit note** | Finance (invoices) | An issued invoice, except one for a closed new design | Pop-up "Debit note", same fields; button **Add debit note**. Raises the invoice amount and Owing; once production has started it also raises what is booked against the budget, which can lead to a budget pause. Message "Debit note added". The company's users get "Extra charge on your invoice" in the app and by email (unless email is off), with the amount now to pay, and on a running campaign that cars can't start new trips until it is paid. | No. A credit note takes off. |
| **Record payment** | Finance (payments) | An issued invoice with money owing that still takes payments, and no refund due | Pop-up "Record payment", naming the invoice and whether it is for the campaign or a new design: **Amount received (₦)** (filled with the balance), **Part payment** tick box, **Received on**, **Payer name**, **Bank reference**, **Receipt or bank advice number**; button **Record payment**. More than owing is refused ("That's more than the ₦X owing."); less needs Part payment ticked. Saves the bank transfer. If it matches what is owed, it is counted and applied in full: Received rises and Owing falls at once, the advertiser's members get "Payment received" in the app and by email (unless email is off), for example "We received ₦400,000.00. ₦600,000.00 is still to pay.", and an open campaign then shows in Funding to approve once its full price is paid. Message "Payment recorded". If it does not match, it is saved as Being checked, nothing is applied and no notice is sent: "Payment saved, but it didn't match what is owed, so it isn't counted". Refusals include "That bank reference is already recorded." and "This cancelled campaign can't take more payments." | **Reverse payment** is available for confirmed payments. A transfer saved as **Being checked** has no reversal action. |
| **Reverse payment** (payment row) | Finance (payments) | A Received or Not applied payment | Pop-up "Reverse ₦X received <day>?": **Why** (**Returned to the advertiser** or **Never arrived**) and **Reason** ("The advertiser sees this."); button **Reverse payment**. The payment stops counting and leaves the monthly total if it was included. If money from it was applied to the campaign, Received falls, the funding approval no longer counts, and nothing new starts until the full price is paid again and Finance approves funding again. Owing is recalculated, and stays at zero if cancellation stopped further payments. Never arrived also marks it Not received. No money moves: returning money is done at the bank. When it never arrived and money is now owed, the company's users get "Payment didn't arrive" in the app and by email if enabled, with the amount now to pay, and on a running campaign that cars can't start new trips until it is paid; returning a payment sends no notice. The advertiser's billing page shows that the payment was reversed; for a payment marked Not received it shows the reason and any refund the advertiser owes back. Message "Payment reversed". | No. |
| **Mark as not received** (payment row) | Finance (payments) | A Reversed payment not already marked Not received | Pop-up "Mark as not received?" with **Reason**; button **Mark as not received**. Records that a payment already returned never really arrived (for example a later chargeback). If a refund was recorded on it, that amount becomes Owed back by the advertiser. Message "Marked as not received". | No. |
| **Approve funding** / **Change driver pay limit** | Finance (funding) | Accepted terms, campaign neither cancelled nor ended, and the full price paid: confirmed payments, not reversed, cover the whole invoice after its notes, and that is more than zero. It is the main button only while funding is what waits (no approval in force, a change waiting, or accepted and running jobs that need a higher driver pay limit). | **Approve funding** while no approval is in force, **Change driver pay limit** once one is; the pop-up takes the same name and shows **Received**: **Driver pay limit (₦)** (the new total, not the amount to add; filled with the last limit, or the higher total that the accepted and running jobs or a waiting change need; the last limit is left out when it is more than the money received). Under it: "Jobs need ₦X in total." or, when a waiting change sets the figure, "Jobs and the waiting change need ₦X in total."; with a lower limit entered, "Jobs need ₦X. With less, some can't start." (with a change, "or the change waits"), and it can still be approved. **Reason**; button **Approve funding** or **Save limit**. Approves all counted cash standing and the limit, which may not be more than that cash, lower than the driver pay the campaign's jobs already hold, or lower than the current limit while its approval is in force. Once a reversed payment has ended that approval, a lower limit can be chosen. Cardvert then checks waiting changes in the order they were requested: it rejects a change whose original details are no longer valid, applies changes that still fit, and stops at the first valid change that still needs more funding. The funding approval is saved either way. Message "Funding approved" or "Funding approved and the change applied". The campaign leaves Funding to approve. No notice. Production can then start once 24 hours have passed since the payment or credit note that completed the price (the advertiser can agree to an earlier start during them). Refusals: "The advertiser must pay the full price before funding can be approved.", "The driver pay limit can't be lowered while its approval is in force. Enter at least the current limit.", "The driver pay limit can't be more than the funding.", "The campaign's jobs already hold ₦X of driver pay. Enter at least that.", and, when the jobs hold more than the money paid, "The campaign's jobs hold ₦X of driver pay, more than the ₦Y paid, so no limit can be approved. Add a debit note and record its payment, or ask Operations to remove a job from the campaign." | No. A later approval can only raise it, unless a reversed payment ended this one. |
| **Record refund** | Finance (needs both payments and settlements) | A cancelled campaign with a counted payment that still has refund due | Pop-up "Record refund": **Payment** (a choice only when more than one payment has refund due; otherwise "From the <day> ₦X payment."), **Amount (₦)** ("Up to ₦X."), **Bank reference**, **Reason** ("The advertiser sees this."); button **Record refund**. In one step it marks the whole payment Returned to the advertiser (if not already) and records the refund paid with its bank reference. Refund due falls by the amount; Received falls by the whole payment. The refund shows in Close-out; the row leaves Refunds when nothing is left due. The money itself is paid back at the bank by Finance, outside Cardvert. The company's users get "Refund sent" in the app and by email (unless email is off), with the amount and what is still to come, and the advertiser sees "Refund" in their invoice history. Message "Refund recorded"; if only the first half worked: "The payment is marked as returned, but the refund wasn't recorded." with the reason, or, when the answer was lost, "…but we couldn't confirm the refund was recorded. Refresh the page to check before trying again." (pressing again finishes it). | No. |
| **Set pay terms** / **Change pay terms** | Finance (pay terms) | Campaign neither cancelled nor ended | Pop-up with "Drivers keep the pay they accepted.": **Weekly amount (₦)** ("For 40 hours in the campaign area. Fewer hours pay a share."), **Starts** (date and time), **Reason**; button **Save pay terms**. Sets the new weekly amount from the start time; it joins Pay history. The start time must be in the future when Finance saves it, and strictly later than the start of the latest saved pay terms. Both refusals read "A pay change is already scheduled. New pay must start after it." Message "Pay terms changed". No notice. | A later change replaces it from its own start. |
| **Resume** (campaign header) | Finance (budget restart) | A campaign paused by budget whose booked amount is back within budget | Resumes the campaign with a reason. Refused unless a new payment or a bigger budget was recorded since the pause, enough to cover what is booked ("Resuming needs a new payment or a bigger budget since the pause, enough to cover what's booked."). The advertiser's members get "Campaign resumed: Terrax Media resumed a campaign that was paused for budget." in the app and by email. Message "Campaign resumed". | The system pauses it again if it passes its budget. |

**The invoice document** (Open invoice). Heading **Invoice** (or **Void invoice**; a draft is never shown to staff). **Invoice number (serial no.)** and **Date issued (Nigeria time, WAT)**; **From** (Terrax's **Company**, **Address**, **Phone**, **Email**, **RC number**, **TIN**); **Bill to** (**Company**, **Client name**, **Email**, **Phone**, **Address**); **Campaign**, **Campaign duration**, **Payment arrangement** ("Pay the full price before printing starts"); a table of **Services rendered** with **Quantity**, **Unit price (before VAT)** and **Amount (before VAT)**; subtotal, VAT and invoice total; **Corrections and payments** (each note, **Amount after corrections (VAT inclusive)**, **Paid so far**, **Payment status**: "Not yet paid", "Part paid", "Paid" or "Cancelled – nothing to pay"); **Payment details** (Terrax's **Bank**, **Account name**, **Account number**); and signature lines for both sides. It has no address of its own.

**Automatic and by hand.** Cardvert tries to issue the invoice automatically on acceptance; if that fails, Finance can issue it by hand with Issue invoice on a campaign that was neither cancelled nor rejected, once Terrax's invoice details are available. Online payments are confirmed automatically when Cardvert processes the payment provider's confirmation, and only what the invoice can take is applied. Budget pauses happen automatically: every five minutes Cardvert checks campaigns with a positive budget. While booked charges are within the accepted price, it sends no budget warning. Above that price, it uses the highest threshold that applies (80% or 95% of budget), so a jump straight to a higher band or to a pause can skip a warning. If charges also exceed the budget, Cardvert pauses an approved or active campaign. Active users of an active company get the warning or pause notice in the app, and by email if the company allows notice emails; active staff with a department get it in the portal. Everything else on this tab is done by hand.
**Links to other pages.** The Changes tab ("See change"), driver records from Close-out, the Advertiser payments lists.
**How complete it is.** Complete. On the preview the invoice issuer details are demonstration details and online checkout uses test keys.
**Behind the screen.** Reads: `GET /api/v1/admin/campaigns/{id}/commercial`, `GET /api/v1/admin/receipts?campaign_id=`, `GET /api/v1/admin/payout-batches/campaigns/{id}/position`. Writes in `app/api/v1/billing.py`: manual transfers (`process_manual_bank_transfer`), invoice, financial authority (`record_prepaid_cash_authorization`), receipt reverse and not received, invoice corrections (`record_invoice_correction`), refunds (`record_refund_settlement`), budget resume (`resume_campaign_after_budget_pause`); pay terms `POST /api/v1/admin/campaigns/{id}/payout-v4-revisions`. Services in `app/services/billing/`. Screen `frontend/src/app/admin/campaigns/[campaignId]/money/money-tab.tsx` (the `invoice` and `payment` address values, `CloseOut`); the pop-up opened by the address is `openParam` in `frontend/src/components/staff/info-dialog.tsx`; the marked payment is read with `GET /api/v1/admin/receipts?campaign_id=&receipt_id=`; which buttons apply: `moneyActions` in `frontend/src/lib/staff/record-actions.ts`.

---

### Company record: Money tab

*Address: /admin/companies/<id>?tab=money.*
**What it is for.** One company's invoices and what it owes. The rest of the company record (details, invite and login, campaigns, messages, activity) is explained in the Customer Service part.
**Who uses it.** Every staff login reads it. Finance sees **Edit billing details** in the header on every tab (**Billing contact**, **Billing email**, **Billing phone**, **Address line 1**, **Address line 2**, **City**, **State or region**, **Postal code** and **Country**, chosen from a list); a login that may edit all company details (Customer Service, Super Admin) sees **Edit details** instead.

- **Owing**, one line above the table: the unpaid part of the company's issued invoices, the same rule as Owed by advertisers, ₦0.00 when nothing is owed. It shows one amount a line for each currency, while the Dashboard's Owed by advertisers adds naira only.
- Table: the same invoice table as Advertiser payments > Invoices, without the company under the campaign's name; **Total** is the amount after notes, and each invoice number opens the campaign's Money tab with that invoice's pop-up open. Empty: "No invoices."
- The tab is hidden while the company has never signed in and has no campaign, no money owed and no open conversation (on the preview, Maple Courtyard Baker shows no Money tab for this reason).

**Actions.** None on the tab itself. Edit billing details saves the fields; the next invoice issued uses them.
**How complete it is.** Complete.
**Behind the screen.** `GET /api/v1/admin/invoices?organization_id=`; Owing from `outstanding_invoice_totals` in `app/services/billing/invoices.py` via `app/services/company_reads.py`. Screen `frontend/src/app/admin/companies/[organizationId]/page.tsx`.

---

### Driver record: Payments tab

*Address: /admin/drivers/<id>?tab=payments.*
**What it is for.** What one driver was paid, what is on its way and what failed. The rest of the driver record is explained in the Operations and Compliance parts.
**Who uses it.** Every staff login reads it. There are no actions here: Pay is on Driver payouts > To pay, and the header's **Check bank details** (for Finance while the latest bank details are unchecked) is the same pop-up as the Bank checks tab.

- Two figures at the top: **To pay** (the driver's pay that can go into the next payment run) and **Paid** (paid out so far). Under them, what each payee was paid too much, as on the Trips tab.
- Filter **Status** (applies at once): **All** (default), **Paid**, **Sending**, **Returned by the bank**.
- Table **Payments**. Columns: **Date** (the day it was paid, sent or returned), **Status** (**Paid** in plain text, **Sending** or **Returned by the bank**; "to [fleet]" when a fleet was paid; under a returned one Finance also reads the bank's reason), **Trips** (the number; it opens to the trips by week, as in To pay), **By** ("Automatic" or the person), **Amount**. Newest payment first; under Paid, newest confirmation first.
- Returned by the bank lists every payment the bank returned, also one paid again since. A payment cancelled before it was sent is never listed.
- Empty, naming the chosen status: "No payments yet.", "Nothing paid yet.", "Nothing being sent." or "No payments returned by the bank."

**How complete it is.** Complete.
**Behind the screen.** `GET /api/v1/admin/payout-lines?driver_profile_id=&state=`; `payout_line_rows` in `app/services/payout_operations.py`. Screen `frontend/src/app/admin/drivers/[driverId]/page.tsx` (`PaymentsTab`).

---

## 9. Customer Service

Customer Service answers drivers and companies who write in, replies to drivers who dispute a held trip, phones drivers who asked to be contacted on WhatsApp, turns website enquiries into company accounts, and makes sure every company can sign in. Its menu has two items: **Inbox**, whose number is the total of its four kinds of work, and **Companies**, whose number is the companies that need an invite. The department's number (on the Super Admin's list and in the switcher) is the two together.

---

### Inbox

*Menu: Customer Service > Inbox; address: /admin/customer-service.*
**What it is for.** Every conversation, trip dispute, driver contact task and website enquiry for Customer Service, open, waiting or closed, in one table.
**Who uses it.** Customer Service acts; Super Admin too. Anyone else who opens the address sees "This belongs to Customer Service".

**Figures** (the number in brackets after each **Type** choice, for example "Messages (2)"; shown only while **Status** is **Open**, since they count what waits on Customer Service, and left out when the counts could not be read)

| Figure | What it counts, exactly | Opens when chosen |
|---|---|---|
| **Messages** | Conversations whose last message came from the driver or company, leaving out cancellation requests that Operations holds. | Messages, Status Open |
| **Trip disputes** | Driver disputes with no reply yet. | Trip disputes, Status Open |
| **Driver contact** | Contact tasks still open and still needed (a job offer's call only while the offer is open), for drivers whose WhatsApp consent is current on a verified phone. | Driver contact, Status Open |
| **Enquiries** | Website enquiries not yet added as a company and not closed. | Enquiries, Status Open |
| **All**, and the number beside **Inbox** in the menu | The sum of the four. | All, Status Open |

On the preview on 7 Dec the counts read Messages 2, Trip disputes 0, Driver contact 1, Enquiries 1.

**The table.** One table holds every kind of work, in the same columns: **From**, **Type** (only while the Type choice is All), **About**, **Received** (headed **Closed** when Status is Closed), **Status** and **Action**. The name under From opens the item, as pressing anywhere on the row does; the driver's or company's record is linked from the opened item. The kinds below say what each column shows for that kind.

- **Toolbar** (screen-reader name "Find in the Inbox"; every dropdown applies at once). A search box with **Search**, whose label says what it matches: **Name, company or email** on All, then one per Type, given below. **Type**: **All** (the default), **Messages**, **Trip disputes**, **Driver contact**, **Enquiries**. **Status**, the same three choices for every Type, All included: **Open** (the default), **Waiting**, **Closed**. Messages add **From** and **Topic**. The address carries `status=waiting` or `status=closed`; Open has no address value. **Clear** appears when a search, a Status other than Open, or a Messages filter is set, and returns to the chosen Type with nothing else set.
- **Status** means the same for every kind of work:

| Status | Lists | Order |
|---|---|---|
| **Open** | Work waiting on Customer Service: messages (conversations) whose last word was the driver's or company's (not held by Operations), trip disputes with no reply, open driver contact tasks and new enquiries. | Oldest wait first |
| **Waiting** | Messages only: conversations waiting on the customer (staff replied last) and cancellation requests waiting on Operations. Trip disputes, driver contact and enquiries never wait, so those Types are empty here. | Oldest wait first |
| **Closed** | Finished work: resolved conversations, replied trip disputes, driver contact tasks with an outcome, and enquiries added as a company or closed. | Newest closed first: each kind is read from the server in the order its items closed |

- On All, the kinds are merged into one list in that order, by the time each started waiting (a conversation's latest message, otherwise when it came in), or under Closed by the day each was closed. If any part cannot be read, the table says it could not load rather than show part of the list.
- **Received** is the day the row's current wait began (on a phone "Received Thu 3 Dec"). For a message it is the day of the latest message in the conversation: under Open, the customer's latest message; under Waiting, the latest message, usually the staff reply the customer has yet to answer. For every other kind it is the day the item came in. Under Status **Closed** the column is headed **Closed** and shows the day the item closed (resolved, replied, outcome recorded, or added as a company or closed).
- **Status** shows **Open** or **Closed** as plain words, or **Waiting on the customer** or **Waiting on Operations** as a gold chip, with a short line under it for each other fact (given per kind below).
- **Action** is **View** on every row, which opens the same item as the name.
- On a phone a row has the name and the day on its first line, then the type and what it is about ("Driver message, Pay"). Open and Closed are left out, since the Status choice above says it, and so is View, since the row opens.
- 25 a page, with page controls. A search with nothing found says "No match for …". Empty lists: on All "Nothing open.", "Nothing waiting." or "Nothing closed yet."; per Type, for example "No open messages.", "No messages waiting.", "No closed messages.", "No open trip disputes.", "No trip disputes waiting.", "No closed trip disputes.", "No drivers to contact.", "No driver contacts waiting.", "No closed driver contacts.", "No open enquiries.", "No enquiries waiting." and "No closed enquiries."
- Opened from a driver's or company's record, the table lists that driver's or company's conversations only, with **Messages** as the only Type; Clear removes the limit.

#### Messages

**What a conversation is.** A message thread started by a driver (from the driver app) or a company user (from the advertiser site), on a topic, sometimes about a campaign, a trip or a payment. A **Cancellation request** is a conversation a company starts when it asks Terrax Media to cancel a campaign; Operations decides it while the campaign can still be cancelled.

**Filters** (with Type **Messages**).

- Search box "Driver or company name".
- **Status**: **Open** (default), **Waiting**, **Closed**.
- **From**: **All**, **Drivers**, **Companies**.
- **Topic**: **All**, **Pay**, **Trips**, **Campaign or job**, **Cancellation request**, **Billing**, **Account**, **Other**. Drivers can raise Pay, Trips, Campaign or job, Account and Other; companies Campaign or job, Billing, Account and Other; Cancellation request comes from a company's cancellation request.
- On a phone, From and Topic sit under a "Filters" control.

**A message row.** **From**: the name, with **Driver** or **Company** under it. **About**: the topic, with the start of the latest message under it. **Status**: **Open**, **Waiting on the customer**, **Waiting on Operations** or **Closed**. The row opens the conversation.

**The conversation.** A conversation opens on its own, at every width, with a back link "‹ **Inbox**" that returns to the table as it was left (the same Type, Status, filters, search and page). Opened from another page, such as a company's Messages tab, it returns there instead (see [Going back from a record](#going-back-from-a-record)). It shows:

- the name as the page's title (links to the driver or company record), a status chip unless it is Open (**Waiting on the customer**, **Waiting on Operations** or **Closed**), and under it the topic with a link to what it is about (a campaign, or the driver's Trips or Payments tab, for example "Pay, open the driver's payments");
- the button **Resolve** or **Reopen** beside the title, when it applies;
- to the right of the messages on a wide screen, above them on a narrower one: for a driver, **Stage**, **Phone** (masked), **Current job** (a link, or "None"); for a company, **Status** only when it is not Active (the Companies list's word in one line, for example "Invite sent until Sat 5 Dec" or "Invite expired Sat 1 Dec"), **Active campaigns** (running campaigns, as on the Companies list), **Owing** (₦0.00 when nothing is owed);
- every message (screen-reader name "Messages") with its author, and its day and time at the right;
- for a request Operations holds, the note "Operations cancels this campaign.";
- the **Reply** box (up to 2,000 characters) with **Send** and **Send and resolve**.

A conversation that no longer exists says "This conversation no longer exists."

**Statuses**

| Status | Meaning | Moves in | Moves out |
|---|---|---|---|
| **Open** | The last word was the driver's or company's. | A new conversation, or they write again (also on a closed one). | Staff Send (to Waiting on the customer; a cancellation request still held by Operations stays Waiting on Operations) or resolve. |
| **Waiting on the customer** | Staff replied last. | Staff press Send. | They reply (to Open), or staff resolve. |
| **Closed** | Resolved. | Send and resolve, or Resolve. | Reopen, or they write again. |
| **Waiting on Operations** | A cancellation request for a campaign that is approved, active or paused, not past its end and not cancelled. | The company asks to cancel. | **Keep running** resolves the selected request. Cancelling the campaign resolves every open cancellation request for it. If the campaign reaches its end with a request still open, it becomes ordinary Customer Service work. |

Nothing closes a conversation automatically. A conversation holds at most 100 messages.

**Actions**

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Send** | Customer Service | Any conversation. | Adds the reply. **Send** moves an ordinary conversation to **Waiting on the customer**. A cancellation request still held by Operations stays **Waiting on Operations** after Customer Service replies. A driver is told in the app ("Reply to your message"). Each active user of a company is told in the app, and by email ("Terrax Media replied to your message") if the company allows notice emails. They read it on their Help page. Message: "Reply sent". | No. |
| **Send and resolve** | Customer Service | Not on a request waiting on Operations. | Sends the reply and resolves in one step, then opens the next message of the table it was opened from (from All, the next message of the same Status), or returns to that table when there is none. The driver or company is told "Request resolved" (email "Your request is resolved" for companies, by their setting). Message: "Reply sent and resolved". | Reopen. |
| **Resolve** (pop-up "Resolve without replying?") | Customer Service | Open or Waiting on the customer. | Resolves it without a message and moves on as Send and resolve does; the driver or company is told "Request resolved". Message: "Resolved". | Reopen. |
| **Reopen** (pop-up "Reopen this conversation?") | Customer Service | Closed. | Back to Open. Nobody is told. Message: "Reopened". | Resolve. |

Refusals: "Operations decides this cancellation request. You can reply, but not resolve it." and "This conversation is full. Resolve it instead."

**Who else is told.** When a driver or company writes, Customer Service staff get an in-app notice "Message waiting" (Super Admin when Customer Service has nobody). For a request Operations holds, Operations staff get it instead.

**In Activity.** These steps are listed as "Driver message received" or "Company message received" (a new conversation), "Driver added a message" or "Company added a message", "Staff replied to a message" and "Message status updated".

#### Trip disputes

**What a dispute is.** A driver's written objection to a trip whose pay is on hold (its review open or confirmed as a problem), sent from Earnings in the driver app. One per flag.

**Filters** (with Type **Trip disputes**): search box "Driver name"; **Status** as above. A dispute is Open until Customer Service replies, then Closed; it is never Waiting.
**A dispute row.** **From**: the driver. **About**: the campaign, with "Trip <day>" and the pay on hold ("₦X held", when there is any) each on a line under it. **Status**: **Open**, with the trip review's word (**In review**, **Problem confirmed** or **Cleared**, the same words as the trip review) and the reason each on a line under it; or **Closed** with "Replied". The row opens the trip review, where the reply is written.
**Actions.** **Reply** is on the trip review (see Trip review above). Customer Service can reply before Compliance decides; the reply is final.
**Effect beyond the page.** While a driver has any dispute open, none of that driver's pay is sent, to them or a fleet, by the automatic run or by Finance, and the driver is not in To pay. The reply ends that, unless another reason holds the pay.

#### Driver contact

**What a task is.** A reminder to contact a driver by hand. The system creates one when Operations offers the driver a job, or when a trip's pay is released to the driver, but only for drivers whose latest phone is verified and whose current WhatsApp consent covers that phone and that purpose.

**Filters** (with Type **Driver contact**): search box "Driver name"; **Status** as above. A task is Open until an outcome is recorded, then Closed; it is never Waiting.
**A task row.** **From**: the driver. **About**: the reason (**Job offer**, **Pay released** or **Other**; on a phone "Reason:" before it), with the masked phone under it. **Status**: **Open**, or **Closed** with the outcome under it: **Reached**, **No answer** or **Couldn't reach**. The row opens the task's pop-up.

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **View**, or the row (pop-up "Contact <driver>": **Phone**, **Reason** and the link **Open driver** to the driver record; staff who can record the call see the full number as a call link while the task can still be called, everyone else sees the masked number; then **What happened** **Reached**, **No answer** or **Couldn't reach**, required **Note**, button **Save outcome**) | Customer Service (a login without the right to record contacts sees the same facts with only **Close**) | An open task. A closed task opens read only: **Phone**, **Reason**, **Outcome**, **Recorded** (the day) and **Open driver**, with **Close**. | **Save outcome** closes the task with that outcome, whichever it is. Nobody is told. Message: "Outcome saved". Refused when the driver's consent or phone has changed since ("This driver can no longer be contacted on that number, so there is nothing to record.") or someone else recorded it first ("Someone already recorded this contact."). | No. |

**Automatic and by hand.** Once the offer is answered, withdrawn or expires, its contact task drops out of **Open**; with no outcome recorded it is not listed under **Closed** either. A change to the phone or consent hides an unfinished task from every choice. Tasks with an outcome stay under **Closed**. Every other exit is by a person.

#### Enquiries

**What an enquiry is.** A message from the public website's enquiry form: company, contact name, email, phone and what they want.

**Filters** (with Type **Enquiries**): a search box labelled **Company, contact or email** (it matches the company, the contact's name or the email); **Status** as above. A new enquiry is Open; one added as a company or closed is Closed; it is never Waiting.
**An enquiry row.** **From**: the company name, with the contact's name under it. **About**: the start of the message, on one line. **Status**: **Open**; **Closed** with "Added as a company"; or **Closed** for an enquiry closed without a company. The row opens the enquiry.

**The opened enquiry.** The enquiry opens on its own, at every width, like a conversation (the address gains `enquiry=<id>`), with the same back link as a conversation. It shows the company name (a link to the company record once added), the chip **Closed** once it is, the line "Website enquiry, received <day>", then the whole message with its line breaks and, beside it (under it on a narrower screen), **Contact**, **Email** and **Phone** (links that write or call) and, once closed, **Closed** (the day, with "Added as a company" under it when it was). On an Open enquiry Customer Service also sees **Add as company** and **Close enquiry**; either returns to the table it was opened from. An enquiry that no longer exists says "This enquiry no longer exists."

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Add as company** (pop-up "Add <company> as a company", "The login invite goes to this email."; **Login email** filled in from the enquiry and changeable; button **Add company**) | Customer Service | An opened Open enquiry. | Creates the company under the enquiry's name, with the enquiry's email as its billing email, and an invited login for the login email. If email is connected, the login invite is emailed at once and lasts 7 days (see the invite under Company record). The enquiry becomes Closed, "Added as a company". Message: "<company> added. Invite sent.", with **Open company**; or "<company> added. Email isn't connected, so the invite wasn't sent." Refused if the email already has a login ("That email already has a login. Use another email."). | No. Super Admin can suspend the company. |
| **Close enquiry** (pop-up "Close the enquiry from <company>?", "They aren't told, and it can't be reopened."; required **Reason**, 3 to 500 characters, "Only staff see this."; button **Close enquiry**) | Customer Service | An opened Open enquiry. | The enquiry becomes Closed. The reason is kept in the activity history only. Nobody is told; the enquirer receives nothing. Message: "Enquiry closed". | No. |

**Automatic and by hand (Inbox).** Conversations, disputes, contact tasks and enquiries arrive by themselves. Every exit is by a person, except job-offer contact tasks and cancellation requests whose campaign changes.
**How complete it is.** Complete. Messages to companies by email and invites need email to be connected.
**Behind the screen.** Page `frontend/src/app/admin/customer-service/page.tsx` with `table.tsx` (`InboxTable`), `status.tsx` (`rowStatus`, the Open, Waiting and Closed words; `RowStatus` in a list, `TitleStatus` beside a title), `sources.ts` (`readView`, `combined`, `mergeRows`, `closedOn`), `conversation.tsx` (`OpenConversation`), `composer.tsx`, `contact.tsx` (`ContactView`), `enquiries.tsx` (`OpenEnquiry`), `query.ts` (`inboxView`, `INBOX_STATUSES`), conversation words `staffConversationStatus` in `frontend/src/lib/complaints/labels.ts`, actions `actions.ts` there and in `frontend/src/app/admin/companies/actions.ts`. Routes `GET /api/v1/admin/complaints` (Open reads the `needs_reply` queue, Waiting `with_operations` and `waiting`, Closed `resolved`), reply and status change (`reply_as_staff`, `update_as_staff`, `_queue_filters` in `app/services/complaints.py`; `cancellation_request_clause` in `app/services/work_sources.py`); `GET /api/v1/admin/fraud-disputes` (`app/services/fraud_disputes.py`); `GET /api/v1/admin/manual-driver-contact-tasks` (`open_only` for Open, `completed_only` for Closed, newest finished first) and its completion (`list_manual_driver_contact_tasks`, `contact_task_still_needed`, `complete_manual_driver_contact_task` in `app/services/contacts.py`); `GET /api/v1/admin/campaign-enquiries` and `GET …/{enquiry_id}`, `POST …/{enquiry_id}/create-advertiser` and `POST …/{enquiry_id}/close` (`convert_enquiry`, `close_enquiry` in `app/services/campaign_enquiries.py`).

---

### Companies

*Menu: Customer Service > Companies; address: /admin/companies.*
**What it is for.** The directory of advertiser companies in one table, with each company's contact, status, running campaigns and what it owes, and the invite it waits for.
**Who uses it.** Customer Service and Super Admin. Anyone else sees "This belongs to Customer Service". (The company record itself opens for every department.)

**Figures**

| Figure | What it counts, exactly | Opens when clicked |
|---|---|---|
| Number beside **Companies** in the menu | Active companies with no working login and no unused, unexpired invite: none was ever sent, or the last one lapsed or was used up. It is part of Customer Service's department number (Inbox plus Companies). | Companies with the **Status** filter on **Needs an invite**, whose rows are exactly these companies. |

**The list** (screen-reader name "Find companies"). Every company, 25 a page, in one table; there is no separate invite block.

- Search box **Company or contact**: it matches the company name, the campaign and billing contacts' names and emails, and the name or email of the company's active or invited login.
- **Status** filter: **All**, **Needs an invite** (the menu number's rows: No invite sent and Invite expired on active companies), **No invite sent**, **Invite sent**, **Invite expired**, **Active**, **Suspended**, **Disabled**.
- **Sort**: **Name, A to Z** (default), **Newest first**, **Most active campaigns** (on a phone under **Filters**). Status and Sort apply at once. The server filters, searches and sorts before paging. **Clear** appears when anything is chosen.
- Columns:
  - **Company**: opens the company record.
  - **Campaign contact**: the contact's name with the email beneath, or the email alone; a dash when neither is recorded.
  - **Status**: one status word as a chip (below); a sent invite shows the day it ends beneath, for example "Valid until Sat 5 Dec", and an expired one the day it ran out, for example "Expired Tue 1 Dec".
  - **Active campaigns**: the company's running campaigns: Active, not paused and not past their end date.
  - **Owing**: the unpaid part of the company's issued invoices; ₦0.00 when nothing is owed, and one amount a line when it owes in more than one currency. Defined in the Finance part.
  - **Action** (for staff who may manage companies): **Send invite** on a No invite sent row, **Send invite again** on an Invite expired row, nothing while an invite can still be used or the company has a login.
- The whole row opens the company record. On a phone the status stands at the right of the name (Active is left out), then the contact, "3 active campaigns" and "₦X owing", each only when there is something to say.
- Empty: "No companies.", "No company needs an invite.", "No companies with this status." or "No match for …".

**Statuses** (one word, the same in this list, on the company record's header and in the Customer Service conversation pane). The company's own state comes first, then its login.

| Status | Meaning |
|---|---|
| **Suspended** (red) | The company is suspended, or, while the company is active, its login is suspended. |
| **Disabled** | The company is disabled. |
| **Active** | A login is working. This is the usual state: plain grey in the list, left out on a phone and beside the company's name. |
| **Invite sent** (gold) | An invite is still usable; the day it ends shows with it. |
| **Invite expired** (gold) | Invites were sent and every one ran out unused; the day the last one ran out shows with it. |
| **No invite sent** (gold) | No login and no invite was ever sent. |

**Actions**

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Add company** (pop-up "Add company", "The login invite goes to this email."; **Company name**, **Login email**; button **Add company**) | Customer Service | Always. | Creates the company and an invited login for that email and, if email is connected, sends the 7-day login invite. Message: "<company> added. Invite sent.", with **Open company**; or "<company> added. Email isn't connected, so the invite wasn't sent." Refused when the email already has a login. | No. Super Admin can suspend the company. |
| **Send invite** / **Send invite again** (pop-up with the same title, "The login invite goes to this email.", **Email** filled in; button **Send invite**) | Customer Service | Rows whose status is No invite sent (Send invite) or Invite expired (Send invite again). | As on the company record below. Message: "Invite sent". | No. |

**How complete it is.** Complete.
**Behind the screen.** Page `frontend/src/app/admin/companies/page.tsx`, list `frontend/src/app/admin/companies/company-list.tsx` (with `inviteDialog`), filters and sorts `frontend/src/app/admin/companies/query.ts` (`LOGIN_FILTERS`, `SORTS`), status words `COMPANY_STATUS`, `companyStatus` and `inviteEnds` in `frontend/src/lib/staff/companies.ts`. Route `GET /api/v1/admin/advertiser-organizations?q=&login=&sort=` (`list_advertiser_organizations`, `CompanySort` in `app/services/organizations.py`, the one sort allow-list; an unknown sort is refused; `organization_list_counts` in `app/services/list_counts.py`); the status word is `login.company_status`, from `company_status_expression` (the company's state, then `company_login_expression`), and the invite count `invite_needed_clause`, all in `app/services/work_sources.py`; `POST /api/v1/admin/advertiser-organizations` (`create_company_with_invite` in `app/services/advertiser_invites.py`).

---

### Company record

*No menu item; address: /admin/companies/[organizationId].*
**What it is for.** One company: its contacts and login, campaigns, money, conversations and history.
**Who uses it.** Every staff department can open and read it. Customer Service edits details and sends invites; Finance edits billing details only; Super Admin can also suspend and restore the company or its login.

#### The header

The Back link (back to the page the person came from; opened directly, "‹ **Companies**" for Customer Service and Super Admin, and the person's own home for everyone else, since only they can open Companies), the company name and one status chip, the same word as on the Companies list (see the statuses under [Companies](#companies)): **Suspended**, **Disabled**, **Invite sent** (with "Valid until <day>" under the name), **Invite expired** (with "Expired <day>") or **No invite sent**. An Active company has no chip.

Tabs: **Overview**, **Campaigns**, **Money**, **Messages**, **Activity**. Only Overview is shown while the company has never signed in (no login, an invite, or an expired invite) and has no campaign, nothing owing and no open conversation. On the preview, Maple Courtyard Baker shows only Overview for this reason.

#### Header actions

The main button is **Send invite** (or **Send invite again**) when it applies, otherwise **Restore company**. The other buttons follow it, each shown by name: **Edit details**, or Finance's **Edit billing details**, then **Suspend company** and **Suspend login** or **Restore login**. The same buttons stand on every tab.

| Action (pop-up) | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Send invite** / **Send invite again** ("The login invite goes to this email."; **Email** filled in from the login, else the campaign contact's email, else the billing email; button **Send invite**) | Customer Service | The company is active and has no login and no usable invite (chip No invite sent, where it reads Send invite, or Invite expired, where it reads Send invite again). | See "The invite" below. Message: "Invite sent". | A new invite can be sent once this one lapses. |
| **Edit details** (button **Save**) | Customer Service | Always. | Edits **Company name** (required), **Industry**, **Campaign contact**, **Campaign contact email**, **Campaign contact phone** and **Notes**, and, because Customer Service also holds the billing right, **Billing contact**, **Billing email**, **Billing phone**, **Address line 1**, **Address line 2**, **City**, **State or region**, **Postal code** and **Country** (chosen from a list; a saved code that is no country's is kept until another is chosen). These are the names the company sees on its own profile. **Save** and **Cancel** stay in view while the form scrolls, with anything wrong said above them. Nobody is told. Message: "Details saved". | Edit again. |
| **Edit billing details** (button **Save**) | Finance | Always (for staff without the full edit right). | The billing fields only. Explained in the Finance part. | Edit again. |
| **Suspend company** ("Suspend <name>?", "Its people can't use their Cardvert pages and its notifications stop, until you restore it. Their logins still work."; button **Suspend**) | Super Admin | Company active. | The company becomes suspended: its people can still sign in, but the company's Cardvert pages refuse them, and its notifications stop. Its campaigns are not changed. Nobody is told. Message: "Company suspended". | Restore company. |
| **Restore company** ("Restore <name>?"; button **Restore**) | Super Admin | Company suspended. | The company is active again. Message: "Company restored". | Suspend again. |
| **Suspend login** ("Suspend this login?", "<email> can't sign in until you restore the login. The company stays as it is."; button **Suspend**) | Super Admin | The login is active. | That one login stops working. Nobody is told. Message: "Login suspended". | Restore login. |
| **Restore login** ("Restore this login?"; button **Restore**) | Super Admin | The login is suspended. | The login works again. Message: "Login restored". | Suspend again. |

#### The invite

- **When it can be sent.** The button is hidden while an unused, unexpired invite exists. The server refuses only when the company is not active or already has a working login ("This company already has a login."); it does not itself refuse a new invite while an earlier one is still valid.
- **What sending does.** If the email is new, an invited login is created for it and any earlier invited login for the company is turned off; if it is the same invited email, that login is reused. Every earlier unused invite link stops working. A new link is made, valid for 7 days.
- **What the advertiser receives.** An email "Your Cardvert login invite": "Terrax Media has invited you to Cardvert. Choose a password, then sign in. This link works once. If it has expired, ask Terrax Media for a new invite.", with a **Set password** button.
- **What the advertiser does.** Opens the link, chooses a password, and the login becomes active; the chip changes to Active and the company leaves Needs an invite. An old or expired link asks the advertiser to ask Terrax Media for a new invite. The company shows **Invite expired** and returns to **Needs an invite** only if it has no usable link and no active membership. A usable replacement keeps it invited.
- **Refusals.** "Email isn't connected, so the invite wasn't sent." and "That email already has a login. Use another email."

#### Overview tab

**Login** (the login's email), **How they joined** (**Registered online** when the business registered itself, **Added by staff** otherwise), **Billing contact** and **Campaign contact** (name, email and phone, each on its own line; the email and phone are links that write or call), **Address** (one line, ending with the country's name), then **Industry** and **Notes** when there are any. A contact or address nobody has given says "Not given". A company that registered itself starts with the name, email and phone it gave as its campaign contact, and the email as its billing email.

#### Campaigns tab

Every campaign of the company, 25 a page. Columns: **Campaign** (opens the campaign record), **Status** (**Draft**, **In review**, **Approved**, **Active**, **Paused**, **Ended**, **Cancelled**, **Changes asked**, or **Unknown**), **Dates** ("Sun 3 Jan – Wed 10 Feb"; "From <day>" or "Until <day>" when only one is set, "No dates yet" when neither is). A campaign past its end date shows Ended here, as on the campaign lists and the campaign record. Empty: "No campaigns."

#### Money tab

Explained in the Finance part (Company record: Money tab).

#### Messages tab

Every conversation of the company, open, waiting or closed, 25 a page (caption "Messages"). Columns: **Topic** (opens the conversation in the Inbox, with the latest message under it), **About** (the campaign, trip or payment it is about; left out when no message on the page has one), **Last message** (the day), **Status** (**Open**, **Waiting on the customer**, **Waiting on Operations**, **Closed**). Empty: "No messages." The Topic link opens the Inbox, which only Customer Service and Super Admin can open.

#### Activity tab

Who did what to this company and when, newest first, 25 a page.

**Automatic and by hand.** The login state changes by itself when an invite lapses or the advertiser sets a password. Everything else is a person's action.
**Links to other pages.** Campaign records, the Inbox, the Finance invoice views.
**How complete it is.** Complete.
**Behind the screen.** Page `frontend/src/app/admin/companies/[organizationId]/page.tsx`; fields `frontend/src/app/admin/companies/fields.ts`; which actions apply `companyActions` in `frontend/src/lib/staff/record-actions.ts`; actions `sendInviteAction`, `editCompanyAction`, `companyStatusAction`, `loginStatusAction` in `frontend/src/app/admin/companies/actions.ts`. Routes `GET /api/v1/admin/advertiser-organizations/{organization_id}` (`app/services/company_reads.py`), `PATCH /api/v1/admin/advertiser-organizations/{organization_id}/company` (`company_update_capabilities` in `app/api/v1/billing.py`, `update_company_profile`), `POST /api/v1/admin/advertiser-organizations/{organization_id}/login-invite` (`send_login_invite`, `complete_login_invite` in `app/services/advertiser_invites.py`, `ADVERTISER_INVITE_LIFETIME`), `PATCH /api/v1/admin/users/{user_id}`.

---

### Shared records: what Customer Service can do there

The campaign record and the driver record are explained in the Operations part; the Cars, Jobs and Tracking lists too. The trip review is explained in the Compliance part above. None of these is in the Customer Service menu.

- **Trip review.** Customer Service reads everything except the route map and writes the dispute **Reply**. It has no decision buttons, and no place in the Reviews queue or arrows. Its Back link returns to the page Customer Service came from (usually the Inbox, with Type Trip disputes), or, opened directly, to the Inbox.
- **Driver record.** Customer Service reads every tab. **Open messages** links to the Inbox limited to that driver; **Verify phone number** is offered while a verification the driver asked for is waiting; the Trips tab's **Trip review** column opens trip reviews. Everything else is read only.
- **Campaign record.** Customer Service reads every tab, can download reports (**CSV** and **PDF** on the Reports tab) and can open a single trip under review from the Cars tab. It takes no campaign action.
- **Cars, Jobs and Tracking lists.** Read only.

## 10. Administration

Every Administration page is for Super Admin only; anyone else sees "This belongs to Super
Admin". The page title **Administration** sits above three tabs: **Staff**, **Activity** and
**System**; on the Staff tab the **Add staff** button stands beside it. The **System** tab carries
the number of open system health alerts beside its name. A staff member's page and Add staff have
their own title and no tabs; both have the Back link (see [Going back from a
record](#going-back-from-a-record)), which, opened directly, leads to **Staff**. On a phone
"Administration" stands above their title.

### Staff

*Menu: Administration; tab: Staff; address: /admin/administration.*
**What it is for.** The list of every staff login: find a person, see their departments and
status, and add someone.
**Who uses it.** Super Admin.

**Figures.** None. The number beside Administration in the menu counts system health alerts;
the System tab shows the same number, and while it is above zero the menu line opens System.

**Lists and tabs.** One row per staff login (drivers and advertisers never appear; the two
automatic accounts are hidden), newest first, 25 a page.

| Column | Shows |
|---|---|
| **Name** | Full name, which opens the staff member's page, with the email under it |
| **Departments** | The departments by name ("Finance, Compliance"), or "No department" |
| **Status** | Active (in plain grey), Invited, Suspended or Turned off. On a phone only a status other than Active is shown |

Filters: **Name or email** (with **Search**) and **Department** (**All departments**, or one
department; choosing Super Admin shows only Super Admins) and **Status** (**All**, **Active**,
**Invited**, **Suspended**, **Turned off**); the dropdowns apply at once. **Clear** appears when a filter is set.
An empty list says "No match for …" (a search), "No staff match." (a department or status chosen)
or "No staff logins yet."

**Statuses**

| Status | Meaning | Moves in | Moves out |
|---|---|---|---|
| **Active** | Can sign in | Add staff; Restore | Suspend |
| **Suspended** | Cannot sign in; signed out everywhere | Suspend | Restore |
| **Turned off** | Cannot sign in (set outside this screen, for example in seeded data) | not from this screen | Restore |
| **Invited** | A staff login that was invited rather than created; cannot sign in. Add staff never makes one, but older data and the API still can | not from this screen (new staff are created Active) | none on this screen: the page shows no status button and no Set temporary password; the department ticks can still show |

**Actions**

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Add staff** | Super Admin | Always | Opens Add staff | Not applicable |

**Links to other pages.** A name opens the staff member's page.
**How complete it is.** Complete.
**Behind the screen.** `frontend/src/app/admin/administration/(tabs)/page.tsx`;
`GET /api/v1/admin/users?role=admin` (`app/api/v1/admin.py` `admin_list_users`,
`app/services/users.py` `list_users`; staff logins are listed, and counted, only for a login
holding `staff.manage`).

### A staff member  (tab: Staff; address: /admin/administration/staff/…)

**What it is for.** One staff login: change their departments, suspend or restore them, and see
what they did recently.
**Who uses it.** Super Admin.

The page shows the Back link and the person's name, with a status chip unless they are Active.
Under it, **Departments** and **Recent activity** on the left and **Login** on the right, with
**Email** (opens an email to them), **Phone** (starts a call; or "Not given"), **Set temporary
password** and the status button. On a phone the order is Departments, Login, Recent activity.

**Lists.** **Recent activity**: the latest 5 things this person did (not things done to their
login), each with its day and time in Nigeria, or "No activity yet." When there are more, **See
all** opens the Activity tab filtered to this person.

**Actions**

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Save departments** | Super Admin | Not on your own login, and not on the only active Super Admin. The ticks show the current departments; the button works once they change and at least one is ticked. Ticking Super Admin greys out the others. | Pop-up **Change …'s departments?** shows old and new ("Now: Operations. New: Finance, Customer Service.") and "They are signed out and get the new access when they sign in again." It asks **Your password** (the Super Admin's own). **Change departments** saves; **Cancel** closes. The person is signed out on every device; at their next sign-in their menus, counts, notices and permissions follow the new departments, and they no longer see notices of departments they lost. A message confirms "…'s departments changed". Recorded in Activity as "Sign-in account updated". The person is not emailed. | Yes, change them back |
| **Suspend** | Super Admin | Active logins, not your own, not the only active Super Admin | Pop-up **Suspend …?** "They are signed out now and can't sign in until you restore them." **Suspend** confirms; **Cancel** closes. No password is asked. A message confirms "… suspended". The status becomes Suspended, the person is signed out on every device and cannot sign in or reset their password. New notices for their department go to its other active members, or to Super Admins if none are left. Recorded in Activity as "Sign-in account updated". The person is not emailed. | Yes, Restore |
| **Set temporary password** | Super Admin | Active staff logins, not your own | Pop-up **Set a temporary password for …?** "They are signed out everywhere and must choose their own password at the next sign-in. Give them this password yourself." It asks **Temporary password** (at least 12 characters, shown as typed) and **Your password** (the Super Admin's own). **Set password** saves; **Cancel** closes. The person's old password stops working, they are signed out on every device, and reset links already emailed to them stop working. At the next sign-in with the temporary password they go straight to **Change password**, and the normal staff pages and actions are blocked until they choose their own. A staff member whose email works can still use **Forgot password?** instead. A message confirms "Temporary password set for …". Recorded in Activity as "Temporary password set", under the Super Admin who did it. The person is not emailed: the Super Admin tells them the password. | Not as such; set another, or the person changes it |
| **Restore** | Super Admin | Suspended or Turned off logins, not your own, not the only active Super Admin | Pop-up **Restore …?** "They sign in with the password they had." It asks **Your password** (the Super Admin's own). **Restore** confirms; **Cancel** closes. The status becomes Active. A message confirms "… restored". Recorded in Activity as "Sign-in account updated". | Yes, Suspend |

Messages these actions can show: "Enter your password.",
"That password isn't right.", "Too many password attempts. Try again in a few minutes.", "You
can't change your own login.", and "Someone else must stay Super Admin first." when the change
would leave no active Super Admin. Set temporary password can also show "Use a password of at
least 12 characters.", "That is the password they have now. Choose a different one." and "This
login isn't active. Restore it first."

Instead of the department ticks the page shows "You can't change your own departments." on your
own login, and "Another Super Admin must exist before this one can change." on the only active
Super Admin; neither shows a status button. Your own login also has no Set temporary password
(use **Change password**).

Not offered here: sending a reset link by email, editing name, email or phone, activating an
Invited login, or removing a login. Set temporary password is not offered on a Suspended,
Turned off or Invited login.

**How complete it is.** Complete for departments, status and a temporary password; no profile
editing. If the login can't be read, the page keeps its title and Back link and says "Couldn't
load this staff member."
**Behind the screen.** `frontend/src/app/admin/administration/staff/[userId]/page.tsx`,
`departments-form.tsx`, `frontend/src/app/admin/users/user-status-menu.tsx`,
`temporary-password.tsx`, `frontend/src/app/admin/users/actions.ts` (`updateStaffDepartmentsAction`,
`updateUserStatusAction`, `setTemporaryPasswordAction`); `GET` and `PATCH /api/v1/admin/users/{user_id}`,
`POST /api/v1/admin/users/{user_id}/temporary-password`;
`app/services/users.py` (`update_user`: password check, sign-out everywhere, last Super Admin
guard; `staff_change_permissions`; `set_temporary_password`, `can_set_temporary_password`).

### Add staff  (tab: Staff; address: /admin/administration/staff/new)

**What it is for.** Create a staff login.
**Who uses it.** Super Admin.

Fields: **Full name**, **Email**, **Phone (optional)**, **Temporary password** (shown as typed so
it can be passed on; under it "At least 12 characters. Give it to them yourself; no email is
sent."), **Departments** (ticks; **Super Admin**, "Everything, including Administration", greys out
the others) and **Your password** (the Super Admin's own).

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Add staff** | Super Admin | Always | Creates an Active staff login with those departments and the temporary password, opens the new person's page and confirms "… added". Nothing is sent to the new person: the Super Admin gives them the temporary password. At their first sign-in they must replace it before anything else works. From then on they receive their departments' notices. Recorded in Activity as "Sign-in account added". | Suspend the login; it cannot be deleted |

Messages under a field: "Enter a full name.", "Enter an email.", "Check the email.", "Enter a
temporary password.", "Use a password of at least 12 characters.", "Choose at least one
department.", "Enter your password." Refusals, above the button: "That email already has a login."
(the email is already used by any login on Cardvert, staff, driver or advertiser), "That password
isn't right." and "Too many password attempts. Try again in a few minutes." If no answer came
back: "We couldn't confirm the login was added. Look for them in Staff before trying again." A
refused attempt keeps what was typed except the Super Admin's password.

**Links to other pages.** The Back link, to the page the person came from or, opened directly,
to Staff.
**How complete it is.** Complete.
**Behind the screen.** `frontend/src/app/admin/administration/staff/new/page.tsx`,
`frontend/src/app/admin/users/new/create-user-form.tsx`, `department-choice.tsx`,
`frontend/src/app/admin/users/actions.ts` (`createUserAction`); `POST /api/v1/admin/users`
(`app/api/v1/admin.py` `admin_create_user`, `app/services/users.py` `create_user`).

### Activity  (tab: Activity; address: /admin/administration/activity)

**What it is for.** The record of who did what, for checking and investigation.
**Who uses it.** Super Admin, to read.

**Lists.** One row per recorded action, newest first, 50 a page, with **Previous**, **Next**
and "Page 1 of 79" (the preview on 7 Dec).

| Column | Shows |
|---|---|
| **What** | What happened, in plain words ("Signed in", "Funding approved", "Payment send authorised"); an action with no plain name shows "Activity recorded" |
| **By** | The person's name (or email), or **Cardvert** for the automatic accounts and actions with no person |
| **Department** | The departments the person held when they acted, by name; "—" for drivers, advertisers and the system |
| **When** | Day and time in Nigeria, for example "Mon 7 Dec, 14:45" |

Filters, applied as soon as they change: **Person** (**Everyone** or one staff login, from
the 100 newest staff logins; drivers and advertisers cannot be chosen; an older login opened from
its own page's **See all** is named too), **Department** (**All departments** or one: actions by
people who held that department at the time), **What** (**Everything** or one of 15 kinds: Signed in, Sign-in unsuccessful, Sign-in temporarily limited,
Campaign resumed, Campaign paused, Driver updated their details, Driver profile created, Driver
details or status updated, Campaign created, Campaign details updated, Campaign sent for review,
Campaign approved, Changes asked, Campaign scheduled, Campaign started) and **From** /
**To** (Nigeria days, both included). **Clear** resets them. On a phone Person shows and the rest
stand behind **Filters**, which opens by itself when one of them is set. Empty results say "No activity
matches." or "No activity yet."

**What is recorded.** Every action that changes a record, by staff, drivers, advertisers or the
automatic processes; sign-ins, failed sign-ins and sign-outs; password changes and resets; and
some sensitive reads: a private document viewed, a driver's ID number viewed, bank details
viewed, installation photos and their review list viewed, a trip route viewed.
**What is not recorded or not shown.** Opening most pages and lists, searches and figures is not
recorded. Emails and in-app notices are not listed as such. A row does not say which record the
action was on and does not link to it; for example "Sign-in account updated" does not say whose
login was changed.

**How complete it is.** Partly built: the What filter offers 15 of the roughly 200 kinds the
list can show, and rows do not name or link the record.
**Behind the screen.** `frontend/src/app/admin/administration/(tabs)/activity/page.tsx`;
`GET /api/v1/admin/audit-events` (`app/api/v1/audit.py` `admin_list_audit_events`, permission
`audit.read_all`; `app/services/audit.py` `create_audit_event`, `actor_departments_for`); labels
in `frontend/src/lib/status/admin.ts` (`adminActivity`, `activityFilterOptions`, `adminActor`).

### System  (tab: System; address: /admin/administration/system)

**What it is for.** The list of open system health alerts that belong to Super Admin. (Recalculate
a trip is on the driver record's Trips tab.)
**Who uses it.** Super Admin. The tab's name shows how many alerts are open (hidden at zero),
the same number as beside Administration in the menu, which opens this tab while it is above
zero.

#### System health alerts

A table (caption "System health alerts") with one row per open Super Admin alert, newest first,
50 a page, with page controls beyond 50. Columns: **What** (what is wrong in bold, with a count where
there is one, then what to do, for example "Emails failed or are waiting too long (3)" and "Tell the
developer."), **Since** (the day it opened) and **Action** (**Mark followed up**). With none open:
"No alerts."

Who raises them and when: the system runs a set of health checks every five minutes. A check
that finds a problem opens an alert, at most one per check per calendar day (the day changes at
1 a.m. Nigeria time), and tells the active Super Admins in the bell ("Automatic payout needs
attention", which opens System). The checks that land here:

| Alert text | Raised when |
|---|---|
| **Payment updates are waiting** (N) | Updates from the payment or payout provider have waited more than 15 minutes unprocessed |
| **Many location updates were rejected** (N) | In the last 15 minutes at least 20 location updates arrived and a quarter or more were rejected |
| **Location check isn't working** | The location counters cannot be read, show nothing while a trip is being tracked, or could not be written (this last one raises an alert at once) |
| **Location storage needs extending** | Storage for coming location data has not been prepared |
| **Emails failed or are waiting too long** (N) | Emails failed in the last day, or have waited more than 15 minutes unsent (deliberately skipped emails are not counted) |
| **Emails aren't connected yet** | Email sending is not set up |
| **Payment problem to review** or **System check needs attention** | An alert of a kind the system does not recognise |

The other checks go elsewhere: "payments stuck" and "payouts paused for over a day" to Finance's
Problems, and "trips not reporting" to Operations as Tracking alerts.

An alert stays open until someone marks it followed up, even after the problem clears. If the
problem is still there the next day, a new alert opens.

**Actions**

| Action | Who can | When it is offered | What happens | Can it be undone |
|---|---|---|---|---|
| **Mark followed up** | Super Admin | Each open alert | Pop-up **Mark followed up** asks **What was done** (3 to 500 characters); **Mark followed up** confirms. The alert closes with the note and the person's name, and leaves this list, the Administration number and Needs attention. Recorded in Activity (as "Payment problem resolved"). Nobody else is told. If someone closed it first: "Someone already followed this up." | No |

**Automatic and by hand.** Health alerts are raised by the system; closing them is by hand.
**How complete it is.** Complete.
**Behind the screen.** `frontend/src/app/admin/administration/(tabs)/system/page.tsx`,
`frontend/src/app/admin/alert-actions.ts` (`followUpAlertAction`), labels in
`frontend/src/lib/payouts/automatic.ts` (`systemAlertWords`);
`GET /api/v1/admin/payouts/automatic/alerts?department=super_admin`,
`POST /api/v1/admin/payouts/automatic/alerts/{alert_id}/resolve`
(`app/services/automatic_payouts.py` `resolve_automatic_payout_alert`, `raise_alert`); checks in
`app/services/business_health.py` (`health_counts`, `publish_health_alerts`), run by
`app/jobs/business_health.py` every five minutes (`app/jobs/worker.py`).

## 11. Money words explained

Each word below is used on the Finance screens. "Moves real money" means money leaves or reaches a bank account through Cardvert. On the preview nothing real moves: payments use test keys.

### Money from advertisers

**Quotation.** The price Finance sends for a campaign: the campaign line, optional printing and fitting, the guarantee if there is one, VAT and how the advertiser pays. Example: a campaign at ₦930,232.56 before VAT plus VAT at 7.5% (₦69,767.44) is a quotation for ₦1,000,000.00. It only changes the records. The advertiser's members are told in the app and by email when it is sent from their own request.

**Guarantee.** Cars and days promised in a quotation, at double the price before VAT. Without it a quotation promises neither. It is a total, not a minimum for each day. Example: 10 cars for 20 days is 200 car-days; if 180 have run, the campaign is short by 20, and 10 cars driving every day make that up in 2 days, more at the usual five days a week. Operations gives that time free, before the campaign ends.

**Accepted terms.** The quotation the advertiser accepted. From that moment the price is fixed and Cardvert tries to issue the invoice automatically. If it succeeds, the advertiser can see the invoice on their billing page. If not, a campaign that was neither cancelled nor rejected waits on **To issue**, and Finance can issue the invoice once Terrax's invoice details are available. Nobody is notified.

**Invoice.** The bill for the accepted terms, with a number such as TXM-2026-000016. Example: accepted terms of ₦1,000,000.00 give an invoice of ₦1,000,000.00, owing in full until payments are applied to it. It only changes the records; the advertiser sees it on their billing page, with no notice.

**Credit note.** A reduction to an issued invoice, for a discount or work not done. Finance enters the amount before VAT and VAT is added at the invoice's rate. Example: a ₦100,000 credit note on a 7.5% invoice takes ₦107,500 off, so a ₦1,000,000 invoice now asks for ₦892,500. It only changes the records; nobody is notified, and the advertiser sees "Credit note" in their invoice history and on the invoice.

**Debit note.** An addition to an issued invoice, for extra work or a change. Example: a ₦50,000 debit note adds ₦53,750, so a ₦1,000,000 invoice now asks for ₦1,053,750. It only changes the records; once production has started it also raises what is booked against the budget. The company's users are told, with the amount now to pay, and see it as "Extra charge".

**Owing.** What is still unpaid on an issued invoice: its amount after notes less the payments still applied to it, never below zero. Example: a ₦1,000,000 invoice with ₦500,000 applied is owing ₦500,000 and reads Part paid. It only describes the records.

**Recording a payment.** Finance records a bank transfer the advertiser made. If it matches what is owed, it is applied to the campaign in full at once; if not, it is saved as Being checked and does not count. Example: recording ₦500,000 on a ₦1,000,000 invoice (Part payment ticked) makes Received ₦500,000 and Owing ₦500,000. It records money that already arrived at Terrax's bank; Cardvert itself moves nothing. When money is applied, the company's users are told "Funding confirmed" in the app, and by email if the company allows notice emails. An online payment brings that notice only when Cardvert applies some of it to the invoice.

**Being checked.** The transfer was saved but its amount or currency did not match the confirmation details, so it does not count. On the staff form, entering ₦480,000 against ₦500,000 owing without ticking **Part payment** gives an error before anything is saved, so this is very rare. It only changes the records; nobody is told.

**Not applied.** An online payment is confirmed when Cardvert processes the payment provider's confirmation, and only the part that can go towards the invoice is applied. If cancellation stops further payments and none of an online payment could be applied, the campaign's Money tab shows it as Not applied. Example: a ₦200,000 card payment that arrives after a cancellation that takes no more payment shows as Not applied. The money did reach Terrax through the payment provider; Finance returns it outside Cardvert and records the reversal. Nobody is told automatically.

**Reversing a payment.** Marking a confirmed payment as reversed, because it was returned to the advertiser or never arrived. Reversing removes the receipt from the monthly total if it was included. If money from it was applied to the campaign, its Received falls and nothing new starts until the full price is paid again and Finance approves funding again; Owing is recalculated and stays at zero if cancellation stopped further payments. Example: on a running campaign, reversing a ₦1,000,000 payment that was applied in full makes Received ₦0 and Owing ₦1,000,000 again, and the funding approval no longer counts. It only changes the records: any money returned is sent at the bank, outside Cardvert. When it never arrived and money is now owed, the company's users get "Payment didn't arrive" in the app and by email if enabled, with the amount now to pay, and on a running campaign that cars can't start new trips until it is paid; returning a payment sends no notice. The advertiser's billing page shows that the payment was reversed; if Finance marks it Not received, that page shows the reason and any refund the advertiser owes back.

**Not received.** A reversed payment that, it turns out, never really arrived (for example a chargeback after Finance had already refunded it). Example: a ₦1,000,000 payment refunded in full and then marked Not received leaves ₦1,000,000 Owed back. It only changes the records; nobody is told.

**Funding to approve.** An open campaign whose full price is paid, with no funding approval in force. Example: an advertiser pays ₦500,000 of a ₦1,000,000 invoice; nothing can start, and the campaign stays under Invoices, Owing. When the other ₦500,000 arrives, the campaign shows ₦1,000,000 under Funding to approve (Advertiser payments > Funding) until Finance approves it. It only describes the records; nobody is notified.

**Approving funding.** Finance's decision that the campaign's money, paid in full, is enough to commit drivers, with a driver pay limit. Example: with ₦1,000,000 counted, Finance approves funding with a driver pay limit of ₦600,000. It only changes the records; nobody is notified. Cardvert then checks changes waiting for funding in the order they were requested: it rejects a change whose original details are no longer valid, applies changes that still fit, and stops at the first valid change that still needs more funding. The funding approval is saved either way.

**Driver pay limit.** The most the campaign may owe drivers under the funding in force. It can never be more than the counted cash. While the approval is in force it can only go up. Example: ₦1,000,000 counted allows a limit of up to ₦1,000,000; with a limit of ₦600,000, jobs and changes that would take driver pay above ₦600,000 are refused or wait. If a ₦400,000 payment behind it is reversed, nothing of the limit is usable: no job, trip or waiting change starts until the full price is paid and Finance approves funding again, with the same limit, a higher one or a lower one that still covers what the jobs hold. It only changes the records; nobody is told.

**Change waiting for funding.** A campaign change Operations approved that needs more driver pay limit than the campaign has. Example: adding campaign days can need more room under the driver pay limit. Cardvert prices the weeks the extra days add at the weekly amounts already agreed with drivers on accepted or active jobs and checks that against the unused part of the limit; if ₦200,000 more is needed, the change waits. When Finance approves funding, Cardvert checks waiting changes oldest first. It rejects changes whose original details are no longer valid, applies those that still fit, and stops at the first valid change that still needs more funding. Waiting changes are listed on Advertiser payments > Funding, and the campaign's Overview tab counts them apart from changes waiting for a decision. It only changes the records; nobody is notified.

**Production waiting for funding.** The campaign Overview's **Production** line. It reads "Waiting for the advertiser's payment" while any of an issued invoice is owed, "Waiting for funding approval" until Finance approves funding, "Can start after <day, time>" during the 24 hours, "Not started" after that, "Started <day>" after production started, and "Started <day>, then cancelled" on a cancelled campaign whose production had started; one cancelled before that has no Production line. Operations can press **Start production** on an approved, active or paused campaign when the server says it is ready. Cardvert needs confirmed payments that cover the whole invoice after notes, and a funding approval; the 24-hour wait starts at the payment or credit note after which nothing was owing, and the advertiser can agree to an earlier start while it runs. Example: a campaign paid in full at 10:00 on Monday with funding approved can start production from 10:00 on Tuesday. It only describes the records; nobody is notified.

**Paused by budget.** The system pauses a running campaign when what is booked passes both the campaign's budget and its accepted price. Before production, booked means counted cash; after production starts, the invoice amount after notes. Example: a campaign with a ₦1,000,000 budget whose invoice rises to ₦1,075,000 after a debit note is paused. It moves no money. Every five minutes Cardvert checks campaigns with a positive budget. While booked charges are within the accepted price, it sends no budget warning. Above that price, it uses the highest threshold that applies (80% or 95% of budget), so a jump straight to a higher band or to a pause can skip a warning. If charges also exceed the budget, Cardvert pauses an approved or active campaign. Active users of an active company get the warning or the "Campaign paused" notice in the app, and by email if the company allows notice emails; active staff with a department get it in the portal. Paused campaigns are listed on Advertiser payments > Funding under Paused by budget.

### Cancellation and close-out

**Close-out.** The money summary on a cancelled or ended campaign's Money tab: driver pay not yet paid, refund due, owed back, each driver's pay and the refunds recorded. On those campaigns it comes first, right after the figures, and holds **Record refund** when a refund is due. It is a summary, not an action of its own. Example: a cancelled campaign with ₦1,000,000 held and no driver pay shows Driver pay not yet paid ₦0.00 and Refund due ₦1,000,000.00. Nobody is told anything by it.

**Refund due.** When a campaign is cancelled, the cash that must go back to the advertiser, worked out once at cancellation: all cash held if it was cancelled before it was fully paid, or within 24 hours of being fully paid and before production started; otherwise nothing. Later refunds and payments found never received reduce it. Example: the preview's Lugbe Lunch Collection was paid ₦1,000,000 on 3 Dec and cancelled on 4 Dec, so ₦1,000,000 is due. It only describes the records; the advertiser was told the campaign was cancelled, not about the refund.

**Recording a refund.** Finance pays the money back at the bank, outside Cardvert, then records it on the Money tab with the bank reference. Example: recording a ₦600,000 refund on a ₦1,000,000 payment marks the whole payment returned and leaves ₦400,000 still due. It only changes the records. Nobody is notified; the advertiser sees "Refund" in their invoice history.

**Money owed back (recovery) on a campaign.** On Close-out, **Owed back by the advertiser** is a refund Finance paid on a payment later found never received: the advertiser now owes that money to Terrax. Example: ₦1,000,000 refunded, then the original payment is marked Not received: Owed back by the advertiser ₦1,000,000. It only changes the records; nobody is told, and collecting it is done outside Cardvert.

### Money to drivers

**Released pay.** After Cardvert has the final trip data, it checks the trip and records any pay earned; the recorded pay counts in Earned, not yet paid while it waits for release. Cardvert releases it once the trip has passed its current pay check, no flag holds it and any release time set for that pay has arrived. Ordinary trip pay can be released before midnight. Example: a trip earning ₦10,000 on Monday is released after its check and paid the next Monday, by the automatic run or by Finance from To pay. It only changes the records; the first time pay on a trip is released, the driver gets an in-app notice "Pay ready". Customer Service gets a **Pay released** task if the driver has a verified phone and current WhatsApp consent for contact about pay on that number; if the driver was not eligible at the first release, a later release on the trip can still create it.

**On hold.** Pay on a trip with an open or confirmed trip flag; it cannot be paid until the flag is settled. Example: of ₦295,397.26 earned and not yet paid on the preview on 7 Dec, ₦1,964.07 is on hold. It only changes the records; the driver is told separately when the trip is held.

**Driver pay not yet paid.** On a campaign's Close-out, what drivers earned on that campaign less what they were paid and less money taken towards their debts, never below zero. Example: a driver earned ₦50,000, was paid ₦40,000 and owed ₦2,000 from another trip that was taken from this pay: not yet paid ₦8,000. It only describes the records; the pay is still paid out the usual way.

**Money owed back by a driver (recovery).** When cash paid for a trip plus pay used to settle the driver's debts, less any recovery already collected for it, is more than the trip is now worth (after a correction or deduction), the excess is a debt that can be taken from later payments, by Pay and by the automatic run alike. Example: a driver owes ₦3,000; their next ₦10,000 of pay sends ₦7,000 and settles the debt. Taking it moves no money by itself: it lowers the next real transfer. Nobody is notified; the driver's Earnings page shows the figures.

**Automatic payouts.** Drivers are paid every week, usually on Monday, for the week that ended on Sunday. From Monday 00:00, Nigeria time, the worker checks every five minutes and queues one transfer for each driver whose ended week is ready, without anyone pressing Pay; the sending process then submits those transfers to the bank. Example: a driver with 43 clean trips last week gets one transfer on Monday. An unfinished trip or check makes its driver wait at most one day. **Last sent** reports what the run queued; the bank confirms each transfer separately. This moves real money. The driver is not notified of the transfer; their Earnings page shows the payment as "Being sent", then "Paid" with the date.

**An earlier payment was cancelled.** Pay that was in a payment cancelled before it reached the bank (refused by the provider, moved by Finance with Move to To pay, or never received by the bank and more than the driver is owed now). The automatic run never takes it again, and the refused transfer itself is never sent again; while the pay meets To pay's conditions, a person pays it from there as a new payment. Example: on the preview, ₦561.19 of Amina Bello's pay waits as An earlier payment was cancelled. It only changes the records; when the provider refused the transfer, Finance also got a "Couldn't be sent" alert.

**New bank account hold.** While the newest bank account of a driver or a fleet is unchecked, none of the pay that goes to it can be sent. After Finance checks it, the first payment to that account is still never automatic and waits in To pay as "New bank account" until a person pays it. Example: Tunde Adebayo's ₦36,209.42 waits as New bank account on the preview. It moves no money until Finance pays; nobody is notified.

**Weekly pay to check.** Pay the automatic run would otherwise send fails its weekly-limit check: the week's earnings or transfers would exceed the weekly amount, the driver's jobs that week have different weekly amounts, or Cardvert cannot establish a safe weekly limit. The run leaves the pay out for a person and raises an alert. It only changes the records; Finance gets an in-app alert notice.

**Failed payment.** A transfer the bank returned. It stays in **Failed payments** while its pay is still owed and has not gone into a later payment. The pay goes back to **To pay** as **The bank refused the last payment**; Cardvert never sends it again automatically. **Pay** there sends everything ready in that row in one transfer, to the bank account that is checked now, and moves real money. Example: Amina Bello's ₦562.34 transfer was returned; the ₦562.34 waits in To pay with her other pay. A transfer the provider refused when it was submitted is not a failed payment (see An earlier payment was cancelled). When an automatic payment fails, Finance also gets an in-app alert. The driver is not notified.

**Still sending.** A transfer still reserved or submitted an hour after approval. Finance can use **Check now** on a submitted transfer with a provider reference. At 40 minutes past each hour the worker checks up to 100 of the oldest submitted transfers with a reference that were approved at least an hour earlier. The separate sending process follows up transfers that still have no reference. It moves no further money; nobody is told.

**Pay correction.** Working one driver's pay for a week out again after the facts changed, then applying the difference. **Apply** records each trip's own change. Example: a correction for one week reads "+₦1,200.00 on 2 trips"; that is their combined change, so the two amounts can differ. A reduction lowers the trip's earnings. If cash already paid plus pay already used to settle the driver's debts, less any recovery already collected for the trip, exceeds the revised earnings, the remaining excess can be taken from later pay. Extra pay waits until the chosen time and the usual trip checks allow release, and can then be paid like any other pay. Applying a correction sends no notice. Releasing extra pay can create the trip's **Pay ready** notice if one has yet to be sent.

**Bank check.** Finance's confirmation that a driver's bank details are right, by sending a small test transfer outside Cardvert and entering its reference. Example: Finance sends ₦50 to the account, sees it arrive with the right name, and enters the transfer reference. The test transfer is real money but is made outside Cardvert; in Cardvert it only changes the records. Nobody is notified.

## 12. Questions and answers

These are the questions from the owner's review of 7 December 2026, in his order, answered from the portal as built. Where a question asks what should change, the answer says what exists today; recommendations are given separately.

### Overview figures

**What exactly qualifies a campaign as Active?**
A campaign is counted in **Active campaigns** when its status is Active and its end date has not passed. A campaign becomes Active when its first car starts work on it. Approved campaigns with no car working yet, paused campaigns and campaigns past their end date are not counted. The Operations Dashboard uses the same rule, and the figure opens Campaigns with **Status** **Active**, which lists exactly the same campaigns.

**"Cars that drove today: 2 of 19 on jobs": is that two cars out of 19 expected to drive? Why jobs, when the figure is about cars? Are these unique cars, assignments or scheduled journeys?**
Both numbers count different cars, not jobs or journeys, and both now use one rule, a running job: a Running job on a campaign that is Active, not paused and not past its end date. The figure reads, for example, "2 of 12 cars on running jobs". The second number is the different cars on running jobs, the cars expected to drive for pay. The first is the different cars that sent at least one location point today, midnight to midnight Nigeria time, on a trip of a running job, so it is a share of the second and never larger. It speaks of jobs because a job (one car placed on one campaign) is what makes a car expected to drive. On the preview on 7 Dec, before this rule, the note read "of 19 on jobs" while only 3 campaigns were active, because it counted every job stored as Active, including jobs on paused and ended campaigns, and a car could be in the first number without being in the second. The same rule now gives the campaign record's **Cars on jobs**, the campaign list's Cars on jobs column and the ending campaigns in Next 7 days. Neither number opens a list: no list of the cars that drove today exists.

**Received this month: which payments are included?**
Received this month adds up naira payments, online or by bank transfer, confirmed between the 1st of this month and now (Nigeria time) that have never been reversed. It includes money confirmed by the payment provider even if some or all of it could not be applied to a campaign. The campaign's Received figure counts only the money applied to that campaign. It goes by the day the payment was confirmed, not the day the money arrived. A payment saved but not counted is left out, and a payment reversed later drops out of the month it was counted in. The figure opens Advertiser payments > **Received** with **This month** chosen, which uses the same rule; a row counted on a different day than the money arrived reads "Recorded <day>" beneath its date, so the filter can be read from the rows.

**Paid out this month: which payments are included?**
The figure is labelled **Paid to drivers this month**. It is every driver payment in naira that the bank confirmed as paid this calendar month, automatic and Finance payments alike, counted on the day the confirmation was recorded. Payments still being sent and payments the bank returned are not in it. The figure opens Driver payouts > **Paid** with This month chosen, which uses the same rule.

**Owed by advertisers: when do advertisers owe us money, and how does that fit the funding and approval process?**
It is the unpaid part of every issued invoice in naira, added up: for each invoice, its amount after credit and debit notes less the payments still applied to it, never below zero; invoices on a cancelled campaign that takes no further payment are left out. Advertisers owe money even though campaigns are funded before they run because Cardvert tries to issue the invoice the moment the advertiser accepts the quotation, before any money arrives. If that fails, a campaign that was neither cancelled nor rejected waits on **To issue** and counts nothing here until Finance issues the invoice, which it can do once Terrax's invoice details are available. So an issued invoice counts until payments still applied to it cover it, as does the rest after a part payment, a debit note, and a payment that was reversed. In the process the invoice is issued and owed first. Finance approves funding and sets the driver pay limit only after the full price is paid. Production can start once the funding and timing checks have passed. An invoice on a campaign cancelled with a refund due, or with nothing paid before production started, is left out. The figure opens Advertiser payments > **Invoices** filtered to **Owing** and to naira, whose outstanding amounts add up to it.

**Owed to drivers: if payouts are automatic, why is anything outstanding? Is it accrued earnings, scheduled payouts, failed payments or overdue payments?**
The figure is now labelled **Earned, not yet paid**, because the old label read as overdue pay. It totals unsettled trip earnings in naira, so it is mostly accrued earnings, not overdue pay. Confirmed payments and pay used to settle a driver's debts reduce it. It has two parts: pay not yet released (the trip has not yet passed its current pay check, a flag holds it, or a release time set for that pay has not arrived) and released pay not yet paid (waiting for a later automatic run, waiting in To pay for a person, being sent, or returned by the bank). It can be zero. It rises when trip pay is recorded and falls as pay is settled, including amounts used to repay money a driver owes back. The automatic run sends only clean pay of weeks that have ended, one transfer per driver. Pay Finance can send but the run will not appears in To pay, for example a first payment to a new bank account, a trip that was flagged or corrected pay. While payouts are paused, pay Finance can already send shows **Automatic payouts paused** in To pay. Pause leaves queued automatic transfers reserved. **Resume** lets Cardvert try to send transfers that still pass its checks. While paused, **Move to To pay** can cancel eligible transfers Cardvert has never tried to send. A flag, a deduction or a correction on one trip also cancels an unsent transfer; it is made again without that trip. Failed payments are part of it. The note "₦X on hold" (Overview) or "₦X of it on hold." (Finance Dashboard) is the part on trips with an open or confirmed suspicious-trip flag. No list adds up to this figure, so it opens nothing: To pay lists ended weeks only, less money owed back, so it cannot equal a share of it.

### Departments section

**Is Waiting the total of the department's individual items, and Oldest the age of the oldest item?**
Those two columns have been removed: the Departments table now shows only each department's name and, under it, one link per waiting kind above zero, with its count (or **Nothing waiting**, or **Waiting count unavailable** when a count could not be read). The links use the freed width. Each department's line in the Super Admin's menu and in the switcher carries a number, the sum of its menu items, which equals its kinds here added up (see the menu numbers in part 2), and each kind's own list shows the day its items started waiting. The counts are tasks, not people or campaigns. Each kind has its own waiting rule: an accepted job can count while something still blocks its start, and a suspicious trip can still count after its campaign ends or is cancelled. Operations has 5 kinds of task, Compliance 5, Finance 11 and Customer Service 5; each is defined in the Overview section.

### Needs attention

**Which items appear here?**
A fixed list of five kinds of risk, not the oldest items of everything: suspicious trips past their 7-day review, failed driver payments, car approvals that expired on a running job, cars with no trips for 7 days on a running job, and system health alerts.

**What qualifies an item as needing attention?**
Belonging to one of those five kinds. A kind with nothing in it is hidden.

**How are items prioritised?**
Always in the order above, with the first two shown in red. There is no ranking by age or amount.

**Are there age, urgency or severity thresholds?**
Only two time rules: a suspicious trip appears once its flag is more than 7 days old, and a car appears once its 7-day inactivity flag is open. The other kinds appear as soon as they exist.

**When does an item disappear?**
When its count reaches zero: the trip's flag is decided, the failed payment's pay went into a later payment or is no longer owed, the car's approval is renewed or the job ends, the car drives again, or the alert is marked followed up. One exception is listed in the known gaps: Recalculate can give an open, undisputed flag from the route checks a new date if the same check still finds a problem, so the trip can drop out of the late count without being decided if no other overdue flag remains.

### Campaign and driver pipelines

**What does each stage count?**
Campaigns: **In review**; **Approved** (approved, not started, not past its end date); **Active** (running, not past its end date); **Paused** (not past its end date); **Ended** (approved, active or paused campaigns whose end date has passed). Draft, rejected and cancelled campaigns are in no stage. Drivers: **Applied** (a pending application, or added by staff); **Approved** (approved but has not set up their sign-in); **Available** (approved, signed up, no current job); **On a job** (holds an accepted or running job on a campaign still open). Each driver is in one stage only; suspended and not-approved drivers are in none.

### Additional overview information

**Is there one more section, ideally financial, that would make the Overview more useful?**
Today the Overview has the six figures, Departments, Needs attention and the two pipelines, and nothing else. What the data could support without duplicating the figures is covered in the recommendations, which are given separately.

### Date and time

**What does the header show, and on which screens?**
The date line belongs to the frame around every staff page: a clock symbol, then the date and the time of day in Nigeria time, for example "Mon 7 Dec, 2:45 pm". The time moves on each minute while the page is open. "Nigeria time" shows when pointing at it and is read out by screen readers. It appears only on screens at least 1,024 pixels wide, so phones and most tablets never show it.

### Global KPI behaviour

**Which figures can be clicked today, and do the destinations match?**
One rule now holds everywhere: a figure opens a list only when the list's rows are exactly what the figure counts, and every linked figure looks the same without hovering (an underlined amount with an arrow, the whole tile clickable, a focus ring from the keyboard). A figure that cannot be read opens nothing. Every figure in the portal:
- **Overview figures:** **Active campaigns** opens Campaigns with Status Active; **Received this month** opens Received with This month; **Paid to drivers this month** opens Paid with This month; **Owed by advertisers** opens Invoices filtered to Owing and to naira (the outstanding amounts add up to the figure; an invoice in another currency is in neither, and the list says it is naira only). **Cars that drove today** stays plain because no list of those cars exists, and its note "of N cars on running jobs" is a note. **Earned, not yet paid** stays plain because no list holds exactly that total, and its "₦X on hold" note is a part of it.
- **Overview lists:** every department name and waiting count opens its list; all five Needs attention lines open theirs (the late suspicious trips open Reviews with Type **Trips** and Due **Late**, the expired approvals open Jobs with Status **Car approval expired**, the cars not driving Jobs with Status **Not driving 7+ days**). All nine pipeline stages open their own list, with an arrow, also at zero (a stage that cannot be read opens nothing and has no arrow).
- **Operations Dashboard:** **Active campaigns** opens Campaigns with Status Active, **Drivers available** opens Drivers with Status Available and **Offers waiting** opens Jobs with Status **Offer sent**, each with the same rule as the figure, also at zero. **Cars that drove today** stays plain, as on the Overview.
- **Finance Dashboard:** **Received this month**, **Owed by advertisers** and **Paid to drivers this month** open the same lists as on the Overview. **Earned, not yet paid** stays plain, as on the Overview.
- Figures on records stay plain: the campaign Money tab's **Campaign money** band (Quoted until there is an invoice, then Invoiced, Received, Owing and Driver pay limit) describes that one campaign and its sections sit right under it; the company record's **Owing** has its invoices in the table beneath; the driver record's **Pay** band (To pay, Paid) has the driver's trips and Payments tab beside it.
- **Tab and menu numbers:** each tab number, and each number beside a Type choice, is the waiting work there and equals its list: Reviews' Type choices (and, under Trips, Due Late equals the Overview's late count), the Inbox's Type choices, To pay, Corrections, Bank checks, Quotations, Funding (its three kinds together) and Refunds. **Invoices** counts invoices to issue and opens on that view while above zero. Driver payouts' **Problems** shows both its lists on one page, so its number equals their totals. The number beside **Tracking** counts open tracking alerts while its table lists every trip not reporting, and the page says so. Each menu number is the sum of its kinds, and each department's number the sum of its menu items. The Administration number counts system alerts and opens the System tab while above zero; the Companies number opens Companies filtered to Needs an invite while above zero.
- Of the owner's examples: Active campaigns, Available drivers and Offers waiting link and match; pending reviews are Reviews' Type choices; failed payouts open Problems from the Dashboard and Needs attention.

### Departmental KPI relevance

**What figures does each department see today?**
The Overview has six (Active campaigns, Cars that drove today, Received this month, Paid to drivers this month, Owed by advertisers, Earned, not yet paid). The Operations Dashboard has four, under **Now** (Active campaigns, Cars that drove today, Drivers available, Offers waiting). The Finance Dashboard has four (Received this month, Owed by advertisers, Paid to drivers this month, Earned, not yet paid). Compliance and Customer Service have no figure band; their numbers are the counts beside their Type choices. No figure was added for any department; whether these are the right ones for each department is covered in the recommendations.

### Operations: Dashboard

**The page is called Today but holds 47-day-old items, general tasks and a next-seven-days section. Is it really about today?**
No, so it is now called **Dashboard** (in the menu, its title and every link; the address is unchanged), as in Finance. Its sections are named for what they hold: **Now** for the figures (three of the four are totals as of now; "Cars that drove today" keeps its own day in its name), **To do** for every piece of Operations work still open, of any age, oldest first (which is why a row can be 47 days old), **Next 7 days**, which looks ahead, and **Cars to check**, running problems of any age. With All chosen, To do says when it shows only the oldest rows: "The 25 oldest of 60. Choose a kind to see the rest."

**Are "Needs you" and "Needs attention" the same thing?**
No, and the first name is gone. The Operations work list is now **To do** (campaigns to approve, change requests, cancellation requests, jobs ready to start and tracking alerts, one row per task, in a table), and the To pay filter that used the same words is now **To pay by hand** (the rows the automatic run will not pay). "Needs attention" is only the Super Admin Overview's list of five kinds of risk.

**Why does the same campaign appear twice on Today?**
The Dashboard's To do list holds tasks, not campaigns, and its **Type** column says which task each row is. A change request and a cancellation request on one campaign are two tasks.

### Departmental structure and navigation

**How is each department organised today?**
Operations has four menu items (**Dashboard**, **Campaigns**, **Drivers**, **Cars**), with the campaign and driver records and Add driver opened from them. Compliance has three (**Reviews**, with a Type choice for each kind; **Drivers**, where it suspends and restores; **Cars**, opening on the Status choice Approval expired), the last two being the pages Operations also uses. Finance has three (**Dashboard**, **Advertiser payments** with five tabs, among them **Funding**, the one home of its funding work; **Driver payouts** with five tabs). Customer Service has two (**Inbox**, one table with a Type choice for each of its four kinds of work, and **Companies**). Administration is one page with three tabs (**Staff**, **Activity**, **System**). Shared records (campaign, driver, company) open for every department, which keeps its own menu while there; a link to a page two departments share can name the department whose menu it opens in. Each kind of waiting work belongs to one menu item, so the numbers add up the same way in every department. How these should be grouped further is covered in the recommendations.

### Compliance

**What is Compliance responsible for?**
Five decisions: a driver's identity with their bank details (new applications and renewals), each car's documents, each artwork file, each set of installation photos, and each flagged trip. It also records in-person checks on flagged trips and can suspend and restore drivers. It does not check bank accounts (Finance does that first), offer or start jobs (Operations), or answer drivers (Customer Service).

**What is being reviewed?**
Each review record is one stage of one thing. A **Driver** record is one identity and bank submission, marked **Application** for a new applicant or **Renewal** for a driver approved before. A **Car** record is one car's newest documents. An **Artwork** record is one artwork file on an open campaign. An **Installation** record is one set of five photos for one job. A **Trip** record is one trip with at least one open flag; each flag on it is decided separately.

**What does All Drivers represent?**
Nothing by that name exists in the portal: no page, tab, filter or label is called "All drivers", and a Compliance login on the preview on 7 December, at desktop and phone width, showed only Reviews (its menu now also has Drivers and Cars). The nearest real things are Reviews with Type **Drivers** (driver submissions waiting for a Compliance decision) and Operations > **Drivers**, whose Status choices are All, Applied, Approved, Available, On a job, Suspended and Not approved.

**What does Cars at Work represent?**
Nothing by that name exists either. The nearest real things are Reviews with Type **Cars** (car documents waiting for a decision), Operations > **Cars** (the Cars tab, Status **All**), Compliance > **Cars** (opening on the Status choice Approval expired), and the Overview figure "Cars that drove today … of N cars on running jobs", whose second number is the cars on running jobs.

**What does each review record mean, and what happens after each decision?**
Approving a driver's identity or car tells an approved driver in the app and by email, and tells an applicant nothing until the whole application is approved. Once the identity is approved, if a car is also approved, the driver becomes approved, and a new applicant gets the account set-up email at once, after which Operations can offer jobs. Approving a car makes it active until its earliest document expiry and approves the driver if the identity is approved. Approving artwork tells the company and lets Operations offer jobs with it. Approving installation photos lets the job start at once, or later from Operations' Jobs ready to start. Clearing a trip tells the driver and, if nothing else holds it, lets its pay be released once the trip's checks are up to date and any release time has arrived; Finance then pays it by hand from To pay. Confirming a problem tells the driver and keeps the pay held for good. Asking for changes sends the item back with the reason, and it returns to Reviews when resubmitted. Rejecting an applicant ends the application; the driver is not told.

**Which compliance workflows exist today?**
The five review pages reached from Reviews (driver, car, artwork, installation, trip), the in-person check inside a trip review, **Suspend driver** and **Restore driver** on the driver record (reached from Compliance's own Drivers item), and following expired car approvals on Cars with Status Approval expired (its own Cars item). Around them the system does some things by itself: the trip checks raise flags and hold pay; car approvals end at their expiry date; a recorded licence expiry ends the identity approval when it passes; artwork and photos on a cancelled or ended campaign drop out and cannot be decided; and a flag is marked escalated after 7 days, without telling anyone.

**Has anything been removed, hidden or consolidated?**
Yes, on 2 December, in the second round of the redesign. Before it, Compliance's menu had Waiting, Drivers, Campaigns and Trip checks; applicants were decided on a separate applicant page; artwork and installation photos were approved inside the campaign record; and Trip checks had two tabs, Suspicious trips (which could also show decided flags) and In-person checks. All of it was merged into Reviews and the five review pages. Two things were removed rather than moved: the list of decided flags (a decided trip is now found only from the driver record's Trips tab) and the list of in-person checks (now seen only inside each trip review). The Drivers and Campaigns items left the Compliance menu then; on 7 December (REQ-359) **Drivers** and **Cars** came back to it as links to the shared pages Compliance already works in, with no new page or permission. Campaigns is reached by links.

**What genuine gaps exist?**
No list of decided trips or of in-person checks; no list of documents or car approvals about to expire and no reminder to drivers; no way to record an in-person check on a trip without an open flag; no way to release pay on a confirmed trip if the decision was wrong; no final rejection of a car; and no message to a finally rejected applicant. These are listed under the known gaps; how to organise the department is covered in the recommendations.

### Finance: dashboard and payouts

**What happened to the earlier finance sections, including invoices?**
Before the December redesign, staff money lived on one page, Money, with tabs Payment runs, Ready to pay, Automatic, Invoices and Corrections, plus a "Recalculate a trip" link. Now: Ready to pay became **To pay**, with one-step Pay. Automatic became the sentence at the top of Driver payouts with **Pause** and **Resume**, plus Problems > **Other problems**. Invoices became Advertiser payments > **Invoices** (Part paid now sits under Owing). Corrections became Driver payouts > **Corrections**. Recalculate a trip moved to the driver record's **Trips** tab. Payment runs are no longer shown; single payments are listed under **Paid** and **Problems**. The old Refunds filter, which listed refunds already recorded, has no successor; recorded refunds now show only on each campaign's Close-out. New since then: the Dashboard, Quotations, Funding, Received, Refunds, Problems and Bank checks.

**What are To pay, Paid, Problems, Corrections and Bank checks?**
**To pay** is pay a person must send, because the automatic run will not (each row says why). **Paid** is transfers the bank confirmed, and those on their way. **Problems** is failed payments and other payment alerts, as two lists on one page, and, under its own chip, transfers still sending after an hour. **Corrections** is reworking a driver's pay for a week after the facts changed. **Bank checks** is new or changed driver bank details waiting for Finance's test transfer. Whether they should stay tabs is covered in the recommendations.

### Finance: payment confirmation

**What does the payment confirmation show now?**
For one row it asks "Pay ₦X to <who is paid>?"; for several, "Pay ₦X in N payments?" with up to five lines of name and amount and "and N more". Each row is one transfer. It adds a line when a row gets no payment because its pay goes against money owed back, the new bank account warning when it applies, and a line asking for the bank details to be checked when the bank returned the last payment to the same account. It does not repeat the trips, Since or the Why from the table.

**How many bank transfers does one Pay make?**
One per row (a driver and who is paid for their jobs), however many trips and ended weeks it covers. **Sending** means Cardvert queued the transfers; **Paid** shows which transfers the bank confirmed. The message counts payments, for example "Sending 2 payments, ₦3,565.79". When a chosen row's pay all went against money owed back, it says "Sending 1 of 2 payments · … The rest went against money owed back." The number of trips on a row opens to every trip the transfer covers.

### Finance: failed payments

**Is a failed payment sent again automatically?**
No. The pay of a transfer the bank *returned* goes back to **To pay** as **The bank refused the last payment**, and only a person sends it again (D183). A transfer the provider *refused* when it was submitted is cancelled once the provider confirms no transfer exists, raises **Couldn't be sent**, and its pay goes back to To pay as **An earlier payment was cancelled** (D184). When the outcome of a submission is unknown, Cardvert checks it under the same reference instead of sending again. Sending again automatically was not built because Cardvert stores the reason a payment failed only as the provider's free text, so it cannot yet tell a passing fault from a wrong account; whether to build it, and how, is an open question to the owner (REQ-364), with a proposal to first sort real failure reasons into a reviewed list. Transfers still waiting for an answer from the bank are different again: **Still sending** includes transfers still reserved or submitted an hour after approval. Finance can use **Check now** on a submitted transfer with a provider reference. At 40 minutes past each hour the worker checks up to 100 of the oldest submitted transfers with a reference that were approved at least an hour earlier. The separate sending process follows up transfers that still have no reference.

**What does Finance do with a failed payment?**
Asks the driver to check their bank details, presses **Find in To pay** on the payment, then **Pay**. That sends everything the driver has ready in one transfer, to the bank account that is checked now. If the account was wrong, the driver changes it first and Finance checks it. The failed payment then leaves the list. The driver gets no notice, but their Earnings page and Home show the payment as returned by the bank.

**Why is a driver with a failed payment not in To pay?**
Something stops that pay for now: a dispute is open (Customer Service replies), or the trips are held (Compliance decides the flag). Once it is settled the driver returns to To pay.

**How are duplicate payments prevented?**
Pay already in a payment on its way is never put in another; what is sent is always worked out from what each trip is still owed, less money already sent or on its way; each Pay carries its own request number, so a repeated click pays once; the amount is worked out again before sending; and a payment that may have reached the bank is never cancelled.

### Finance: corrections

**What is a correction, and when is it needed?**
A correction works out one driver's pay for one week again, Monday to Sunday, for all their finished trips on every campaign, using the trips and rules as they stand now, and pays or recovers the difference. It is needed when the pay already posted for a week is wrong: after trip data was fixed, a late upload, a trip review outcome or a pay mistake. **New correction** only works it out (**Not applied yet**); **Apply** works it out again and writes the difference once, or marks it **Out of date** if anything changed in between.

**Which drivers can I pick?**
Only drivers with pay a correction could change: at least one finished trip whose pay was worked out, whatever state its campaign is in now. The server applies the same rule: it refuses a week that has not started and a week with no worked-out trip, each with a plain reason.

### Advertiser payments and invoices

**Is Advertiser payments the money received from advertisers?**
It is all money from advertisers in one place: quotations waiting to be sent, invoices, funding work (on its own **Funding** tab: funding to approve, campaigns paused by budget and changes waiting for funding), payments received, and refunds due. Almost every action happens on the campaign's Money tab; this page lists and links.

**What does the invoice table show?**
On the Issued view, one row per invoice: **Invoice** (its number, on one line), **Campaign** (with its company beneath when the name does not say it), **Issued**, **Total** (the amount after credit and debit notes, the one invoiced figure used everywhere, including Owed by advertisers), **Paid** (payments still applied to the invoice) and **Status**, newest first. Nothing was dropped to make it compact.

**I opened invoice TXM-2026-000016 for Marula and landed on a cancelled campaign's Money section. Is the invoice cancelled, or only the campaign?**
Only the campaign. An invoice number now opens the campaign's **Money** tab with that invoice's own pop-up already open, so the invoice is what you see first; closing the pop-up leaves you on the Money tab, and Back returns to the list. The invoice has its own status, shown on the **Invoice** section's chip and in the document's **Payment status**. Invoice statuses (Owing, Part paid, Paid, Nothing to pay, Cancelled) are separate from campaign statuses, so a cancelled campaign's invoice can read **Paid** (fully paid, refund still due), as Marula's does, or Cancelled. The header behind it shows the campaign's own status (here Cancelled). There is still no separate invoice page; whether one would be clearer is covered in the recommendations.

**What do credit note, debit note, reversing a payment, close-out, driver pay limit, refund due, recording a refund, driver pay not yet paid and production waiting for funding mean?**
In short:
- **Credit note**: a reduction to an issued invoice, for a discount or work not done.
- **Debit note**: an addition to an issued invoice, for extra work; after production starts it also counts against the budget.
- **Reversing a payment**: marking a confirmed payment as reversed because it was returned or never arrived; the campaign's Received falls only if money from it was applied; no money moves in Cardvert.
- **Close-out**: the money summary on a cancelled or ended campaign; a view, not an action.
- **Driver pay limit**: the most the campaign may owe drivers under the funding Finance approved.
- **Refund due**: the cash to return when a campaign is cancelled, worked out once at cancellation.
- **Recording a refund**: noting, with the bank reference, a refund Finance already paid at the bank.
- **Driver pay not yet paid**: what drivers earned on the campaign and have not yet received; it is still paid the normal way.
- **Production waiting for funding**: the price is paid but Finance has not approved funding yet, so production cannot start.

Each is explained in full, with an example, what triggers it and who is told, in "Money words explained".

**How was the refund of about ₦1 million on the cancelled Marula campaign worked out, and what does "no driver pay" mean?**
Marula Kitchens' Lugbe Lunch Collection was paid ₦1,000,000 in full and cancelled by Operations, at the advertiser's request, the next day (paid 3 December, cancelled 4 December). It never had a funding approval, production never started and no car ever worked on it. The rule, applied once at the moment of cancelling, is that all cash held is refundable when a campaign is cancelled before it is fully paid, or within 24 hours of being fully paid and before production started; otherwise nothing is refundable. Marula met that rule, so the full ₦1,000,000 held is **Refund due**. **Driver pay not yet paid** reads ₦0.00 and "No driver pay on this campaign" because no driver ever earned anything on it. Operationally, Finance now returns ₦1,000,000 at the bank, then presses **Record refund** in the Money tab's Close-out, beside the refund due, with the bank reference. The payment then shows as Reversed, the refund appears in Close-out, and the campaign leaves Advertiser payments > Refunds. Until then the invoice reads Paid.

**Why does Record refund come before the figures?**
It no longer does. On a cancelled or ended campaign the Money tab shows the **Campaign money** figures, then **Close-out** first, with **Record refund** in its heading beside the refund due, then the other sections. The top line keeps the main button for the other steps (Issue invoice, Record payment, Approve funding).

**Are the quoted, Invoiced and Received amounts really different?**
Yes. The quoted amount is the total of the accepted quotation (or the latest one sent); it leads the Money tab until there is an invoice, and stays in the **Quotation** section. **Invoiced** is the issued invoice after credit and debit notes. **Received** is the payments counted on this campaign and still standing. They are often equal on a campaign paid in full with no notes, but they move apart after a credit or debit note, a part payment or a reversal. **Owing** is Invoiced less Received, and is zero once a cancellation stops further payment.

### Going back

**Where does Back go on a detail page?**
To the page the person came from in that browser tab, named after it, with the same tab, filters, search, page number and scroll position. So Advertiser payments > Invoices, filtered and on page 2, then a campaign's Money tab, goes back to that filtered page 2 of Invoices. Going back again keeps walking home. A page opened directly (pasted address, bookmark, new tab) goes back to a fixed page the person may open: the record's own list when their workspace holds it, otherwise their own home, never a "This belongs to …" page. The staff member's page and Add staff have the same Back link. The full rules are in [Going back from a record](#going-back-from-a-record).

### Account menu

**Why does Change password have an icon and Sign out none?**
Sign out now has an icon too, and every menu follows one rule: within a menu either every item has an icon or none does. Needs attention now names the owner "Super Admin", as the refusal page does. Small inconsistencies of the same kind remain: a staff member's status button says Restore but its confirm button says Confirm reactivation; Restore asks for the password in place while Save departments and Suspend use a pop-up; and for a Super Admin the search hint names drivers, cars, campaigns and companies but also returns staff.

### Customer Service

**What does each part of the Inbox do?**
One table, with a **Type** choice for each of four kinds of work, each with its waiting count, and **All**, which merges them; one **Status** choice for every Type: **Open** (the default, what waits on Customer Service), **Waiting** (messages waiting on the customer or on Operations) and **Closed**. The waiting counts show beside the Type choices only while Status is Open. Every row opens its item, as **View** does. **Messages**: conversations from drivers and companies, with search, **From** and **Topic** filters, the conversation on its own page with a way back to the table, **Send**, **Send and resolve**, and **Resolve** or **Reopen**. **Trip disputes**: drivers' objections to trips on hold; the row opens the trip review, where the reply is written. **Driver contact**: reminders to phone drivers who agreed to WhatsApp contact; the pop-up shows the phone and the reason, and records the outcome; on a closed task it shows the outcome and the day it was recorded. **Enquiries**: website enquiries; the row opens the whole enquiry, with **Add as company** and **Close enquiry**. For daily work the counts, the default Open view and the actions are what matter; the rest is for looking things up. Some controls repeat what a row already shows: From repeats the Driver or Company line under each name. Simplification is covered in the recommendations.

**What is each kind of Inbox item, and when does it leave?**
A message is a conversation started by a driver or a company user (a question, a request or a complaint); it needs a reply while the last word is theirs and leaves when staff reply or resolve it. A cancellation request is a company asking to cancel a campaign; Operations decides it. A trip dispute is a driver's objection to a held trip, one per flag; it leaves when Customer Service replies. A driver contact task is a reminder made when a job is offered or pay is released; it leaves Open when an outcome is recorded, or by itself when the job offer is answered, withdrawn or expires (it can still show as Open on All until an outcome is recorded); a change to the phone or consent hides an unfinished task from both choices. An enquiry leaves when it is added as a company or closed.

**What states can a company and its invite be in, and which actions does each allow?**
One status word now, the same on the Companies list, the company record and the Customer Service pane. The company's own state comes first: **Suspended** (the company, or its login; Super Admin can restore it; no invite) and **Disabled**. Then the login: **Active** (a login works; Super Admin can suspend the company or the login; no invite is offered); **Invite sent**, with the day it ends (an unused invite under 7 days old; no invite is offered, as D185 decided); **Invite expired**, with the day it ran out (every invite ran out; **Send invite again**); **No invite sent** (never invited; **Send invite**). Customer Service can edit details in every state. The owner's suggested labels map onto these: Invitation Required is No invite sent, Invitation Sent is Invite sent, Invitation Expired is Invite expired; the Companies menu number counts No invite sent and Invite expired together (**Needs an invite**).

**Could Companies be one management table with search, filters, sorting and paging?**
It now is one table: Company, **Campaign contact**, Status, Active campaigns (running only), Owing and the row's invite action, 25 a page. Search finds the company or a contact (contact names and emails, a login's name or email); the **Status** filter offers each status word and **Needs an invite**, which the menu number opens; **Sort** offers Name, A to Z, Newest first and Most active campaigns. Still not there: filtering by owing, and the "waiting on us" items across the whole list (only one company's record has them).

## 13. Known gaps and inconsistencies

These are checked problems in the portal's logic or figures as built on the guide's date. They are listed here so the page sections can describe what happens today without argument. Fixing them is tracked as separate requests.

### Across the portal

- **Links to pages the reader cannot open.** On the company record, the Messages tab's Topic links lead to Customer Service pages that Finance, Operations and Compliance cannot open.
- **Jobs are never closed when a campaign pauses or ends.** The figures now count only running jobs (a Running job on a campaign that is Active, not paused and not past its end date), but the jobs themselves stay Running. So the driver pipeline and Drivers with Status On a job still count drivers on paused campaigns, and **Cars on jobs** reads 0 on every Approved and Paused campaign on Campaigns and on a paused campaign's record, although a paused campaign's cars are still on it (its Cars tab lists them under Current).
- **Every alert is worded as a payout problem.** The in-app notice for a new tracking alert (to Operations) and for a Super Admin system check says "Cardvert found a problem with automatic driver payouts. Open Driver payouts to follow it up.", although neither is about payouts; Activity records system alerts as "Payment needs attention" and "Payment problem resolved".
- **Refusals with no reason.** The third step of Recalculate a trip is offered where the server refuses, and the screen shows only a general message such as "That didn't work. Try again." although trying again gives the same result. Finance's actions and Prepare again on a report now give the server's reason in plain words for every refusal the screen can reach; a reason the screen does not know still shows the general message.

### Overview and Administration

- **Health alerts never close themselves.** An alert stays open after its problem clears, and a lasting problem opens a new alert every day.
- **The campaign pipeline's Ended opens nothing.** It counts the same campaigns as Campaigns with Status **Ended**, but the stage has no link.
- **The driver pipeline's links name no workspace.** Drivers now sits in both the Operations and the Compliance menu; the Overview's driver stages always open it under Operations' menu (the first that lists it), even for a Super Admin following Compliance's work.
- **Recalculate cannot change pay.** Pay is worked out once; the third step shows the existing pay unchanged or is refused with a general message, after the first two steps have already been saved.
- **Recalculate restarts the 7-day review clock.** Recalculate can give an open, undisputed flag from the route checks a new date if the same check still finds a problem. The trip can then drop out of the Overview's late count and Compliance's **Late** chip without being decided, if no other overdue flag remains.
- **An Invited staff login is stuck.** It cannot sign in. Its page offers no way to activate it and no Set temporary password, though the department ticks can still show. Add staff never makes one, but older data and the API still can, and a password reset does not activate it.
- **Suspending staff needs no password; restoring does.** Suspend ends a person's access at once with only a confirmation, while Restore and department changes require the Super Admin's password.
- **Activity cannot answer most questions.** The filter offers 15 of about 200 kinds of entry, rows do not name or link the record acted on, and nothing shows who changed a given staff login.

### Operations

- **Not driving 7+ days flags cars on paused campaigns.** The inactivity check includes running jobs on paused campaigns, whose drivers are not allowed to start trips.
- **Tracking alerts are raised at most once a day.** After **Mark followed up**, no new alert appears until the next day (UTC) even if trips are still not reporting.
- **A driver with no application can be given an Active car with no approval.** For a driver with no application, Add car creates a car that is Active at once, with no documents and no Compliance approval.
- **Suspending a car or a driver leaves the job running.** The job stays Running and keeps its money set aside while no trips can start; nobody is told, the driver included, and nothing prompts Operations to cancel or move the job.
- **Drivers are not told when staff remove their job** from a campaign. When the whole campaign is cancelled, they are.
- **Approving does not check dates.** A campaign in review whose end date has already passed can be approved and then shows as Ended at once.
- **No manual pause.** Operations cannot pause a campaign, for example at an advertiser's request; only the budget check can.
- **Drivers whose login is turned off have no Status choice on Drivers**, so on Drivers they show only under **All**, as **Can't take jobs**.
- **The Review photos link can be missing.** The campaign Cars tab checks only the first 100 waiting photo sets across all campaigns.
- **Campaign search finds names only.** The Campaigns list can't be searched by company; the search at the top of every page finds a company by its name.

### Compliance

- **Two flags on one trip.** Reviews lists the trip once and opens only its oldest open flag; a second flag, including one from a failed in-person check, can be opened only after the first is decided. The review page says how many more reviews wait to those who can decide them, but does not link to them.
- **Confirmed trips hold pay for ever.** There is no way to release, reverse or close the held pay, and no rule says what becomes of it.
- **Installation approval can lapse before the start date.** It lasts 7 days and a job cannot start once it lapses, so photos approved more than 7 days before the campaign starts must be sent again. Nobody is told.
- **Escalation tells nobody.** Seven days after a flag is raised it is marked escalated in its history only.
- **No expiry warnings.** Nothing warns of documents or car approvals about to expire, and a recorded licence expiry is not acted on by a scheduled check as car approvals are.
- **"Renewal" on cars** appears for any second submission, including a car never approved that was resent after Ask for changes.
- **Artwork waiting time** counts from the file's first upload, so artwork resent after changes looks older than it is.
- **No final rejection of a car, and no message on rejecting an applicant.** An unacceptable car returns every time it is resent; a finally rejected applicant is not told.
- **Decided trips and in-person checks have no list.** A decided trip is found only from the driver record's Trips tab, and in-person checks only inside each trip review; a check cannot be recorded on a trip without an open flag.

### Finance

- **A funding row with no date shows no waiting time.** On Funding to approve, a row with no payment and no acceptance date shows nothing under Waiting.
- **Driver pay limit can overstate what is usable.** It shows the latest approved limit even after a payment behind it is reversed (its note then says so) or a debit note is not paid yet. Nothing of it is usable until the price is paid in full and, after a reversed payment, Finance approves again.
- **Resume is offered where it can be refused.** It shows once booked is within budget, but the server also requires a new payment or a bigger budget since the pause. The refusal now says so in plain words.
- **No automatic second try.** A returned transfer's pay waits for a person in To pay, however passing the fault; the failure reason is stored only as the provider's free text, so Cardvert cannot yet tell a passing fault from a wrong account. Whether to send it again automatically is an open question to the owner (REQ-364).
- **"Production: Waiting for funding approval" shows too early.** It shows for any campaign not cancelled with neither a funding approval nor an invoice still owed, including draft and in review campaigns.
- **Budget pause waiting time differs.** The Paused by budget list (on the Funding tab and the Dashboard) counts from the campaign's last change, while the count's oldest date uses the pause itself.
- **A Being checked payment has no action.** It cannot be reversed or corrected from the screen.
- **Deduct can exceed the trip's pay.** The server checks that the amount is positive and within its fixed maximum, but accepts a deduction greater than what the trip earned.
- **Issue invoice can show on a rejected campaign.** The campaign Money tab offers it to staff with invoice permission when the quotation is accepted, there is no issued or void invoice, and Terrax's invoice details are available. The server refuses to issue it on a rejected campaign.
- **The Reverse pop-up says "The advertiser sees this."** under Reason, but for a payment returned to the advertiser their billing page shows only a standard Reversed message; the reason appears only when the payment is marked Not received.
- **Pay terms refusals all give one message.** A start time in the past and a start not later than the latest saved pay terms both read "A pay change is already scheduled. New pay must start after it."

### Customer Service

- **The invite cannot be resent while it is still valid.** The server accepts a new invite while one is usable, but the screen offers none, so a lost invite email cannot be replaced until it lapses after 7 days.
- **Dispute reply before the decision.** Customer Service can send the one, final reply before Compliance has decided the trip, and the driver then cannot dispute that flag again.
- **One dispute stops all of a driver's pay.** While a driver has any dispute waiting, none of that driver's pay, on any trip, can be sent, by the automatic run or by Finance.
- **Closed offers stay Open on All.** A closed offer's contact task drops out of **Open** once the offer is answered, withdrawn or expires. It can still show as **Open** on **All** while its phone and consent remain current and no outcome has been recorded.
- **"No answer" closes the task.** Recording No answer or Couldn't reach closes a contact task exactly as Reached does; nothing prompts a second attempt.
