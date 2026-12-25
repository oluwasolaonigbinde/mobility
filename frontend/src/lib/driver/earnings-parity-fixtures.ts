/**
 * AC-money (REQ-343 stage 3, contract §11 item 13): one set of API answers and the
 * exact text both apps must show for them. The website's Vitest test
 * (`app/driver/(portal)/earnings/earnings-parity.test.tsx`) and the driver app's Jest test
 * (`driver-app/__tests__/earnings-parity.test.tsx`) render these same answers and
 * assert these same strings, so the two cannot drift. The expected strings are
 * written out literally, never computed from the formatters under test.
 *
 * Covers: unavailable, pending, held, cleared, released, paid, reversed and voided,
 * negative amounts, Lagos dates across midnight, server totals with a paginated
 * ledger, and dispute submit, lost reply, reload and reply.
 */
import type { components } from "@/lib/api/schema";

type S = components["schemas"];

export const PARITY_TRIP_ID = "00000000-0000-4000-8000-0000000000a1";
const OTHER_TRIP_ID = "00000000-0000-4000-8000-0000000000a2";
const HOLD_OPEN = "00000000-0000-4000-8000-0000000000b1";
const HOLD_REPLIED = "00000000-0000-4000-8000-0000000000b2";
const HOLD_CLEARED = "00000000-0000-4000-8000-0000000000b3";
const HOLD_WAITING = "00000000-0000-4000-8000-0000000000b4";

const ledgerBase = {
  campaign_id: "00000000-0000-4000-8000-0000000000c1",
  created_at: "2026-10-09T23:30:00Z",
  currency: "NGN",
  driver_profile_id: "00000000-0000-4000-8000-0000000000d1",
  paying_tonight: false,
  payment_on_hold: false,
  payout_calculation_id: null,
  trip_session_id: PARITY_TRIP_ID,
  vehicle_id: null,
};

// --- Earnings page (`GET /driver/earnings/days`) ----------------------------------

export const PARITY_EARNINGS_DAYS: S["DriverEarningsDaysRead"] = {
  totals: [
    { currency: "NGN", today: "0.00", this_week: "2500.00", total: "12500.00", on_hold: "2500.00" },
  ],
  days: [
    {
      // A deduction on a day with no pay of its own: a negative day.
      day: "2026-10-14",
      amount: "-100.00",
      cash_paid: "0.00",
      to_deduct: "100.00",
      currency: "NGN",
      status: "being_checked",
      paid_at: null,
      trip_ids: [],
    },
    {
      // Cash already went out; part of it is still to be deducted.
      day: "2026-10-13",
      amount: "300.00",
      cash_paid: "400.00",
      to_deduct: "100.00",
      currency: "NGN",
      status: "payment_pending",
      paid_at: null,
      trip_ids: [],
    },
    {
      day: "2026-10-12",
      amount: "1200.50",
      currency: "NGN",
      status: "paying_tonight",
      paid_at: null,
      trip_ids: [],
    },
    {
      day: "2026-10-11",
      amount: "750.00",
      currency: "NGN",
      status: "being_checked",
      paid_at: null,
      trip_ids: [],
    },
    {
      day: "2026-10-10",
      amount: "2500.00",
      currency: "NGN",
      status: "on_hold",
      paid_at: null,
      trip_ids: [],
    },
    {
      // Paid just after midnight in Lagos (23:30 UTC on the 9th).
      day: "2026-10-09",
      amount: "10000.00",
      currency: "NGN",
      status: "paid",
      paid_at: "2026-10-09T23:30:00Z",
      trip_ids: [PARITY_TRIP_ID, OTHER_TRIP_ID],
    },
  ],
  area_days: [
    { day: "2026-10-13", seconds: 45_000, trip_ids: [] },
    { day: "2026-10-11", seconds: 59, trip_ids: [] },
    { day: "2026-10-09", seconds: 9_000, trip_ids: [PARITY_TRIP_ID, OTHER_TRIP_ID] },
    // Driven after the week's 40 hours: no pay entry, so no row in `days`.
    { day: "2026-10-08", seconds: 3_600, trip_ids: [] },
  ],
  week_area_seconds: 45_000,
  full_week_seconds: 144_000,
};

/** In page order. "Help" follows only the held day. */
export const PARITY_EARNINGS_TEXT = [
  "Earnings",
  "12 h 30 min of 40 hours this week",
  "Time in the campaign area, from trips already checked.",
  "This week",
  "₦2,500.00",
  "Total",
  "₦12,500.00",
  "On hold",
  "₦2,500.00",
  "14 Oct 2026",
  "-₦100.00",
  "₦100.00 to be deducted",
  "13 Oct 2026",
  "₦400.00",
  "12 h 30 min",
  "Payment pending · ₦100.00 to be deducted",
  "12 Oct 2026",
  "₦1,200.50",
  "Paying tonight",
  "11 Oct 2026",
  "₦750.00",
  "59 sec",
  "Being checked",
  "10 Oct 2026",
  "₦2,500.00",
  "On hold – contact support",
  "Help",
  "9 Oct 2026",
  "₦10,000.00",
  "2 h 30 min",
  "Paid 10 Oct",
  "Trips",
  "8 Oct 2026",
  "₦0.00",
  "1 h",
  "No extra pay after 40 hours",
];

/** The paid day's trips, once its "Trips" list is opened. */
export const PARITY_EARNINGS_TRIPS = [
  { label: "Trip 1", tripId: PARITY_TRIP_ID },
  { label: "Trip 2", tripId: OTHER_TRIP_ID },
];

export const PARITY_EARNINGS_EMPTY_TEXT = ["Earnings", "No earnings yet."];
export const PARITY_EARNINGS_UNAVAILABLE_TEXT = [
  "Earnings",
  "Can't load this right now",
  "Earnings unavailable",
  "Your complete daily history could not be verified.",
  "Reconnect and try again →",
];

// --- Trip earnings page -------------------------------------------------------

export const PARITY_BREAKDOWN = {
  trip_session_id: PARITY_TRIP_ID,
  formula_version: "payout_v5",
  amount: "9700.00",
  cash_paid: "10000.00",
  to_deduct: "208.92",
  currency: "NGN",
  eligible_seconds: 2700,
  superseded_by_recompute: true,
  excluded_seconds_by_reason: {
    stationary: 420,
    gps_gap: 95,
    // Both are shown as one line.
    out_of_area: 60,
    outside_main_area: 1800,
    unknown_reason: 30,
  },
  days: [
    { lagos_day: "2026-10-09", seconds: 9_000, distance_m: 48280, amount: "9000.00" },
    { lagos_day: "2026-10-10", seconds: 3_600, distance_m: 8047, amount: "700.00" },
  ],
  entries: [
    {
      ...ledgerBase,
      id: "00000000-0000-4000-8000-0000000000e1",
      entry_type: "trip_payout",
      status: "paid",
      amount: "10000.00",
      description: "Trip payout",
      occurred_at: "2026-10-09T23:30:00Z",
      work_days: [{ day: "2026-10-09", amount: "10000.00" }],
    },
    {
      // No work day: dated by when it happened, 23:30 UTC = the next day in Lagos.
      ...ledgerBase,
      id: "00000000-0000-4000-8000-0000000000e2",
      entry_type: "trip_payout",
      status: "pending",
      amount: "500.00",
      description: "Trip payout",
      occurred_at: "2026-10-10T23:30:00Z",
    },
    {
      ...ledgerBase,
      id: "00000000-0000-4000-8000-0000000000e3",
      entry_type: "trip_payout",
      status: "available",
      amount: "200.00",
      description: "Trip payout",
      occurred_at: "2026-10-11T08:00:00Z",
    },
    {
      // A deduction is dated by its work day, not by when it was booked.
      ...ledgerBase,
      id: "00000000-0000-4000-8000-0000000000e4",
      entry_type: "reversal",
      status: "available",
      amount: "208.92",
      description: "Manual negative adjustment",
      occurred_at: "2026-10-27T09:00:00Z",
      work_days: [{ day: "2026-10-12", amount: "208.92" }],
    },
    {
      ...ledgerBase,
      id: "00000000-0000-4000-8000-0000000000e5",
      entry_type: "reversal",
      status: "voided",
      amount: "40.00",
      description: "Withdrawn correction",
      occurred_at: "2026-10-13T08:00:00Z",
    },
    {
      ...ledgerBase,
      id: "00000000-0000-4000-8000-0000000000e6",
      entry_type: "adjustment",
      status: "reversed",
      amount: "-50.00",
      description: "Day true-up reversal",
      occurred_at: "2026-10-14T08:00:00Z",
    },
  ],
} satisfies S["DriverTripEarningsBreakdown"];

const holdBase = {
  trip_session_id: PARITY_TRIP_ID,
  detected_at: "2026-10-09T22:00:00Z",
  reviewed_at: null,
};

const notice = (id: string, type_key: S["NotificationType"], created_at: string) => ({
  id,
  type_key,
  created_at,
  template_version: "v1",
  trip_session_id: PARITY_TRIP_ID,
  outcome: "raw_internal_outcome",
});

// Private fields the API never sends are added to prove the pages could not show them.
export const PARITY_HOLDS = {
  items: [
    {
      ...holdBase,
      id: HOLD_OPEN,
      public_status: "under_review",
      reason: {
        code: "route_pattern_review",
        title: "Route pattern needs review",
        body: "We are checking an unusual route pattern before releasing these earnings.",
        version: "v1",
      },
      notices: [
        // 23:15 UTC on the 9th is the 10th in Lagos.
        notice("00000000-0000-4000-8000-0000000000f1", "fraud_hold_raised", "2026-10-09T23:15:00Z"),
        notice("00000000-0000-4000-8000-0000000000f2", "payout_released", "2026-10-11T10:00:00Z"),
        notice(
          "00000000-0000-4000-8000-0000000000f3",
          "complaint_received",
          "2026-10-11T11:00:00Z",
        ),
      ],
      dispute: null,
      evidence: "secret_route_hash",
    },
    {
      ...holdBase,
      id: HOLD_REPLIED,
      public_status: "issue_confirmed",
      reason: {
        code: "speed_review",
        title: "Speed needs review",
        body: "Part of this trip moved faster than a car can.",
        version: "v1",
      },
      notices: [
        notice(
          "00000000-0000-4000-8000-0000000000f4",
          "fraud_dispute_replied",
          "2026-10-12T09:00:00Z",
        ),
      ],
      dispute: {
        id: "00000000-0000-4000-8000-0000000000d2",
        message: "I was on the expressway.",
        status: "replied",
        submitted_at: "2026-10-11T09:30:00Z",
        reply: "We checked the route and the hold stays.",
        replied_at: "2026-10-12T09:00:00Z",
      },
      internal_note: "do_not_expose",
    },
    {
      ...holdBase,
      id: HOLD_CLEARED,
      public_status: "review_cleared",
      reason: {
        code: "gap_review",
        title: "Location gap checked",
        body: "We checked a gap in this trip's location.",
        version: "v1",
      },
      notices: [],
      dispute: null,
    },
    {
      ...holdBase,
      id: HOLD_WAITING,
      public_status: "assessment_pending",
      reason: {
        code: "duplicate_review",
        title: "Possible duplicate trip",
        body: "We are checking whether this trip overlaps another.",
        version: "v1",
      },
      dispute: {
        id: "00000000-0000-4000-8000-0000000000d3",
        message: "This was one trip only.",
        status: "open",
        submitted_at: "2026-10-12T10:00:00Z",
        reply: null,
        replied_at: null,
      },
      matched_trip_id: "private_matched_trip",
    },
  ],
} as S["DriverFraudHoldList"];

/** In page order. */
export const PARITY_TRIP_TEXT = [
  "← Earnings",
  "Trip earnings",
  "This trip earned",
  "₦9,700.00",
  "₦10,000.00 paid · ₦208.92 to be deducted · ₦91.08 already deducted",
  "Updated after a Terrax Media review — the entries below show every change.",
  // Open hold: dispute form.
  "Trip check",
  "Route pattern needs review",
  "On hold – under review",
  "We are checking an unusual route pattern before releasing these earnings.",
  "Updates",
  "This trip was put on hold for a check.",
  "10 Oct 2026",
  "Pay for this trip is ready.",
  "11 Oct 2026",
  "A Cardvert account update was recorded.",
  "11 Oct 2026",
  "What should staff review?",
  "You can submit one dispute for this trip. Staff will reply here.",
  "Submit dispute",
  // Replied dispute.
  "Trip check",
  "Speed needs review",
  "Problem found",
  "Part of this trip moved faster than a car can.",
  "Updates",
  "Terrax Media replied to you.",
  "12 Oct 2026",
  "What you told Terrax Media",
  "Replied",
  "I was on the expressway.",
  "Terrax Media replied",
  "We checked the route and the hold stays.",
  // Cleared.
  "Trip check",
  "Location gap checked",
  "Cleared",
  "We checked a gap in this trip's location.",
  "This review is closed and no dispute is needed.",
  // Waiting for a reply.
  "Trip check",
  "Possible duplicate trip",
  "On hold – being checked",
  "We are checking whether this trip overlaps another.",
  "What you told Terrax Media",
  "Waiting for a reply",
  "This was one trip only.",
  // Time.
  "Time counted",
  "9 Oct 2026",
  "2 h 30 min in the campaign area · 30.0 miles",
  "₦9,000.00",
  "10 Oct 2026",
  "1 h in the campaign area · 5.0 miles",
  "₦700.00",
  "Only the first 40 hours in a week, Monday to Sunday, are paid.",
  "Time that didn't count",
  "Stops longer than 5 minutes",
  "7 min",
  "Phone lost its location",
  "1 min",
  "Outside campaign area",
  "31 min",
  "Other",
  "30 sec",
  // Ledger.
  "Pay for this trip",
  "Trip pay",
  "9 Oct 2026",
  "₦10,000.00",
  "Paid",
  "Trip pay",
  "11 Oct 2026",
  "₦500.00",
  "Being checked",
  "Trip pay",
  "11 Oct 2026",
  "₦200.00",
  "Ready",
  "Deduction",
  "12 Oct 2026",
  "−₦208.92",
  "Deduction",
  "Deduction",
  "13 Oct 2026",
  "−₦40.00",
  "Cancelled",
  "Pay correction",
  "14 Oct 2026",
  "-₦50.00",
  "Deduction",
];

/** Never shown: ledger descriptions, internal codes and private hold fields. */
export const PARITY_TRIP_ABSENT = [
  "payout_v5",
  "outside_main_area",
  "stationary",
  "unknown_reason",
  "Trip payout",
  "Manual negative adjustment",
  "Withdrawn correction",
  "Day true-up reversal",
  "route_pattern_review",
  "secret_route_hash",
  "do_not_expose",
  "private_matched_trip",
  "raw_internal_outcome",
  "Parked too long",
];

export const PARITY_TRIP_BREAKDOWN_UNAVAILABLE_TEXT = [
  "← Earnings",
  "Trip earnings",
  "Can't load this right now",
  "Trip earnings are unavailable",
  "We couldn't load this trip's pay. Try again shortly.",
  "Reconnect and try again →",
];
/** The breakdown loaded but its holds did not: no pay figure is shown. */
export const PARITY_TRIP_HOLDS_UNAVAILABLE_TEXT = [
  "← Earnings",
  "Trip earnings",
  "Can't load this right now",
  "Trip check status is unavailable",
  "We couldn't load this trip's pay. Try again shortly.",
  "Reconnect and try again →",
];
export const PARITY_TRIP_HOLDS_UNAVAILABLE_ABSENT = ["₦9,700.00", "Submit dispute"];

// --- Dispute: submit, lost reply, reload, reply ----------------------------------

export const PARITY_DISPUTE_HOLD_ID = HOLD_OPEN;
export const PARITY_DISPUTE_MESSAGE = "  My signal dropped near the bridge.  ";
/** What the API is sent: the message trimmed. */
export const PARITY_DISPUTE_SENT = { message: "My signal dropped near the bridge." };

const openHold = PARITY_HOLDS.items[0]!;
const disputeHold = (dispute: S["DriverFraudDisputeRead"]) => ({
  items: [{ ...openHold, notices: [], dispute }],
});

export const PARITY_DISPUTE = {
  /** Before: one open hold, so the form shows. */
  before: { items: [{ ...openHold, notices: [] }] } satisfies S["DriverFraudHoldList"],
  /** The submit's reply was lost, but the dispute was saved: a reload shows it. */
  afterLostReply: disputeHold({
    id: "00000000-0000-4000-8000-0000000000d4",
    message: "My signal dropped near the bridge.",
    status: "open",
    submitted_at: "2026-10-12T11:00:00Z",
    reply: null,
    replied_at: null,
  }) satisfies S["DriverFraudHoldList"],
  /** Later, staff replied. */
  afterReply: disputeHold({
    id: "00000000-0000-4000-8000-0000000000d4",
    message: "My signal dropped near the bridge.",
    status: "replied",
    submitted_at: "2026-10-12T11:00:00Z",
    reply: "Thanks, we found the signal gap and released your pay.",
    replied_at: "2026-10-13T09:00:00Z",
  }) satisfies S["DriverFraudHoldList"],
};

export const PARITY_DISPUTE_TEXT = {
  blank: "Tell us what you would like reviewed",
  lostReply: "Could not reach the server.",
  conflict: "A dispute already exists for this trip. Refresh to see it.",
  signedOut: "You've been signed out. Sign in again.",
  /** Any other API error: approved copy, never the backend's text. */
  other: "That didn't work. Please try again.",
  /** The form shows the action's answer after a tick. */
  submitted: "✓ Your dispute was submitted for staff review.",
  afterLostReply: [
    "Route pattern needs review",
    "On hold – under review",
    "What you told Terrax Media",
    "Waiting for a reply",
    "My signal dropped near the bridge.",
  ],
  afterReply: [
    "Route pattern needs review",
    "On hold – under review",
    "What you told Terrax Media",
    "Replied",
    "My signal dropped near the bridge.",
    "Terrax Media replied",
    "Thanks, we found the signal gap and released your pay.",
  ],
};

// --- Profile history (`earnings/summary`, `earnings/ledger`) ----------------------

export const PARITY_PROFILE = {
  me: { user: { full_name: "Ada Driver", email: "ada@example.com", role: "driver" } },
  profile: {
    full_name: "Ada Driver",
    email: "ada@example.com",
    onboarding_status: "active",
    usual_areas: ["wuse_ii"],
    work_blocks: [],
    painting: { campaigns: 3, needed: 12, painted: 0, due_milestone: null },
  },
  vehicles: {
    items: [
      {
        id: "00000000-0000-4000-8000-0000000000d5",
        plate_number: "ABC-123",
        vehicle_type: "car",
        status: "active",
        work_ready: true,
        work_block: null,
      },
    ],
    total: 23,
    limit: 20,
    offset: 0,
  },
  /** One row per page: the tiles show each list's server total, never a page length. */
  assignments: { items: [], total: 64, limit: 1, offset: 0 },
  ledger: {
    items: [
      {
        ...ledgerBase,
        id: "00000000-0000-4000-8000-0000000000e7",
        entry_type: "trip_payout",
        status: "paid",
        amount: "10000.00",
        description: "Trip payout",
        occurred_at: "2026-10-09T23:30:00Z",
      },
    ],
    total: 205,
    limit: 1,
    offset: 0,
  } satisfies S["EarningsLedgerEntryListResponse"],
  summary: {
    driver_profile_id: "00000000-0000-4000-8000-0000000000d1",
    totals_by_currency: [
      {
        currency: "NGN",
        available_amount: "200.00",
        batch_payable_amount: "0.00",
        cash_paid_amount: "10000.00",
        ledger_entry_count: 205,
        lifetime_earned_amount: "125000.5",
        paid_amount: "124800.50",
        pending_amount: "500.00",
        released_available_amount: "200.00",
        voided_amount: "40.00",
      },
    ],
  } satisfies S["DriverEarningsSummary"],
};

export const PARITY_PROFILE_QUERY = { entry_type: "trip_payout", limit: 1 };

export const PARITY_PROFILE_TEXT = [
  "Your history",
  "Jobs",
  "64",
  "Paid trips",
  "205",
  "Cars",
  "23",
  "Earned in total: ₦125,000.50",
];
/** The paid-trip count (the ledger) did not load: say so, and show a dash. */
export const PARITY_PROFILE_COUNTS_UNAVAILABLE_TEXT = [
  "Profile history unavailable",
  "We couldn't load your job and trip counts.",
  "Your history",
  "Jobs",
  "64",
  "Paid trips",
  "—",
  "Cars",
  "23",
  "Earned in total: ₦125,000.50",
];
