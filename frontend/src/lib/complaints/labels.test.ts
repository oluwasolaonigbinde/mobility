import { describe, expect, it } from "vitest";
import {
  CATEGORY_LABELS,
  COMPLAINANT_STATUS,
  PARTY_CATEGORIES,
  staffConversationStatus,
  STAFF_TOPIC,
} from "./labels";

describe("complaint labels", () => {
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
    expect(staffConversationStatus({ status: "resolved", with_operations: true })).toEqual({
      word: "Closed",
      label: "Closed",
    });
    expect(staffConversationStatus({ status: "open", with_operations: true })).toEqual({
      word: "Waiting",
      label: "Waiting on Operations",
    });
    expect(staffConversationStatus({ status: "answered" })).toEqual({
      word: "Waiting",
      label: "Waiting on the customer",
    });
    expect(staffConversationStatus({ status: "open" })).toEqual({ word: "Open", label: "Open" });
  });
});

describe("the sender's own words", () => {
  it("says a finished conversation is resolved, without the colour of something to do", () => {
    expect(COMPLAINANT_STATUS.resolved).toEqual({ label: "Resolved", tone: "default" });
    expect(COMPLAINANT_STATUS.open.label).toBe("With Customer Service");
  });
});
