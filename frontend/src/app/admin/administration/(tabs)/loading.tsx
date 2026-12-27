import { TableSkeleton } from "@/components/staff/states";

/** Under Administration's title and tabs, which stay in place. */
export default function Loading() {
  return <TableSkeleton rows={6} />;
}
