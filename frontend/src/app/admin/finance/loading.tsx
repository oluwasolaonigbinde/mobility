import { FiguresSkeleton, TableSkeleton } from "@/components/staff/states";

export default function Loading() {
  return (
    <div role="status" aria-label="Loading">
      <div className="staff-skeleton mb-8 h-9 w-40" />
      <FiguresSkeleton count={4} />
      <div className="staff-cols staff-cols-even mt-8">
        <TableSkeleton rows={6} />
        <TableSkeleton rows={6} />
      </div>
    </div>
  );
}
