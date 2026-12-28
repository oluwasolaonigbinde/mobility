import type { ReactNode } from "react";
import { DEPARTMENT_LABELS, isDepartment } from "@/lib/staff/workspaces";

const STATUS: Record<string, { label: string; tone?: ChipTone }> = {
  active: { label: "Active", tone: "quiet" },
  invited: { label: "Invited", tone: "gold" },
  suspended: { label: "Suspended", tone: "red" },
  disabled: { label: "Turned off" },
};

/** "quiet" is the normal state: plain words, so the rows that need someone stand out. */
export type ChipTone = "green" | "gold" | "red" | "quiet";

/** One short state in a pill; tone carries state only. */
export function Chip({ tone, children }: { tone?: ChipTone; children: ReactNode }) {
  return (
    <span className="staff-chip" data-tone={tone}>
      {children}
    </span>
  );
}

/** A login's status. */
export function StatusChip({ status }: { status: string }) {
  const look = STATUS[status] ?? { label: "Unknown" };
  return (
    <span className="staff-chip" data-tone={look.tone}>
      {look.label}
    </span>
  );
}

/** A login's departments in plain words: a department is not a state. */
export function DepartmentNames({
  departments,
}: {
  departments: readonly string[] | null | undefined;
}) {
  const known = (departments ?? []).filter(isDepartment);
  if (!known.length) return <span className="text-muted text-sm">No department</span>;
  return <span>{known.map((department) => DEPARTMENT_LABELS[department]).join(", ")}</span>;
}
