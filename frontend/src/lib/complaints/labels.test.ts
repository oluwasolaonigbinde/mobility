import { describe, expect, it } from "vitest";
import {
  CATEGORY_LABELS,
  PARTY_CATEGORIES,
  staffConversationLabel,
  STAFF_TOPIC,
  formatWat,
  referenceText,
} from "./labels";

describe("complaint labels", () => {
  it("shows times in Nigeria time regardless of the server clock", () => {
    expect(formatWat("2026-09-03T07:15:00Z")).toBe("3 Sep 2026, 08:15 WAT");
    expect(formatWat(null)).toBe("—");
    expect(formatWat("not a date")).toBe("—");
  });

  it("offers each party only its own categories, all labelled", () => {
    expect(PARTY_CATEGORIES.driver).not.toContain("billing_or_invoice");
    expect(PARTY_CATEGORIES.advertiser).not.toContain("pay_or_payout");
    for (const category of [...PARTY_CATEGORIES.driver, ...PARTY_CATEGORIES.advertiser]) {
      expect(CATEGORY_LABELS[category]).toBeTruthy();
    }
  });
});

describe("staff words", () => {
  it("names every topic and state the staff's way", () => {
    for (const category of Object.keys(CATEGORY_LABELS) as (keyof typeof CATEGORY_LABELS)[])
      expect(STAFF_TOPIC[category]).toBeTruthy();
    expect(STAFF_TOPIC.pay_or_payout).toBe("Pay");
    expect(staffConversationLabel({ status: "resolved", with_operations: true })).toBe("Closed");
    expect(staffConversationLabel({ status: "open", with_operations: true })).toBe(
      "Waiting on Operations",
    );
    expect(staffConversationLabel({ status: "answered" })).toBe("Waiting on the customer");
    expect(staffConversationLabel({ status: "open" })).toBe("Open");
  });
});

describe("reference text", () => {
  it("names the record without repeating the kind", () => {
    expect(referenceText("trip", "Trip on 3 Sep 2026")).toBe("Trip on 3 Sep 2026");
    expect(referenceText("campaign", "Launch")).toBe("Campaign: Launch");
    expect(referenceText("payout", "Trip pay ₦10")).toBe("Payout: Trip pay ₦10");
    expect(referenceText("payout", null)).toBe("Payout (details unavailable)");
    expect(referenceText(null, null)).toBe("General help");
  });
});
