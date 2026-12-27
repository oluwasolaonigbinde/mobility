import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";

export function DriverDataUnavailable({
  title,
  detail,
  retryHref,
}: {
  title: string;
  detail: string;
  retryHref: string;
}) {
  return (
    <Panel className="p-5" role="alert">
      <h2 className="font-display text-lg font-semibold">{title}</h2>
      <p className="text-muted mt-1 text-sm leading-6">{detail}</p>
      <Link href={retryHref} className={buttonClass("ghost", "mt-4")}>
        Try again
      </Link>
    </Panel>
  );
}
