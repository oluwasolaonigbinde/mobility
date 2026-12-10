import { FiguresSkeleton, TableSkeleton } from "@/components/staff/states";

export default function Loading() {
  return (
    <div role="status" aria-label="Loading">
      <div className="staff-skeleton mb-8 h-9 w-40" />
      <FiguresSkeleton count={4} />
      <div className="mt-8 grid grid-cols-1 gap-8">
        <TableSkeleton rows={6} />
        <TableSkeleton rows={6} />
      </div>
    </div>
  );
}
