import { TableSkeleton } from "@/components/staff/states";

/** A staff member: Back, the name, then the departments and login side by side. */
export default function Loading() {
  return (
    <div aria-busy="true">
      <div className="staff-skeleton mb-4 h-4 w-20" />
      <div className="staff-skeleton mb-8 h-9 w-64 max-w-full" />
      <div className="staff-grid-wide">
        <TableSkeleton rows={6} />
        <TableSkeleton rows={3} />
      </div>
    </div>
  );
}
