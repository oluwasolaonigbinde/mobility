import { cx } from "@/lib/cx";

export function Skeleton({ className }: { className?: string }) {
  return <div className={cx("bg-raised animate-pulse rounded-lg", className)} aria-hidden />;
}

/** A page still loading: its title and first blocks. */
export function PageSkeleton() {
  return (
    <div role="status" aria-label="Loading">
      <Skeleton className="mb-6 h-9 w-48" />
      <Skeleton className="mb-4 h-40" />
      <Skeleton className="h-40" />
    </div>
  );
}
