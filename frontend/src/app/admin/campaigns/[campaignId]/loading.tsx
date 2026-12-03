import { TableSkeleton } from "@/components/staff/states";

/** A record page: crumbs, title, progress line, tabs, then two panels. */
export default function Loading() {
  return (
    <div aria-busy="true">
      <div className="staff-skeleton mb-4 h-4 w-48" />
      <div className="staff-skeleton mb-6 h-9 w-full max-w-md" />
      <div className="staff-surface staff-skeleton mb-6 h-24" />
      <div className="staff-skeleton mb-6 h-10 w-full max-w-xl" />
      <div className="staff-cols">
        <TableSkeleton rows={4} />
        <TableSkeleton rows={2} />
      </div>
    </div>
  );
}
