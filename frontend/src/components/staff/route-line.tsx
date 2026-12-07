import Link from "next/link";
import type { ReactNode } from "react";
import { PortalIcon } from "@/components/brand/portal-icon";

export interface Stop {
  name: string;
  state?: "done" | "current" | "later";
  /** Count at this stop (Overview pipelines); null means it could not be read. */
  count?: number | null;
  note?: ReactNode;
  href?: string;
}

/**
 * The route line: a journey drawn as a road with stops. On a record the current stop
 * carries the gold pin; on the Overview each stop shows its count. No owner per stop.
 */
export function RouteLine({
  label,
  stops,
  wrap = false,
}: {
  label: string;
  stops: Stop[];
  wrap?: boolean;
}) {
  return (
    <ol className="staff-route" aria-label={label} data-wrap={wrap ? "" : undefined}>
      {stops.map((stop) => {
        const state = stop.state ?? "later";
        // A count that cannot be read opens nothing, like an unreadable figure; zero still links.
        const href = stop.count === null ? undefined : stop.href;
        const body = (
          <>
            <span className="staff-stop-road">
              {state === "current" ? (
                <span className="staff-stop-pin" aria-hidden="true">
                  <PortalIcon name="pin" />
                </span>
              ) : null}
              <span className="staff-stop-dot" aria-hidden="true">
                {state === "done" ? <PortalIcon name="check" /> : null}
              </span>
            </span>
            {stop.count !== undefined ? (
              stop.count === null ? (
                <span className="staff-stop-count" data-unavailable>
                  Unavailable
                </span>
              ) : (
                <span className="staff-stop-count">{stop.count}</span>
              )
            ) : null}
            <span className="staff-stop-name">
              {stop.name}
              {href ? <PortalIcon name="arrow" /> : null}
            </span>
            {stop.note ? <span className="staff-stop-note">{stop.note}</span> : null}
          </>
        );
        return (
          <li key={stop.name} aria-current={state === "current" ? "step" : undefined}>
            {href ? (
              <Link href={href} className="staff-stop" data-state={state}>
                {body}
              </Link>
            ) : (
              <span className="staff-stop" data-state={state}>
                {body}
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}
