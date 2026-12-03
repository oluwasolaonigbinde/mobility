import { TableSkeleton } from "@/components/staff/states";

export default function Loading() {
  return (
    <div role="status" aria-label="Loading">
      <div className="staff-skeleton mb-3 h-8 w-48" />
      <div className="staff-skeleton mb-8 h-4 w-80 max-w-full" />
      <TableSkeleton />
    </div>
  );
}
