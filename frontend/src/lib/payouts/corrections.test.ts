import { describe, expect, it } from "vitest";
import { readCorrection } from "./corrections";

const trip = {
  trip_session_id: "11111111-1111-4111-8111-111111111111",
  campaign_name: "Marula Kitchens",
  started_at: "2026-11-23T08:00:00+00:00",
  previous_eligible_seconds: 3600,
  eligible_seconds: 7200,
  previous_posted_amount: "100.00",
  delta_amount: "-50.00",
  currency: "NGN",
};
const totals = { delta_amount: "850.50", projected_adjustment_count: 2 };

describe("readCorrection", () => {
  it("reads the week's change and its trips", () => {
    expect(readCorrection({ currencies: ["NGN"], trips: [trip], week_totals: totals })).toEqual({
      delta: "850.50",
      currency: "NGN",
      addsPay: true,
      trips: [trip],
    });
  });

  it("asks for no pay-from time when no trip gains pay", () => {
    const week_totals = { delta_amount: "-50.00", projected_adjustment_count: 0 };
    expect(readCorrection({ trips: [], week_totals })).toMatchObject({ addsPay: false });
  });

  it.each([
    null,
    undefined,
    {},
    { week_totals: totals },
    { trips: [], week_totals: { delta_amount: 850 } },
  ])("has nothing to show for a missing or malformed projection: %j", (projection) =>
    expect(readCorrection(projection)).toBeUndefined(),
  );

  it.each(Object.keys(trip))("is unreadable when a trip's %s is malformed", (field) => {
    const trips = [trip, { ...trip, [field]: field.endsWith("seconds") ? "1" : 1 }];
    expect(readCorrection({ trips, week_totals: totals })).toBeUndefined();
  });
});
