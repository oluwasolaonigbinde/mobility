import Link from "next/link";
import { Pagination } from "@/components/ui/pagination";
import { formatDateTime } from "@/lib/format";
import { ACTIVITY_PAGE, type ActivityRow } from "@/lib/staff/activity";
import { reasonWords } from "@/lib/staff/documents";
import { shortDay } from "@/lib/staff/format";
import { adminStatus, knownActivity } from "@/lib/status/admin";
import { Empty, Unavailable } from "./states";

const ACTOR: Record<ActivityRow["actor"]["kind"], string> = {
  staff: "Staff",
  driver: "Driver",
  advertiser: "Advertiser",
  fleet: "Fleet owner",
  // D38: what no person did, Cardvert did (the server names it so; this is the fallback).
  system: "Cardvert",
};

function detail(row: ActivityRow): string | undefined {
  const d = row.details ?? {};
  const parts = [
    d.status_before && d.status_after
      ? `${adminStatus(d.status_before)} to ${adminStatus(d.status_after)}`
      : undefined,
    reasonWords(d.reason_code),
    typeof d.document_count === "number"
      ? `${d.document_count} ${d.document_count === 1 ? "document" : "documents"}`
      : undefined,
    d.valid_until ? `Until ${shortDay(d.valid_until)}` : undefined,
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : undefined;
}

/** A record's activity, newest first. Actions the page has no words for are left out. */
export function ActivityList({
  page,
  offset,
  retryHref,
  hrefFor,
  campaigns = false,
}: {
  page: { items: ActivityRow[]; total: number } | undefined;
  offset: number;
  retryHref: string;
  hrefFor: (offset: number) => string;
  /** Name the campaign each row is about (a company's activity spans its campaigns). */
  campaigns?: boolean;
}) {
  if (!page) return <Unavailable retryHref={retryHref} />;
  const rows = page.items.flatMap((row) => {
    const words = knownActivity(row.action);
    return words ? [{ row, words }] : [];
  });
  if (!rows.length && !offset) return <Empty>No activity yet.</Empty>;
  return (
    <>
      <ol className="staff-history" aria-label="Activity">
        {rows.map(({ row, words }) => {
          const more = detail(row);
          return (
            <li key={row.id}>
              <span className="font-medium">{words}</span>
              {campaigns && row.campaign ? (
                <Link href={`/admin/campaigns/${row.campaign.id}`} className="staff-link">
                  {row.campaign.name}
                </Link>
              ) : null}
              {more ? <span>{more}</span> : null}
              <span className="text-muted text-[0.8125rem]">
                {row.actor.name ?? ACTOR[row.actor.kind] ?? "Cardvert"} ·{" "}
                <time dateTime={row.occurred_at}>{formatDateTime(row.occurred_at)}</time>
              </span>
            </li>
          );
        })}
      </ol>
      <Pagination total={page.total} limit={ACTIVITY_PAGE} offset={offset} hrefFor={hrefFor} />
    </>
  );
}
