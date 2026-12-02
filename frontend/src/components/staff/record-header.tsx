import type { ReactNode } from "react";

/** Title, status, one primary action and the record's route line. */
export function RecordHeader({
  title,
  status,
  primary,
  children,
  heading: Heading = "h1",
}: {
  title: string;
  status?: ReactNode;
  primary?: ReactNode;
  children?: ReactNode;
  /** h2 when the page already has its h1 (inside Administration). */
  heading?: "h1" | "h2";
}) {
  return (
    <header className="mb-8">
      <div className="staff-head mb-0">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <Heading className="staff-record-title min-w-0 break-words">{title}</Heading>
          {status}
        </div>
        {primary}
      </div>
      {children ? <div className="mt-6">{children}</div> : null}
    </header>
  );
}
