import Link from "next/link";
import type { ReactNode } from "react";
import { PortalIcon } from "@/components/brand/portal-icon";

/** "2 of 5" with previous and next links through the same queue. */
export function QueuePosition({
  index,
  total,
  previous,
  next,
}: {
  index: number;
  total: number;
  previous?: string;
  next?: string;
}) {
  const arrow = (href: string | undefined, name: "left" | "right", label: string) =>
    href ? (
      <Link href={href} className="staff-icon-button staff-queue-arrow" aria-label={label}>
        <PortalIcon name={name} className="size-[18px]" />
      </Link>
    ) : (
      <span className="staff-icon-button staff-queue-arrow" aria-hidden="true" data-off>
        <PortalIcon name={name} className="size-[18px]" />
      </span>
    );
  return (
    <div className="staff-queue-pos">
      <span className="tabular">
        {index} of {total}
      </span>
      {total > 1 ? (
        <>
          {arrow(previous, "left", "Previous in queue")}
          {arrow(next, "right", "Next in queue")}
        </>
      ) : null}
    </div>
  );
}

/**
 * Evidence on the left, the decision on the right. Below 1280 px both columns are one stack,
 * where a child may take its place among all of them with an `max-xl:order-*` class.
 */
export function ReviewLayout({
  evidence,
  decision,
}: {
  evidence: ReactNode;
  decision?: ReactNode;
}) {
  return (
    <div className="staff-review" data-single={decision ? undefined : ""}>
      <div className="staff-review-evidence">{evidence}</div>
      {decision ? <aside className="staff-review-decision">{decision}</aside> : null}
    </div>
  );
}

/** The decision bar: one status line and the decision buttons, kept in view. */
export function ActionBar({ status, children }: { status?: ReactNode; children: ReactNode }) {
  return (
    <div role="region" aria-label="Decision" className="staff-actionbar">
      <p className="staff-actionbar-status" aria-live="polite">
        {status}
      </p>
      <div className="staff-actionbar-actions">{children}</div>
    </div>
  );
}

/** A titled white section of a record or review page. */
export function Panel({
  title,
  action,
  children,
  id,
  plain = false,
}: {
  title: string;
  /** Names the panel to a screen reader only: what it holds says it to everyone else. */
  plain?: boolean;
  action?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  if (plain)
    return (
      <section className="staff-surface" aria-label={title}>
        {children}
      </section>
    );
  const headingId = id ?? `panel-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
  return (
    <section className="staff-surface" aria-labelledby={headingId}>
      <div className="staff-panel-head staff-panel-head-center">
        <h2 id={headingId}>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** Label and value pairs. A missing value is an em dash, never an invented one. */
export function Facts({
  items,
  stack = false,
  narrow = false,
}: {
  items: { label: string; value: ReactNode; private?: boolean }[];
  stack?: boolean;
  /** Short labels in a side panel: a slim label column leaves the value room. */
  narrow?: boolean;
}) {
  return (
    <dl
      className={["staff-dl", stack && "staff-dl-stack", narrow && "staff-dl-narrow"]
        .filter(Boolean)
        .join(" ")}
    >
      {items.map((item) => (
        <div key={item.label} className="contents">
          <dt>{item.label}</dt>
          <dd data-feedback-private={item.private ? "" : undefined}>
            {item.value === undefined || item.value === null || item.value === "" ? (
              <span className="text-faint">—</span>
            ) : (
              item.value
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}
