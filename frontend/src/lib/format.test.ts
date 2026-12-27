import { describe, expect, it, vi } from "vitest";
import {
  formatCount,
  formatDuration,
  formatMoney,
  formatDateTime,
  formatMoneyExact,
  formatScore,
  formatKm,
  formatWhen,
} from "./format";

describe("formatCount", () => {
  it("formats decimal strings from the API", () => {
    expect(formatCount("18521.43")).toBe("18,521");
  });
  it("handles null/undefined/garbage as em dash", () => {
    expect(formatCount(null)).toBe("—");
    expect(formatCount(undefined)).toBe("—");
    expect(formatCount("not-a-number")).toBe("—");
  });
});

describe("formatMoney", () => {
  it("formats NGN amounts", () => {
    expect(formatMoney("13389.00", "NGN")).toContain("13,389");
  });
  it("groups naira and always keeps two decimal places", () => {
    expect(formatMoney("12.50", "NGN")).toBe("₦12.50");
    expect(formatMoney("1234567", "NGN")).toBe("₦1,234,567.00");
    expect(formatMoney("1234.56", "NGN")).toBe("₦1,234.56");
    expect(formatMoney("0", "NGN")).toBe("₦0.00");
  });
  it("returns em dash for absent values", () => {
    expect(formatMoney(null)).toBe("—");
  });
});

describe("formatScore", () => {
  it("renders 0-1 scores as percentages", () => {
    expect(formatScore("0.87")).toBe("87%");
    expect(formatScore(1)).toBe("100%");
  });
});

describe("formatKm", () => {
  it("converts meters to km", () => {
    expect(formatKm("128000")).toBe("128 km");
  });
});

describe("formatDuration", () => {
  it("formats hours and minutes", () => {
    expect(formatDuration(9660)).toBe("2 h 41 min");
    expect(formatDuration("3600")).toBe("1 h");
    // One second short of 40 hours is not 40 hours.
    expect(formatDuration(143_999)).toBe("39 h 59 min");
  });

  it("formats sub-hour and sub-minute values", () => {
    expect(formatDuration(2460)).toBe("41 min");
    expect(formatDuration(59)).toBe("59 sec");
    expect(formatDuration(0)).toBe("0 min");
  });

  it("dashes out nullish and invalid values", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(undefined)).toBe("—");
    expect(formatDuration("not-a-number")).toBe("—");
    expect(formatDuration(-5)).toBe("—");
  });
});

describe("formatMoneyExact", () => {
  it("never rounds kobo away", () => {
    expect(formatMoneyExact("9600.50")).toContain("9,600.50");
    expect(formatMoneyExact("1250.50")).toContain("1,250.50");
    expect(formatMoneyExact(null)).toBe("—");
  });
});

describe("formatDateTime", () => {
  it.each(["UTC", "America/Los_Angeles"])(
    "uses Nigeria time at midnight under %s",
    async (host) => {
      const previous = process.env.TZ;
      process.env.TZ = host;
      try {
        vi.resetModules();
        const { formatDate, formatDateTime } = await import("./format");
        expect(formatDate("2026-10-14T23:30:00Z")).toBe("15 Oct 2026");
        expect(formatDateTime("2026-10-14T23:30:00Z")).toContain("00:30");
        expect(formatDate("2026-10-14")).toBe("14 Oct 2026");
        expect(formatDateTime("2026-10-14")).toBe("14 Oct 2026");
      } finally {
        if (previous === undefined) delete process.env.TZ;
        else process.env.TZ = previous;
      }
    },
  );
  it.each(["UTC", "America/Los_Angeles", "Asia/Tokyo"])(
    "shows a car approved until 31 Aug as 31 Aug under %s (stored as that day's last moment)",
    async (host) => {
      const previous = process.env.TZ;
      process.env.TZ = host;
      try {
        vi.resetModules();
        const { formatDate } = await import("./format");
        // The server keeps the last moment of the entered day, Nigeria time.
        expect(formatDate("2027-08-31T22:59:59.999999Z")).toBe("31 Aug 2027");
        // One moment later is already the next day in Nigeria.
        expect(formatDate("2027-08-31T23:00:00Z")).toBe("1 Sept 2027");
      } finally {
        if (previous === undefined) delete process.env.TZ;
        else process.env.TZ = previous;
      }
    },
  );
  it("shows the wall-clock time for rate-flip instants", () => {
    const out = formatDateTime("2026-08-15T09:30:00Z");
    expect(out).toMatch(/2026/);
    expect(out).toMatch(/:/);
  });

  it("dashes for missing or invalid input", () => {
    expect(formatDateTime(null)).toBe("\u2014");
    expect(formatDateTime("garbage")).toBe("\u2014");
  });
});

it("gives a day and time, with the year only when it isn't this one", () => {
  const now = new Date("2026-12-27T09:00:00Z");
  expect(formatWhen("2026-12-27T08:33:00Z", now)).toBe("Sun 27 Dec, 09:33");
  expect(formatWhen("2025-12-27T08:33:00Z", now)).toBe("Sat 27 Dec 2025, 09:33");
});
