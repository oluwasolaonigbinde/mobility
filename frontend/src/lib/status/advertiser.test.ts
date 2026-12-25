import { expect, it } from "vitest";
import { advertiserReportKind, advertiserStatus } from "./advertiser";

it.each([
  ["pending_admin", "In review"],
  ["pending_funding", "Approved, being finished"],
  ["applied", "Applied"],
  ["rejected", "Not approved"],
])("names the campaign-change state %s in advertiser words", (state, label) => {
  expect(advertiserStatus(state)).toBe(label);
});

it("keeps campaign labels and an advertiser fallback", () => {
  expect(advertiserStatus("active")).toBe("Running");
  expect(advertiserStatus("pending_review")).toBe("In review");
  expect(advertiserStatus("pending")).toBe("Waiting");
  expect(advertiserStatus("held")).toBe("Status unavailable");
  expect(advertiserStatus("new_internal_state")).toBe("Status unavailable");
});

it("names report kinds without staff wording", () => {
  expect(advertiserReportKind("weekly")).toBe("Weekly report");
  expect(advertiserReportKind("issued")).toBe("Issued report");
  expect(advertiserReportKind("unknown_kind")).toBe("Report");
});
