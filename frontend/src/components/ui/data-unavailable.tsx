import { Panel } from "@/components/ui/panel";
import type { UnavailableReason } from "@/lib/advertiser/page-data";

/** What follows the name of the thing. */
const details: Partial<Record<UnavailableReason, string>> = {
  forbidden: "can't be shown. Your account doesn't have access.",
  missing: "couldn't be found.",
};

/** One line for something that couldn't be read, with "Try again" where that can help. */
export function DataUnavailable({
  what,
  page,
  reason,
  retryHref,
  className,
  plain = false,
}: {
  /** What is missing, as the start of the sentence: "Your invoices". */
  what: string;
  /** The page's heading, when nothing of the page could be read. */
  page?: string;
  reason: UnavailableReason;
  retryHref: string;
  className?: string;
  /** Inside a panel already: no box of its own. */
  plain?: boolean;
}) {
  const detail =
    reason === "insufficient"
      ? "Results appear after more trips are recorded."
      : details[reason] && `${what} ${details[reason]}`;
  const Box = plain ? "div" : Panel;
  const message = (
    <Box className={plain ? className : `p-5 ${className ?? ""}`} role="status">
      <p>
        {detail ?? (
          <>
            {what} couldn&apos;t be loaded.{" "}
            <a href={retryHref} className="text-amber font-medium hover:underline">
              Try again
            </a>
          </>
        )}
      </p>
    </Box>
  );
  if (!page) return message;
  return (
    <div className="grid gap-5">
      <h1 className="font-display text-3xl font-semibold">{page}</h1>
      {message}
    </div>
  );
}
