# Owner to-dos

Things only the owner can do or decide, kept in one place so none is lost
(REQ-345). The work register is still [requests.md](requests.md): every item
here points to its request where one exists, and this file adds nothing that
is not also recorded there or in [client-decisions.md](client-decisions.md).
Agents add an item when it comes up, tick it off with the date when it is done,
and remind the owner of the open ones at each update. Last updated 28 Dec 2026.

## Before real drivers use the Android app (REQ-343)

- [ ] **Play Store account, app name and package ID.** Deferred by the owner
  on 27 Nov. Working placeholders: "Cardvert Driver",
  `com.terraxmedia.cardvert.driver`, Terrax Media's account. At Play
  enrolment, upload the permanent key (held by Expo, D179) as the app signing
  key, or phones that installed the APK directly can't update from Play.
- [ ] **Play listing extras.** A privacy policy page, plus a short video
  showing location tracking with the ongoing notification (Google asks for
  this for apps that track location from a notification-backed service).
- [x] **The client's own domain for the app.** From the stage 5 test build,
  the app talks to `https://terraxmedia.com` (live 30 Nov 2026). Email links
  open the app directly only once the permanent key (above) exists.
- [ ] **Read the app-only wording.** Lines written for the app, not taken from
  the website (screen-off tracking, sign-out refusals, battery advice, phone
  check). They will be listed in the stage 1 summary.
- [ ] **Phone test of each stage** on your Android phone, using the test APK
  link posted at each stage.
- [x] **One phone per trip** (owner, 29 Nov 2026): a phone switch during a
  trip isn't a real case.
  - **The rule:** a trip belongs to the phone that started it. Any other
    device just sees that the trip is running elsewhere, and sends nothing.
  - **Dropped:** there is no takeover and no trip token. The server's existing
    rules decide what counts.
  - **Resolved:** stage 1 passed its final Sol review on that basis.
- [x] **Stage 1 server-side follow-ups** (owner, 29 Nov 2026: keep them as
  follow-ups, not part of the app port). Each needs a server change if it is
  ever picked up:
  - **Late points:** a phone that stays offline the whole time can still
    deliver late points to a trip that was ended elsewhere. The server has no
    check on which device sent them.
  - **Website:** the website's driver page can still pick up and continue a
    trip that was started in the app.
- [x] **Fixed in stage 2** (29 Nov 2026): the screen no longer says "Paused"
  once GPS or precise location is back and locations are saving; End is hidden,
  not greyed out, on a trip running on another phone.
- [ ] **App follow-ups.** These don't block; decide whether any is worth doing
  later.
  - **Lost or reinstalled phone:** the trip can't be ended from the app on
    another phone. It ends from the website or by the server's 2-hour
    auto-end.
  - **Photos dropped when leaving Jobs:** photos chosen but not yet sent are
    deleted when the driver leaves the Jobs tab, as when leaving the web page,
    so a driver who glances at Home has to take them again.
  - **Camera on low-memory phones:** Android can close the app while the camera
    is open, and that photo is lost; it could be recovered on reopening.
  - **Retry after a lost reply:** if the reply to "send photos" is lost after
    the server accepted it, a retry resends the same photos; the next reload
    shows them as in review.
  - **Real-phone check:** recording with the screen locked, recovery after
    Android closes the app, stage 2's accept and photo upload, and stage 3's
    Earnings, trip and Profile figures (they should read exactly as on the
    website, including ₦ amounts and dates) still need checking on a real
    phone. The tests only simulate them.
  - **Stage 4 phone check:** choose a PDF from the phone's files for a
    document renewal and send it, once from the phone itself and once from
    Google Drive; renew a car document. These are covered by tests only (the
    person-payee renewal was also run against a real server). Camera photos
    work as a fallback meanwhile.
  - **NIN and bank details in Recents:** while the renewal form is open,
    Android's recent-apps preview can show what was typed, as the browser does
    on the website. Blocking the preview needs an extra Android module.
  - **Small stage 4 tidy-ups:** the app keeps its permission to read a picked
    file after sign-out (it can't read anything else); a camera photo that
    uploaded before another file failed stays in the app's cache until the
    driver leaves Profile; a picked file or a notification retry that finishes
    just as the driver leaves or signs out isn't fenced off.
- [ ] **Stage 4: four small differences from the website.** Accept them, or
  ask for the website's behaviour (each is a small change):
  - a complaint that fails to send keeps the typed text (the website clears
    it);
  - a network failure shows "Something went wrong. Please try again." (the
    website shows the browser's raw error);
  - a notification that fails to mark as read is retried at once (the website
    waits about a second);
  - the Profile heading stays on screen when the phone is offline.
- [ ] **Stage 5 phone check:** apply as a new driver in the app, paste the
  emailed link to continue, finish the details and car steps, then paste the
  account set-up link, set a password and sign in. Email links open the app
  directly only after the permanent key (above); until then "Paste the link
  from your email" is the way in.
- [ ] **Stage 5 follow-ups.** These don't block; decide whether any is worth
  doing later.
  - **Application link kept in memory:** after a details or car send, the app
    keeps the application link in memory until the driver leaves Apply, as the
    website does. Nothing is saved on the phone, and the server refuses an old
    link.
  - **Photo kept after another file fails:** a photo that already uploaded
    stays in the app's cache until the driver leaves the form, as in stage 4.
  - **Sign-up limits:** an applicant using both the app and the website gets
    each path's own limit for their address; the per-email limit still covers
    both.
  - **Account set-up done screen:** the website keeps the greyed-out password
    fields above the success message; the app shows only the message.
  - **Small hardening:** a file picked just as the driver leaves, a restart
    before sign-in, and a second email link opened while set-up is open.

## Staff departments (REQ-346)

- [ ] **Round 1 follow-ups.** These don't block; decide whether any is worth
  doing, most naturally in round 2 or 3.
  - **Old notices after leaving staff:** a former staff member whose login is
    changed to driver or advertiser can still see old staff notices written
    before departments existed (those carry no department).
  - **Two Compliance reviewers at once:** the check that lets Compliance see a
    bank number for a person approval reads the waiting submission without a
    lock, so two reviewers acting at the same instant are not guarded against
    each other.
  - **Notice sent as a department empties:** if the last member of a
    department leaves just after a notice is sent to it, nobody sees that
    notice. The record itself still appears in its list and on the Overview.
- [ ] **Round 2 questions and follow-ups.** All are live already; none
  holds up round 3, and each is a short job to change or add.
  - **Tell a driver when a car's approval expires on a job?** The existing
    notice could be reused. Recommended yes; not built until you say so.
  - **What a finally rejected applicant is told** is a client question
    (REQ-352). Until it is answered, nothing is sent.
  - **Car approval end date:** it now comes from the earliest document expiry
    date the reviewer records (amends your 2 Sep decision, D31; an approval
    already could not outlast a document's expiry). Say so if Compliance
    should keep choosing a separate end date on the screen.
  - **Find cars on demo data:** every seeded car already has a job, so Find
    cars lists candidates only for newly approved drivers or after an offer
    is withdrawn. Say so if the demo data should carry a few free cars.
  - **Staff adding a driver:** it now starts a normal application and sends
    the driver a link; there is no temporary password (D182, replacing D62).
    Say so if you want the old way back.
  - **Withdrawing an offer** asks staff for a reason. Say so if a fixed
    reason is enough.
- [ ] **Round 3 questions.** Each has a short code, so an answer can be as
  short as "A1 yes". The build follows the recommendation until you answer.
  - **Answered 3 Dec 2026 ("your recommendations were fine"); recorded in
    D183.**
    - **A1.** The invoice is issued automatically when the advertiser accepts
      the quotation. Finance's "To issue" list and Issue button remain only
      for a campaign whose invoice could not be issued at that moment.
    - **A2.** One Finance person pays drivers in one step; no second approver.
    - **A3.** No typed reason on Pay.
    - **A4.** A failed payment can be retried to the same bank account, once
      per failure.
  - **Small either way: changing later is a short job.**
    - **B1. Refunds due** on cancelled campaigns count as Finance's waiting
      work (a Refunds list and a count). Built.
    - **B2. Tonight's automatic pay** shows in "To pay" only under the "All"
      filter, labelled "Automatic". Built.
    - **B3. Cancellation requests:** Operations decides, either cancelling
      the campaign or choosing "Keep running", which sends the advertiser
      "Your campaign is still running. Reply here if you still want to cancel
      it." Customer Service can reply but not close the request. Built; say
      so if the wording should change.
  - **C1 to C3 answered 4 Dec 2026 (REQ-353, D184).** Overpayments stay
    refused, with no credit: Finance returns the extra from the bank. The
    bank's reason for a failed payment is stored and shown. Payments still
    sending are checked every hour.
- [x] **One bank transfer per driver, or one per pay entry? (REQ-361.)**
  Answered 24 Dec 2026: one transfer per driver a week.
- [ ] **Retry failed driver payments automatically? (REQ-364, 7 Dec
  2026.)** Today pay the bank returned goes back to To pay and a person pays it
  again (D231). A
  transfer the provider refuses is itself never sent again, one whose outcome
  is unknown is checked under its original reference, and any pay still
  eligible can be sent as a new payment. The
  bank's reason is kept only as the provider's own words, so Cardvert cannot
  yet tell a passing fault from a wrong account number. Proposal: first sort
  real failure reasons into a reviewed list ("try again", "fix the account",
  "unknown"), then allow one automatic retry, only for "try again" and only to
  the same checked account. Recommended: not yet. Nothing is built until you
  say.
- [ ] **Choose which stage 5 recommendations to build (REQ-362, 7 Dec
  2026).** Sent to you on 7 Dec. Nothing is built until you say.
  - **Finance Dashboard:** replace the two mixed lists (Money out, Money in)
    with one table of waiting work by kind: count, oldest, link. Keep the four
    figures. Small. Yours: hide kinds at zero, or show them greyed.
  - **Overview, "Money coming up":** refunds to make and driver pay waiting for
    a person. Small to medium.
  - **Campaign Money tab:** a one-line money summary at the top, finished
    sections folded, and the driver pay table on running campaigns too. Small
    to medium.
  - **Not recommended:** charts on staff home pages, a full Finance or Inbox
    redesign, a separate invoice page, a manual campaign pause (unless the
    client names a real case).
  - **Decided 8 Dec 2026:** the staff password action is built as REQ-365
    (Set temporary password); trip flags on ended campaigns stay decidable
    (REQ-366); closing drivers' jobs when a campaign ends needs nothing more.
  - **Decided 9 Dec 2026:** the Inbox and the Cars "Approval ends in 14 days"
    choice are built as REQ-368 (staff lists as plain tables). The Finance
    Dashboard was built on 11 Dec 2026 (REQ-371); the Campaign Money tab
    change is not built (the owner found the mock busy the same day);
    "Money coming up" is still yours to choose.
  - **Decided 10 Dec 2026:** screens must read plainly to a first-time reader
    (REQ-369): one set of Inbox words, Cars as cars only, new Jobs and Tracking
    pages, one word per idea across the platform. The three moves left open
    then (Map and Areas as one tab, Help on the driver app tab bar,
    "Recalculate a trip" on the driver's Trips tab) were built on 11 Dec 2026
    (REQ-372).
  - **Left from REQ-365:** an Invited staff login still has no action (new
    staff are never Invited; it can only come from older data or the API).
- [ ] **REQ-355 seen but not changed (5 Dec 2026).** Each needs a data or
  rule decision, not a screen fix.
  - **A car shown Active with no approval date** (GWA-592-TV in the demo
    data).
  - **Same campaign twice on the Operations Dashboard's To do** when it has both a change
    request and a cancellation request; the row says "Cancellation asked"
    while the filter says "Cancellation requests".
  - **No action on some rows:** applied drivers, quotations, refunds,
    suspended and invited staff can only be opened, not acted on from the
    list.
  - **Wording left alone because the meaning was not certain:** "Jobs to
    start", "Production", "Moved from automatic", "New bank account",
    "Paused by budget", "Funding to approve", "Recalculate a trip".
  - **One dialog test is unsteady in CI** (`action-dialog-fields.test.tsx`,
    Escape while saving); it failed once and passed on the next run.

- [ ] **REQ-359 gaps found and left (7 Dec 2026).** None blocks; decide
  whether any is worth doing.
  - **Cars on jobs reads 0 on paused and approved campaigns.** Jobs are never
    closed when a campaign pauses or ends, so "cars on jobs" now counts only
    jobs on a running campaign: the Paused and Approved tabs and a paused
    campaign's record show 0, while the record's Cars tab (Current) still
    lists the cars.
  - **The Overview's driver stages open Drivers under Operations,** although
    Compliance now has Drivers in its menu too.
  - **Funding to approve:** a row with no waiting date shows a blank Waiting.
  - **A Back link can reopen a closed invoice pop-up.** Open an invoice from
    the list, close its pop-up, open another record from that page and press
    its Back link: the Money tab returns with the pop-up open again. Browser
    Back does not do this.
  - **"Start this's job?"** is the confirmation's title for a job with no
    driver name, which real data should never have.
  - **The naira notice on Invoices shows only from the figure's link.**
    Choosing Status: Owing by hand shows every currency with no notice and no
    Currency filter. All invoices are in naira today, so the totals agree.
  - **The on-hold note is worded two ways:** "₦X on hold" on the Overview,
    "₦X of it on hold." on the Finance Dashboard.

- [ ] **REQ-358 gaps found and left (7 Dec 2026).** None blocks; decide
  whether any is worth doing.
  - **Restore car can still show** when the car's details changed since its
    approval: the page can't see that, so the button shows and the server
    refuses it.
  - **A driver with no application can be given an Active car with no
    approval** through Add car.
  - **The pay correction form's campaign list says "Finished"** where the
    Campaigns list and the record say "Ended".
  - **Ended jobs show a dash in the Ended date column** on a driver's Jobs
    tab.

- [ ] **REQ-354 follow-ups (4 Dec 2026).** None blocks; decide whether any
  is worth doing.
  - **No hand-over of a complaint** to Finance or Compliance inside the
    system; only cancellation requests move between departments.
  - **Lost invite email:** staff cannot send an invite again until the first
    one lapses (7 days).
  - **Two buttons called "Close"** on pop-ups that already had one; a
    screen-reader user hears the name twice.
  - **Change password pop-up** can be closed while the change is still
    saving, which hides the result (it was like this before).
  - **Android driver app** pop-ups have no corner X; adding one needs an app
    release.
  - **Invite email** states no deadline; the page staff see does.
- [ ] **REQ-353 follow-ups (4 Dec 2026).** None blocks; decide whether any
  is worth doing.
  - **The bank's reason is unproven.** Paystack's documents give the field
    but no example of a failed payment with it filled in. The first real
    failed payment will show whether a reason arrives.
  - **Bank outage:** a payment whose result is unknown (timeout, bank error)
    is still retried every five minutes until the bank answers.
  - **Hourly check** handles 100 payments a run, oldest first.
  - **Preview:** the automatic run pays the demo drivers' fake bank accounts
    every week, so each week Finance sees a new "Couldn't be sent" row there.
- [ ] **Round 3 follow-ups.** These don't block; decide whether any is worth
  doing.
  - **Part-paid cancellations are now refunded.** A campaign
    cancelled before it was paid in full used to record "no refund due" and
    leave the advertiser's money with nothing to clear it. It is now a refund
    due for everything paid (D183). Say so if the client wants otherwise.
  - **Refunding a payment shared by two campaigns:** recording a refund
    takes the whole payment off every campaign it paid for, so Record refund
    leaves such a payment out and says so. Refunding one campaign's share
    alone needs its own job. Rare: it takes one transfer applied to two
    campaigns and one of them cancelled with a refund due.
  - **Finance Dashboard and Overview speed:** on the preview each opens in
    about 2 to 5 seconds (measured 3 Dec), because every open invoice is
    looked up one at a time. Fixing it means reworking money code; worth
    doing once real volumes are known.
  - **Preview demo data:** the preview was not reseeded, so it has no
    refund due and no open cancellation request to try, and 55 old seeded
    payments show under Problems as "Still sending". Say so if you want the
    preview reseeded (it replaces what testers have entered there).
  - **Demo logins on the preview (set 3 Dec):** Hauwa Sani is Finance and
    Chiamaka Obi is Customer Service; Olumide Fashola is Compliance and
    Ibrahim Danjuma is Operations (round 2). The rest are Super Admin.
  - **Sending a real payment** from the new Pay button was proven by
    automated tests only; no payment provider could be switched on for the
    local walk-through. The real-transfer proof stays with "Live Paystack
    keys" below.
  - **Overview kinds:** payments "Still sending" after an hour show in
    Finance's Problems tab but have no line on the Overview or in any count.
  - **Correcting a payment the provider has no record of** can cancel a
    payment that was attempted; rare, and Finance sees it under Problems.
  - **Advertiser and driver forms** still show raw validation wording in a
    few places; that is a separate job from the staff portal.

## Domain (REQ-033, REQ-043)

- [x] Done 30 Nov 2026: terraxmedia.com serves the Hetzner preview. Both
  requests were closed on 7 Dec 2026 (REQ-360).

## Before go-live (paid services and live money)

- [ ] **Live Paystack keys** and the real-transfer proof (W2-01C). Also on
  Paystack:
  - turn on 2FA and change the password;
  - turn transfer OTP off (Cardvert has no OTP step);
  - set the support/dispute email (suggested terraxmediacompany@gmail.com);
  - decide who tops up the transfer balance, and how often;
  - invite the developer.
- [ ] **Email.** Unblock Zoho (parked 21 Nov), publish DMARC, add Postmark's
  DKIM and Return-Path, or pick one provider. The Gmail access setup was paused
  on 25 Nov.
- [ ] **Feedback button retention.** How long `/feedback` notes and
  screenshots are kept, before any production use (D172/D173).

## Decisions and approvals waiting

- [ ] **Send the client the Firefly message** (23 Dec 2026). The wording is in
  [the points file](../issues/planning/client-firefly-answers-2026-12-23.md), under "Message for the client". It asks for the
  weekly driver amount, the price list and the GetSeen link, and for his
  answers on trackers, viewer data and refunds (REQ-415 to REQ-421).
- [ ] **REQ-337 / REQ-339 (PR #50).** Browser check on Hetzner first, or merge
  now.
- [ ] **REQ-341 copy fixes (PR #51).** Approve the payment-mismatch wording
  ("Transfer recorded but not applied: the amount doesn't match the expected
  amount."), and the 24 copy questions still open.
- [ ] **REQ-342 design skill.** Approve PRODUCT.md, then commit and merge.
  This work is on the laptop.
- [ ] **REQ-323.** Triage of the 28 archived to-dos, and the five decisions:
  REP-007 report retention, DB-006, REL-002 secrets, REL-008 backups.
- [ ] **Records branch for REQ-327 / REQ-328** (Moniepoint; the company credit half was replaced by D239).
  This work is on the laptop; OK to commit and merge.
- [ ] **Delete the old Firefly Claude doc yourself.** The client has now answered
  the comparison (D224).
- [ ] **MapTiler account.** No longer used after REQ-344; close it if you like.

## Fixes to come back to (REQ-433)

Found on 28 Dec 2026 while checking the client document against the app. The
owner wants them written down and looked at later. None is approved yet.

- [ ] **Trips shown to advertisers.** Trips are accepted by default, so show
  only how many were flagged for a problem beside the trips made (owner,
  28 Dec 2026). The card shows "Trips checked" and "Trips passed" today
  (REQ-414, D227). The client document already describes the new version.
- [ ] **One flagged trip blanks the card.** While one trip of the last seven
  days waits for review, the advertiser sees dashes for every figure.
- [ ] **A driver leaving early.** Staff get no notice when a driver stops a job
  before its end, so a guaranteed campaign can lose a car unseen.
- [ ] **The 72 hours can run out too soon.** They start when the driver accepts,
  even if the advertiser has not paid or the car still carries another advert.
  Start them once the campaign is ready for fitting (REQ-413, D233).
- [ ] **A missed fitting deadline.** Cardvert only marks the job late. Giving it
  to another driver is the suggestion; the client document asks the client.
- [ ] **Guaranteed days.** A day counts if the car drove anywhere. Count it only
  when the car drove inside the campaign area (REQ-412, D238).
- [ ] **Bank account check.** Drop the test transfer and its reference; staff
  only compare the account name.
- [ ] **Fitting a changed design.** There is no deadline or reminder for a driver
  who never gets the new design fitted (REQ-411).
- [ ] **Removing old adverts.** Nothing in Cardvert covers taking one off, or who
  arranges and pays for it. Ask the client.

## End-to-end test findings (REQ-347)

- [ ] **Choose which to fix (REQ-424).** None blocks a journey. Nothing is
  built until you say. The Firefly changes (D224) rework some of these screens,
  so most fit best there.
  - **Recommended first:** when Compliance reviews a held trip, the map shows
    only the first 500 recorded points and marks the last of them as the end.
    What caused the hold can be missing.
  - **Wrong information:** an enquiry's contact name and phone are lost when it
    is added as a company, so the invoice says "Not yet recorded". Staff can't
    see a trip under way: Tracking lists only trips that stopped reporting.
  - **Missing notices and reasons:** the driver is not told when new photos are
    needed. Operations sees no reason when Find cars or Start production is
    missing. A refused payment of two trips names no driver. The notice for a
    refused hand-made payment calls it automatic.
  - **Confusing wording:** "Pay invoice" on a campaign opens a page where it
    can't be paid online. The advertiser's page does not say that an early
    start was agreed, or what a past change was. The
    driver's trip page does not explain miles outside the area.
  - **Small:** the payments search is ignored unless a tab is chosen.
- [ ] **Two older faults of the REQ-402 kind.** The check that decides whether a
  trip needs its repeated-route test again can be satisfied by another trip
  (`app/services/trip_processing.py`), and a company's login state can read
  another company's invite (`app/services/work_sources.py`). Both are small.
- [ ] **The bank account on invoices.** The preview prints 0000000000. Give the
  real account before a client pays by transfer.
- [ ] **A bank account Paystack will pay in test mode,** so that Paid and the
  automatic daily payment can be tested.

## Account housekeeping

- [ ] **Change the Hetzner password** (it was shared in chat).
- [ ] **Paystack (test mode):** point the webhook and callback URLs at
  terraxmedia.com the next time you log in to Paystack.

## Done

- 27 Nov 2026: MapTiler Flex plan no longer needed; the map goes back to free OpenFreeMap (REQ-344).
- 2 Dec 2026: OpenFreeMap map live on terraxmedia.com (REQ-344).
- 2 Dec 2026: permanent signing key decided: Expo holds it in the client's account (REQ-348, D179).
- 2 Dec 2026: PM test link for the real app: https://github.com/oluwasolaonigbinde/mobility/releases/tag/driver-app-pm-test-1 (REQ-348).
- 9 Dec 2026: sign-in fixed in both test apps; new Android link: https://github.com/oluwasolaonigbinde/mobility/releases/tag/driver-app-pm-test-2 (REQ-367).
- 2 Dec 2026: self-hosted Nigeria map live on terraxmedia.com (REQ-349, D180).
- 2 Dec 2026: Contabo preview retired; terraxmedia.com is the only preview (REQ-351).
- 2 Dec 2026: iPhone testers can try the app in Expo Go; instructions: https://github.com/oluwasolaonigbinde/mobility/releases/tag/driver-app-iphone-preview-1 (REQ-350).
