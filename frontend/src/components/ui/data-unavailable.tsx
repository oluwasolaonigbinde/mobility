import { Panel } from "@/components/ui/panel";
import type { UnavailableReason } from "@/lib/advertiser/page-data";

const details: Partial<Record<UnavailableReason, string>> = {
  forbidden: "Your account doesn't have access to this.",
  missing: "This couldn't be found.",
  insufficient: "Results appear after more trips are recorded.",
};

/** One line for something that couldn't be read, with "Try again" where that can help. */
export function DataUnavailable({
  what,
  reason,
  retryHref,
  className,
  plain = false,
}: {
  /** What is missing, as the start of the sentence: "Your invoices". */
  what: string;
  reason: UnavailableReason;
  retryHref: string;
  className?: string;
  /** Inside a panel already: no box of its own. */
  plain?: boolean;
}) {
  const detail = details[reason];
  const Box = plain ? "div" : Panel;
  return (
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
}
