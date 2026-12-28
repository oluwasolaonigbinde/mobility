import Link from "next/link";
import { buttonClass } from "./button";

/**
 * Offset pagination driven by searchParams — server-rendered, so the URL is
 * always shareable and the back button behaves.
 */
export function Pagination({
  total,
  limit,
  offset,
  hrefFor,
}: {
  total: number;
  limit: number;
  offset: number;
  hrefFor: (offset: number) => string;
}) {
  // The list got shorter since this address was made: lead back to its last page.
  const last = Math.max(0, Math.ceil(total / limit) - 1) * limit;
  if (offset > last)
    return (
      <nav aria-label="Pagination" className="mt-4">
        <Link href={hrefFor(last)} className={buttonClass("ghost")}>
          Previous
        </Link>
      </nav>
    );
  if (total <= limit) return null;
  const link = (label: string, to: number) =>
    to >= 0 && to < total ? (
      <Link href={hrefFor(to)} className={buttonClass("ghost")}>
        {label}
      </Link>
    ) : (
      <span />
    );
  return (
    <nav
      aria-label="Pagination"
      className="mt-4 grid grid-cols-[1fr_auto_1fr] items-center gap-3 *:first:justify-self-start *:last:justify-self-end"
    >
      {link("Previous", offset - limit)}
      <span className="text-muted text-sm tabular-nums">
        Page {Math.floor(offset / limit) + 1} of {Math.ceil(total / limit)}
      </span>
      {link("Next", offset + limit)}
    </nav>
  );
}
