import { TableSkeleton } from "@/components/staff/states";

export default function Loading() {
  return (
    <div role="status" aria-label="Loading">
      <div className="staff-skeleton mb-3 h-4 w-24" />
      <div className="staff-skeleton mb-6 h-9 w-64 max-w-full" />
      <div className="staff-skeleton mb-6 h-10 w-full max-w-xl" />
      <TableSkeleton rows={6} />
    </div>
  );
}
