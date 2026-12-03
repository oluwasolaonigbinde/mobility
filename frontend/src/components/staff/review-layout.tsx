import Link from "next/link";
import type { ReactNode } from "react";
import { PortalIcon } from "@/components/brand/portal-icon";

export interface Crumb {
  label: string;
  href: string;
}

/** "‹ Reviews": the list this record belongs to. The title below already names the record. */
export function Crumbs({ parent }: { parent: Crumb }) {
  return (
    <nav aria-label="Breadcrumb" className="staff-crumbs">
      <Link href={parent.href}>{parent.label}</Link>
    </nav>
  );
}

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

/** Evidence on the left, the decision on the right (stacked below 1280 px). */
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
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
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
