import Link from "next/link";
import type { ReactNode } from "react";
import { PortalIcon } from "@/components/brand/portal-icon";
import { departmentPhrase, type Department } from "@/lib/staff/workspaces";
import { RefusalMark } from "./back-trail-recorder";

type Home = { href: string; label: string };

const GoHome = ({ home }: { home?: Home }) =>
  home ? (
    <Link href={home.href} className="staff-link">
      Go to {home.label}
      <PortalIcon name="arrow" className="size-4" />
    </Link>
  ) : null;

/** Shown instead of a page the signed-in person's departments do not cover. */
export function BelongsTo({
  departments,
  home,
}: {
  departments: readonly Department[];
  home?: Home;
}) {
  return (
    <section className="staff-surface staff-state staff-state-page" aria-labelledby="belongs-to">
      <h2 id="belongs-to">This belongs to {departmentPhrase(departments)}</h2>
      {/* Back never returns anyone to this page. */}
      <RefusalMark />
      <GoHome home={home} />
    </section>
  );
}

/** A staff address that names nothing: a wrong or old link. */
export function PageNotFound({ home }: { home?: Home }) {
  return (
    <section className="staff-surface staff-state staff-state-page" aria-labelledby="not-found">
      <h1 id="not-found">Page not found</h1>
      <RefusalMark />
      <GoHome home={home} />
    </section>
  );
}

/** A staff login that holds no department yet. */
export function NoWorkspace() {
  return (
    <section className="staff-surface staff-state staff-state-page" aria-labelledby="no-workspace">
      <h2 id="no-workspace">You aren&apos;t in a department yet</h2>
      <p>Ask a Super Admin to add you.</p>
    </section>
  );
}

/** A read that failed, by its name ("campaigns"): never shown as zero or empty. */
export function Unavailable({ what = "this", retryHref }: { what?: string; retryHref?: string }) {
  return (
    <div role="alert" className="staff-state" data-tone="error">
      <p className="staff-unavailable">
        <span>Couldn&apos;t load {what}.</span>
        {retryHref ? (
          <Link href={retryHref} className="staff-link" prefetch={false}>
            <PortalIcon name="refresh" className="size-4" />
            Try again
          </Link>
        ) : null}
      </p>
    </div>
  );
}

/** A list or section that read successfully and holds nothing. */
export function Empty({ children }: { children: ReactNode }) {
  return <p className="staff-state">{children}</p>;
}

export function TableSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="staff-surface p-4" role="status" aria-label="Loading">
      {Array.from({ length: rows }).map((_, index) => (
        <div key={index} className="staff-skeleton my-3 h-9" />
      ))}
    </div>
  );
}

export function FiguresSkeleton({ count = 6 }: { count?: number }) {
  return (
    <div
      className="staff-surface staff-figures"
      data-count={count}
      role="status"
      aria-label="Loading"
    >
      {Array.from({ length: count }).map((_, index) => (
        <div key={index} className="staff-figure">
          <div className="staff-skeleton h-4 w-32" />
          <div className="staff-skeleton mt-3 h-7 w-24" />
        </div>
      ))}
    </div>
  );
}

/** A list page: title, its filters or tabs, then the table. */
export function ListSkeleton({ rows = 6 }: { rows?: number }) {
  return (
    <>
      <div className="staff-skeleton mb-6 h-9 w-48" />
      <div className="staff-skeleton mb-6 h-10 w-full max-w-md" />
      <TableSkeleton rows={rows} />
    </>
  );
}

/** A review screen: crumb, title, evidence beside its facts. */
export function ReviewSkeleton() {
  return (
    <div role="status" aria-label="Loading">
      <div className="staff-skeleton mb-4 h-4 w-20" />
      <div className="staff-skeleton mb-8 h-9 w-full max-w-md" />
      <div className="staff-review">
        <div className="staff-surface staff-skeleton h-96" />
        <div className="staff-surface staff-skeleton h-64" />
      </div>
    </div>
  );
}
