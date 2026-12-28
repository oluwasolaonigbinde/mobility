import Link from "next/link";
import { Panel } from "@/components/staff/review-layout";
import { Empty, Unavailable } from "@/components/staff/states";
import { WAITING_FOR_DOCUMENTS } from "@/lib/staff/driver-stages";
import { shortDay } from "@/lib/staff/format";

/** In place of the evidence: why there is nothing to decide here, and where to go instead. */
export function NothingToReview({
  reason,
  href,
  label,
}: {
  reason: string;
  href: string;
  label: string;
}) {
  return (
    <section className="staff-surface">
      <Empty>
        {reason}{" "}
        <Link href={href} className="staff-link">
          {label}
        </Link>
      </Empty>
    </section>
  );
}

/** While the server keeps the evidence closed (`review_open`): not complete, or turned down. */
export const closedReason = (turnedDown: boolean) =>
  turnedDown ? "This application was not approved." : `${WAITING_FOR_DOCUMENTS}.`;

/** The reasons this was sent back before, one a line; nothing when it never was. */
export function ChangesAskedBefore({
  items,
  retryHref,
}: {
  /** undefined when they couldn't be read: never shown as if there were none. */
  items: { id: string; reason?: string | null; at: string }[] | undefined;
  retryHref: string;
}) {
  if (items && !items.length) return null;
  return (
    <Panel title="Changes asked before">
      {items ? (
        <ol className="staff-history">
          {items.map((item) => (
            <li key={item.id}>
              <span>{item.reason || "No reason recorded"}</span>
              <time dateTime={item.at}>{shortDay(item.at)}</time>
            </li>
          ))}
        </ol>
      ) : (
        <Unavailable what="the earlier requests" retryHref={retryHref} />
      )}
    </Panel>
  );
}
