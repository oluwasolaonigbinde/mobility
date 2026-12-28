import { describe, expect, it } from "vitest";
import { matchedTripIds, readableEvidence, tripReviewLines } from "./evidence";

describe("readableEvidence", () => {
  it("reads each detector's evidence as a sentence", () => {
    expect(
      readableEvidence({
        max_observed_speed_mps: 539.9865,
        offending_segment_count: 3,
        threshold_mps: 55,
      }),
    ).toEqual(["Top speed 1,944 km/h (limit 198 km/h)", "3 stretches over the speed limit"]);
    expect(readableEvidence({ valid_ping_count: 4, min_valid_pings: 10 })).toEqual([
      "4 usable location points (at least 10 needed)",
    ]);
    expect(
      readableEvidence({
        poor_accuracy_ratio: 0.425,
        poor_accuracy_ping_count: 17,
        threshold_ratio: 0.3,
      }),
    ).toEqual(["42.5% of location points had poor GPS accuracy (17 points); limit 30%"]);
    expect(
      readableEvidence({ stationary_seconds: 1800, stationary_ratio: 0.75, threshold_ratio: 0.5 }),
    ).toEqual(["Stationary for 75% of the trip (30 min); limit 50%"]);
    expect(
      readableEvidence({ max_gap_seconds: 900, gap_count: 2, threshold_seconds: 300 }),
    ).toEqual(["Longest gap between location points 15 min (limit 5 min); 2 long gaps"]);
    expect(readableEvidence({ future_ping_count: 6, future_skew_seconds: 300 })).toEqual([
      "6 location points timed in the future (more than 5 min ahead)",
    ]);
    expect(
      readableEvidence({
        start_end_distance_m: 40,
        total_distance_m: 12500,
        looping_radius_m: 150,
        looping_min_distance_m: 2000,
      }),
    ).toEqual(["Ended 40 m from where it started after 12.5 km"]);
    expect(
      readableEvidence({ exclusion_zone_distance_m: 820, exclusion_zone_seconds: 95 }),
    ).toEqual(["820 m, 95 s in an excluded area"]);
  });

  it("leaves out bookkeeping and anything it has no words for", () => {
    expect(
      readableEvidence({
        demo: true,
        seed_version: "f7_rich_v1",
        verification_id: "check-1",
        result: { observed: "no wrap" },
        gps_claim: "none",
        staff_context: "Car parked outside",
      }),
    ).toEqual(["no wrap", "Staff note: Car parked outside"]);
    expect(readableEvidence(null)).toEqual([]);
    expect(readableEvidence({ demo: true })).toEqual([]);
    expect(
      tripReviewLines("physical_spot_check_failed", {
        result: {},
        gps_claim: "none",
        verification_id: "check-1",
      }),
    ).toEqual(["An in-person check found a problem"]);
    expect(
      tripReviewLines("physical_spot_check_failed", {
        result: { observed: "The display was missing" },
        verification_id: "check-1",
      }),
    ).toEqual(["An in-person check found a problem", "The display was missing"]);
  });

  it("keeps a partial reading when a limit is missing and falls back when a value is", () => {
    expect(readableEvidence({ max_observed_speed_mps: 40 })).toEqual(["Top speed 144 km/h"]);
    expect(readableEvidence({ threshold_mps: 55 })).toEqual([]);
    expect(readableEvidence({ valid_ping_count: 4 })).toEqual(["4 usable location points"]);
    expect(readableEvidence({ poor_accuracy_ratio: 0.5 })).toEqual([
      "50% of location points had poor GPS accuracy",
    ]);
    expect(readableEvidence({ stationary_ratio: 0.6 })).toEqual(["Stationary for 60% of the trip"]);
    expect(readableEvidence({ max_gap_seconds: 45 })).toEqual([
      "Longest gap between location points 45 s",
    ]);
    expect(readableEvidence({ future_ping_count: 2 })).toEqual([
      "2 location points timed in the future",
    ]);
    expect(readableEvidence({ exclusion_zone_seconds: 600 })).toEqual([
      "10 min in an excluded area",
    ]);
    expect(readableEvidence({ exclusion_zone_distance_m: 2400 })).toEqual([
      "2.4 km in an excluded area",
    ]);
  });

  it("reads a route match and lists matched trips separately", () => {
    const evidence = {
      detector_version: "route_replay_v1",
      match_kind: "time_shifted",
      total_match_count: 2,
      cross_account_match_count: 1,
      sampled_matched_trip_ids: ["trip-a", "trip-b", "trip-c", "trip-d"],
    };
    expect(readableEvidence(evidence)).toEqual([
      "Same route as 2 other trips (1 by another driver); same path at different times",
    ]);
    expect(matchedTripIds(evidence)).toEqual(["trip-a", "trip-b", "trip-c"]);
    expect(matchedTripIds({ sampled_matched_trip_ids: "trip-a" })).toEqual([]);
    expect(readableEvidence({ total_match_count: 1, match_kind: "identical" })).toEqual([
      "Same route as 1 other trip; identical times",
    ]);
  });

  it("uses the singular for a count of one", () => {
    expect(readableEvidence({ max_gap_seconds: 1200, gap_count: 1 })).toEqual([
      "Longest gap between location points 20 min; 1 long gap",
    ]);
    expect(readableEvidence({ offending_segment_count: 1 })).toEqual([
      "1 stretch over the speed limit",
    ]);
    expect(readableEvidence({ future_ping_count: 1 })).toEqual([
      "1 location point timed in the future",
    ]);
    expect(readableEvidence({ valid_ping_count: 1 })).toEqual(["1 usable location point"]);
  });

  it("falls back to label and value when a known key holds something unexpected", () => {
    expect(
      readableEvidence({
        offending_segment_count: "many",
        start_end_distance_m: 12,
        stationary_seconds: "long",
        future_skew_seconds: 300,
        gap_count: 3,
        exclusion_zone_seconds: null,
      }),
    ).toEqual([
      "Stretches over the speed limit: many",
      "Distance from start (m): 12",
      "Time stopped (seconds): long",
      "Clock difference (seconds): 300",
      "Location gaps: 3",
      "Time in an excluded area (seconds): Unavailable",
    ]);
    expect(readableEvidence({ nested: { deep: "x".repeat(200) } })).toEqual([]);
  });
});

it.each([
  ["exclusion_zone_presence", "Driving recorded in an excluded area"],
  ["route_replay", "Route matches an earlier trip"],
  ["physical_spot_check_failed", "An in-person check found a problem"],
])("explains %s in plain words", (kind, label) => expect(tripReviewLines(kind)).toEqual([label]));

describe("tripReviewLines", () => {
  it("says the excluded-area reason once, as one line with its numbers", () => {
    expect(
      tripReviewLines("exclusion_zone_presence", {
        exclusion_zone_distance_m: 1300,
        exclusion_zone_seconds: 900,
      }),
    ).toEqual(["1.3 km, 15 min in an excluded area"]);
  });

  it("keeps the check's name when the numbers don't already say it", () => {
    expect(tripReviewLines("exclusion_zone_presence", {})).toEqual([
      "Driving recorded in an excluded area",
    ]);
    // A lesser number or a staff note never stands in for what the check found.
    expect(tripReviewLines("impossible_speed", { offending_segment_count: 3 })).toEqual([
      "Speed higher than the review limit",
      "3 stretches over the speed limit",
    ]);
    expect(tripReviewLines("stationary_trip", { staff_context: "Seen parked" })[1]).toBe(
      "Staff note: Seen parked",
    );
  });

  it.each([
    ["impossible_speed", { max_observed_speed_mps: 50 }, "Top speed 180 km/h"],
    ["stationary_trip", { stationary_ratio: 0.6 }, "Stationary for 60% of the trip"],
    ["excessive_ping_gap", { max_gap_seconds: 45 }, "Longest gap between location points 45 s"],
    [
      "route_replay",
      { total_match_count: 1, match_kind: "identical" },
      "Same route as 1 other trip; identical times",
    ],
  ])("says %s once, by its own number", (kind, evidence, line) =>
    expect(tripReviewLines(kind, evidence)).toEqual([line]),
  );
});
