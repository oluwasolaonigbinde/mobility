import Link from "next/link";

/**
 * The campaign a money row is about, with a line under it only when there is something to
 * add: its company, when the name doesn't already say it, and that it pays for a new design.
 */
export function CampaignCell({
  name,
  href,
  company,
  newDesign,
}: {
  name: string;
  /** Left out where another cell opens the row (an invoice's number). */
  href?: string;
  company?: string;
  newDesign: boolean;
}) {
  return (
    <span className="grid">
      {href ? (
        // Its own line, so only the words themselves are the link.
        <span>
          <Link href={href} className="staff-row-link font-medium">
            {name}
          </Link>
        </span>
      ) : (
        <span>{name}</span>
      )}
      {company || newDesign ? (
        <span className="flex flex-wrap gap-x-3">
          {company ? <span className="staff-sub">{company}</span> : null}
          {newDesign ? <span className="staff-sub">New design</span> : null}
        </span>
      ) : null}
    </span>
  );
}
