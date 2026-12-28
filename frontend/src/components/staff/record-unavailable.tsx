import type { BackTarget } from "@/lib/staff/back-trail";
import { RecordHeader } from "./record-header";
import { Unavailable } from "./states";

/** A record or review that couldn't be read: its page still says what it is and leads Back. */
export function RecordUnavailable({
  back,
  title,
  what,
  retryHref,
}: {
  back: BackTarget | undefined;
  title: string;
  what: string;
  retryHref: string;
}) {
  return (
    <>
      <RecordHeader back={back} title={title} />
      <div className="staff-surface">
        <Unavailable what={what} retryHref={retryHref} />
      </div>
    </>
  );
}
