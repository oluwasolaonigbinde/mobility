import { expect, it } from "vitest";
import { newestFirst, reportKind } from "./reports";

const report = (start_date: string, end_date: string, version = 1, kind = "weekly") => ({
  kind,
  start_date,
  end_date,
  version,
});

it("lists the latest period first, and the latest version within a period", () => {
  const rows = newestFirst([
    report("2026-11-03", "2026-11-09"),
    report("2026-11-24", "2026-11-30"),
    report("2026-11-03", "2026-11-23"),
    report("2026-11-24", "2026-11-30", 2),
  ]);
  expect(rows.map((row) => `${row.end_date} v${row.version}`)).toEqual([
    "2026-11-30 v2",
    "2026-11-30 v1",
    "2026-11-23 v1",
    "2026-11-09 v1",
  ]);
});

it("calls only a week a weekly report, and names a longer span by its length", () => {
  expect(reportKind(report("2026-11-24", "2026-11-30"))).toBe("Weekly report");
  expect(reportKind(report("2026-11-03", "2026-11-23"))).toBe("3-week report");
  expect(reportKind(report("2026-11-03", "2026-11-12"))).toBe("10-day report");
  expect(reportKind(report("2026-11-03", "2026-11-23", 1, "final"))).toBe("Final report");
});
