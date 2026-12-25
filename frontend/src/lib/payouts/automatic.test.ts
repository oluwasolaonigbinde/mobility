import { describe, expect, it } from "vitest";
import { alertDetail, alertLabel, type AutomaticAlert } from "./automatic";

function alert(kind: string, detail: Record<string, unknown>): AutomaticAlert {
  return {
    id: "a",
    kind: kind as AutomaticAlert["kind"],
    created_at: "2026-09-28T09:00:00Z",
    driver_name: null,
    lagos_week_start: null,
    amount: null,
    currency: null,
    batch_id: null,
    line_id: null,
    trips: [],
    detail,
    resolved_at: null,
    resolved_by_name: null,
    resolution_note: null,
  };
}

describe("automatic payout copy helpers", () => {
  it("names alerts in plain words", () => {
    expect(alertLabel("duplicate_payment")).toBe("A possible duplicate payment");
    expect(alertLabel("new_kind")).toBe("Payment problem to review");
  });

  it("explains each alert's detail without codes", () => {
    const weekly = (detail: Record<string, unknown>) => alertDetail(alert("weekly_limit", detail));
    expect(weekly({ reason: "weekly_amounts_differ", earned: "9000.00", ceiling: null })).toBe(
      "The driver's jobs pay different weekly amounts that week.",
    );
    expect(weekly({ reason: "no_weekly_amount", earned: "9000.00", ceiling: null })).toBe(
      "No weekly amount is recorded for that week.",
    );
    expect(weekly({ reason: "cash_position_unavailable" })).toBe(
      "What the driver was already paid could not be checked.",
    );
    const over = { reason: "over_weekly_limit", ceiling: "8000.00" };
    expect(weekly({ ...over, earned: "9000.00", already_paid_or_sending: "0.00" })).toBe(
      "Earned ₦9,000.00 that week. The weekly amount is ₦8,000.00.",
    );
    // Earned within the week, but paying this would send more than the weekly amount.
    expect(weekly({ ...over, earned: "8000.00", already_paid_or_sending: "5000.00" })).toBe(
      "₦5,000.00 is already paid or being sent for that week. The weekly amount is ₦8,000.00.",
    );
    expect(weekly({})).toBeNull();
    expect(alertDetail(alert("unpriced_trip", { waiting_for: "pay" }))).toBe(
      "Cardvert keeps trying. If this stays, report it to technical support.",
    );
    expect(alertDetail(alert("unpriced_trip", { waiting_for: "release" }))).toBe(
      "The pay is worked out but not released yet. Cardvert keeps trying. If this stays, report it to technical support.",
    );
    // The page header says payouts aren't connected; the row does not repeat it.
    expect(alertDetail(alert("run_failed", { reason: "provider_unavailable" }))).toBeNull();
    expect(alertDetail(alert("run_failed", { reason: "actor_changed" }))).toMatch(
      /payout account settings/,
    );
    expect(alertDetail(alert("failed_payment", {}))).toBeNull();
  });
});

describe("business-health Finance alerts", () => {
  it("shows allowlisted checks and bounded counts without exposing arbitrary detail", () => {
    expect(alertLabel("business_health")).toBe("System check needs attention");
    expect(alertDetail(alert("business_health", { check: "stale_trips", count: 3 }))).toContain(
      "Some trips need checking (3)",
    );
    expect(
      alertDetail(alert("business_health", { check: "stuck_payouts", count: 1000 })),
    ).toContain("1,000+");
    for (const detail of [
      { check: "secret", count: 2 },
      { check: "stale_trips", count: -1 },
      { check: "stale_trips", count: "secret" },
      {},
    ]) {
      expect(alertDetail(alert("business_health", detail))).toBe(
        detail.check === "stale_trips" ? "Review the affected trips." : "Please look into this.",
      );
    }
  });
});

it.each([
  ["email_failures", /email delivery settings/],
  ["gps_rejections", /location updates/],
  ["partition_coverage", /location storage/],
])("gives relevant advice for %s", (check, advice) => {
  const text = alertDetail(alert("business_health", { check, count: 1 }));
  expect(text).toMatch(advice);
  expect(text).not.toMatch(/affected payments/);
});

it("shows the disconnected email state without implying failed delivery", () => {
  expect(alertDetail(alert("business_health", { check: "email_unavailable", count: 1 }))).toBe(
    "Emails aren't connected yet.",
  );
});
