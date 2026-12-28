import type { ComponentProps } from "react";
import { Pagination } from "@/components/ui/pagination";

/** The page buttons under a list, in line with its rows; one page of rows leaves no gap. */
export function ListFoot(props: ComponentProps<typeof Pagination>) {
  return (
    <div className="staff-pager">
      <Pagination {...props} />
    </div>
  );
}
