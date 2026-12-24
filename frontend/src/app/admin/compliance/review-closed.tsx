import Link from "next/link";
import { Empty } from "@/components/staff/states";

/**
 * In place of the evidence while the server keeps it closed (`review_open`): the first
 * application is not complete yet, or staff turned it down.
 */
export function ReviewClosed({
  turnedDown,
  driverHref,
}: {
  turnedDown: boolean;
  /** Left out on the driver's own record. */
  driverHref?: string;
}) {
  return (
    <section className="staff-surface">
      <Empty>
        {turnedDown
          ? "This application was not approved."
          : "The driver has not sent everything yet."}{" "}
        {driverHref ? (
          <Link href={driverHref} className="staff-link">
            Open driver
          </Link>
        ) : null}
      </Empty>
    </section>
  );
}
