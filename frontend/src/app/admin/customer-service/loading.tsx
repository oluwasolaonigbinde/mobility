import { TableSkeleton } from "@/components/staff/states";

export default function Loading() {
  return (
    <div role="status" aria-label="Loading">
      <div className="staff-skeleton mb-6 h-9 w-32" />
      <div className="staff-skeleton mb-6 h-10 w-full max-w-md" />
      <TableSkeleton rows={8} />
    </div>
  );
}
