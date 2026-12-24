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
  driverHref: string;
}) {
  return (
    <section className="staff-surface">
      <Empty>
        {turnedDown
          ? "This application was not approved."
          : "The driver has not sent everything yet."}{" "}
        <Link href={driverHref} className="staff-link">
          Open driver
        </Link>
      </Empty>
    </section>
  );
}
