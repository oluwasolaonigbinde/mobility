import { FiguresSkeleton, TableSkeleton } from "@/components/staff/states";

export default function Loading() {
  return (
    <div aria-busy="true">
      <div className="staff-skeleton mb-8 h-9 w-56" />
      <FiguresSkeleton count={3} />
      <div className="mt-10">
        <TableSkeleton />
      </div>
    </div>
  );
}
