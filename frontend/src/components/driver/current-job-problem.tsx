import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";

/** The server refused to choose between two live jobs (REQ-261), under the page's title. */
export function CurrentJobProblem({
  message,
  onHelp = false,
}: {
  message: string;
  /** Help is where the button leads, so it has none there. */
  onHelp?: boolean;
}) {
  return (
    <Panel className="p-5">
      <p role="alert">{message}</p>
      {onHelp ? null : (
        <Link href="/driver/help" className={buttonClass("primary", "mt-4 w-full")}>
          Contact Terrax Media
        </Link>
      )}
    </Panel>
  );
}
