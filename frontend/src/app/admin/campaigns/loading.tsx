import { TableSkeleton } from "@/components/staff/states";

/** A list page: title, tabs, then the table. */
export default function Loading() {
  return (
    <div aria-busy="true">
      <div className="staff-skeleton mb-8 h-9 w-48" />
      <div className="staff-skeleton mb-6 h-10 w-full max-w-xl" />
      <TableSkeleton rows={6} />
    </div>
  );
}
