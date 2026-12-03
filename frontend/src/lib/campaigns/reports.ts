import { adminStatus } from "@/lib/status/admin";

export type Report = { kind: string; start_date: string; end_date: string; version: number };

/** Latest period first; within one period, the latest version first. */
export function newestFirst<T extends Report>(reports: T[]): T[] {
  return [...reports].sort(
    (a, b) =>
      b.end_date.localeCompare(a.end_date) ||
      b.start_date.localeCompare(a.start_date) ||
      b.version - a.version,
  );
}

/** "Weekly report" only for a week; a longer span is named by its length ("3-week report"). */
export function reportKind(report: Report): string {
  if (report.kind !== "weekly") return adminStatus(report.kind, "report_kind");
  const days =
    Math.round((Date.parse(report.end_date) - Date.parse(report.start_date)) / 86_400_000) + 1;
  if (!Number.isFinite(days) || days <= 7) return adminStatus(report.kind, "report_kind");
  return days % 7 === 0 ? `${days / 7}-week report` : `${days}-day report`;
}
