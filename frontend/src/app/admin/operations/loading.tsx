import { FiguresSkeleton, TableSkeleton } from "@/components/staff/states";

export default function Loading() {
  return (
    <div aria-busy="true">
      <div className="staff-skeleton mb-8 h-9 w-40" />
      <FiguresSkeleton count={4} />
      <div className="staff-cols mt-8">
        <TableSkeleton rows={6} />
        <TableSkeleton rows={4} />
      </div>
    </div>
  );
}
