import { describe, expect, it } from "vitest";
import {
  campaignBasicsSchema,
  creativeSchema,
  lagosDatetimeLocalOneYearAhead,
  lagosLocalToApi,
  toApiDatetime,
  toLagosDatetimeLocal,
} from "./schema";

describe("lagosLocalToApi", () => {
  it("converts a real Lagos time and rejects blank, malformed or impossible values", () => {
    expect(lagosLocalToApi("2027-10-19T09:30")).toBe("2027-10-19T08:30:00.000Z");
    for (const value of [
      "",
      "soon",
      "2027-02-30T09:00",
      "2027-13-01T09:00",
      "2027-10-19T24:30",
      "2027-10-19T09:30Z",
    ])
      expect(lagosLocalToApi(value)).toBeNull();
  });
});

describe("lagosDatetimeLocalOneYearAhead", () => {
  it("uses the Lagos calendar, not the host's or UTC's", () => {
    // 23:30 UTC on 31 December is already 00:30 on 1 January in Lagos.
    expect(lagosDatetimeLocalOneYearAhead(Date.parse("2026-12-31T23:30:00Z"))).toBe(
      "2028-01-01T00:30",
    );
  });
  it("moves 29 February to 28 February in a non-leap year", () => {
    expect(lagosDatetimeLocalOneYearAhead(Date.parse("2028-02-29T10:00:00Z"))).toBe(
      "2029-02-28T11:00",
    );
  });
});

const validBasics = {
  name: "Yello Season Q3",
  description: "",
  start_at: "2026-08-01T08:00",
  end_at: "2026-09-30T20:00",
  budget_amount: "5000000",
  daily_budget_amount: "",
  cars_wanted: "5",
  guarantee_wanted: false,
};

describe("campaignBasicsSchema", () => {
  it("accepts a valid campaign and normalizes empties", () => {
    const parsed = campaignBasicsSchema.parse(validBasics);
    expect(parsed.name).toBe("Yello Season Q3");
    expect(parsed.description).toBeUndefined();
    expect(parsed.daily_budget_amount).toBeUndefined();
    expect(parsed.budget_amount).toBe("5000000");
    expect(parsed.cars_wanted).toBe(5);
    expect(campaignBasicsSchema.parse({ ...validBasics, cars_wanted: "" }).cars_wanted).toBe(
      undefined,
    );
  });

  it.each(["0", "2.5", "many"])("refuses %s cars", (cars_wanted) => {
    expect(campaignBasicsSchema.safeParse({ ...validBasics, cars_wanted }).success).toBe(false);
  });

  it("asks for at least 3 cars with a guarantee", () => {
    const wanted = (cars_wanted: string) =>
      campaignBasicsSchema.safeParse({ ...validBasics, cars_wanted, guarantee_wanted: true });
    expect(wanted("3").success).toBe(true);
    expect(wanted("2").error?.issues[0]).toMatchObject({
      path: ["cars_wanted"],
      message: "A guarantee needs at least 3 cars.",
    });
  });

  it("requires a name", () => {
    expect(campaignBasicsSchema.safeParse({ ...validBasics, name: "  " }).success).toBe(false);
  });

  it("rejects end before start", () => {
    const result = campaignBasicsSchema.safeParse({
      ...validBasics,
      start_at: "2026-09-30T20:00",
      end_at: "2026-08-01T08:00",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.path.join(".") === "end_at")).toBe(true);
    }
  });

  it("rejects a daily budget above the total budget", () => {
    const result = campaignBasicsSchema.safeParse({
      ...validBasics,
      budget_amount: "100000",
      daily_budget_amount: "200000",
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues).toContainEqual(
        expect.objectContaining({
          path: ["daily_budget_amount"],
          message: "The daily budget cannot exceed the total budget.",
        }),
      );
    }
    // Compared exactly in kobo: equal and one kobo below both pass, one kobo above fails.
    for (const daily of ["100000", "99999.99", "100000.00"])
      expect(
        campaignBasicsSchema.safeParse({
          ...validBasics,
          budget_amount: "100000",
          daily_budget_amount: daily,
        }).success,
      ).toBe(true);
    expect(
      campaignBasicsSchema.safeParse({
        ...validBasics,
        budget_amount: "100000",
        daily_budget_amount: "100000.01",
      }).success,
    ).toBe(false);
  });

  it("rejects negative and malformed money", () => {
    expect(campaignBasicsSchema.safeParse({ ...validBasics, budget_amount: "-5" }).success).toBe(
      false,
    );
    expect(
      campaignBasicsSchema.safeParse({ ...validBasics, budget_amount: "12.345" }).success,
    ).toBe(false);
    expect(campaignBasicsSchema.safeParse({ ...validBasics, budget_amount: "abc" }).success).toBe(
      false,
    );
  });
});

describe("creativeSchema", () => {
  it("accepts only a creative with a cleared managed file", () => {
    const parsed = creativeSchema.parse({
      name: "Full wrap",
      creative_type: "image",
      placement: "vehicle_exterior",
      stored_file_id: "00000000-0000-4000-8000-000000000001",
      original_filename: "wrap.png",
    });
    expect(parsed.stored_file_id).toBe("00000000-0000-4000-8000-000000000001");
  });

  it("rejects missing managed files and unknown enums", () => {
    expect(
      creativeSchema.safeParse({
        name: "x",
        creative_type: "image",
        placement: "vehicle_exterior",
        stored_file_id: "",
        original_filename: "",
      }).success,
    ).toBe(false);
    expect(
      creativeSchema.safeParse({
        name: "x",
        creative_type: "billboard",
        placement: "vehicle_exterior",
        stored_file_id: "00000000-0000-4000-8000-000000000001",
        original_filename: "wrap.png",
      }).success,
    ).toBe(false);
  });
});

describe("toApiDatetime", () => {
  it("reads datetime-local input as Lagos time whatever the runtime zone", () => {
    expect(toApiDatetime(undefined)).toBeUndefined();
    expect(toApiDatetime("2026-08-01T08:00")).toBe("2026-08-01T07:00:00.000Z");
    expect(toApiDatetime("2026-12-31T23:30:15")).toBe("2026-12-31T22:30:15.000Z");
  });

  it("round-trips a stored instant through the Lagos form default", () => {
    expect(toLagosDatetimeLocal("2026-08-01T07:00:00Z")).toBe("2026-08-01T08:00");
    expect(toApiDatetime(toLagosDatetimeLocal("2026-08-01T07:00:00Z"))).toBe(
      "2026-08-01T07:00:00.000Z",
    );
    expect(toLagosDatetimeLocal(null)).toBe("");
    expect(toLagosDatetimeLocal("not a date")).toBe("");
  });

  it("rejects zoned or offset strings that are not datetime-local values", () => {
    const basics = { name: "Launch", description: "", budget_amount: "", daily_budget_amount: "" };
    for (const value of ["2026-08-01T08:00Z", "2026-08-01T08:00+02:00", "2026-08-01"]) {
      expect(
        campaignBasicsSchema.safeParse({ ...basics, start_at: value, end_at: "" }).success,
      ).toBe(false);
    }
  });
});
