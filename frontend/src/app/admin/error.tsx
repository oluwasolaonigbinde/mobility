"use client";

import { PortalIcon } from "@/components/brand/portal-icon";

export default function AdminError({
  retry,
}: {
  error: Error & { digest?: string };
  retry: () => void;
}) {
  return (
    <section role="alert" className="staff-surface staff-state staff-state-page">
      <span className="staff-state-icon" aria-hidden="true">
        <PortalIcon name="alert" className="size-6" />
      </span>
      <h2>This page couldn&apos;t load</h2>
      <button type="button" className="staff-btn staff-btn-secondary" onClick={() => retry()}>
        <PortalIcon name="refresh" />
        Try again
      </button>
    </section>
  );
}
