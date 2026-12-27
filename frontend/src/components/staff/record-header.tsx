import Link from "next/link";
import type { ReactNode } from "react";
import type { BackTarget } from "@/lib/staff/back-trail";
import { BackLink } from "./back-link";

/** Back link, title, status, one primary action, the route line and the record's tabs. */
export function RecordHeader({
  title,
  status,
  primary,
  children,
  heading: Heading = "h1",
  back,
  titleHref,
  sub,
  note,
  aside,
  tabs,
  brief = false,
}: {
  title: string;
  status?: ReactNode;
  /** The one main action, and the More menu beside it. */
  primary?: ReactNode;
  /** The route line. */
  children?: ReactNode;
  /** h2 when the page already has its h1 (inside Administration). */
  heading?: "h1" | "h2";
  /** Back's fixed page when the tab has no earlier page (`backFallback`). */
  back?: BackTarget & { fixed?: boolean };
  /** Makes the title a link to the record it names (the driver on a review). */
  titleHref?: string;
  /** One plain line under the title (the company of a campaign). */
  sub?: ReactNode;
  /** What someone waits for here, under the title and beside the buttons that answer it. */
  note?: ReactNode;
  /** Beside the breadcrumb: the queue position. */
  aside?: ReactNode;
  tabs?: ReactNode;
  /** On a phone, leave out the route line: tabs after the first say the state beside the title. */
  brief?: boolean;
}) {
  return (
    <header className={tabs ? "mb-2" : "mb-8"}>
      {back || aside ? (
        <div className="staff-record-top">
          {back ? <BackLink fallback={back} fixed={back.fixed} /> : <span />}
          {aside}
        </div>
      ) : null}
      <div className="staff-head mb-0">
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
            <Heading className="staff-record-title min-w-0 break-words">
              {titleHref ? (
                <Link href={titleHref} className="staff-record-title-link">
                  {title}
                </Link>
              ) : (
                title
              )}
            </Heading>
            {status}
          </div>
          {sub ? <p className="staff-record-sub">{sub}</p> : null}
          {note}
        </div>
        {primary ? <div className="staff-record-actions">{primary}</div> : null}
      </div>
      {children ? (
        <div className={brief ? "staff-record-route max-sm:hidden" : "staff-record-route"}>
          {children}
        </div>
      ) : null}
      {tabs ? <div className="mt-6">{tabs}</div> : null}
    </header>
  );
}
