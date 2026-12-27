import Link from "next/link";
import { formatWhen } from "@/lib/format";
import { ACTIVITY_PAGE, type ActivityRow } from "@/lib/staff/activity";
import { reasonWords } from "@/lib/staff/documents";
import { shortDay } from "@/lib/staff/format";
import { adminStatus, knownActivity } from "@/lib/status/admin";
import { ListFoot } from "./list-foot";
import { Empty, Unavailable } from "./states";

const ACTOR: Record<ActivityRow["actor"]["kind"], string> = {
  staff: "Terrax Media staff",
  driver: "Driver",
  advertiser: "Advertiser",
  fleet: "Fleet owner",
  // D38: what no person did, Cardvert did (the server names it so; this is the fallback).
  system: "Cardvert",
};

/** The two actions whose words don't say how it ended: only these show the status move. */
const SHOWS_MOVE = new Set(["admin.driver_profile.updated", "admin.fraud_flag.resolved"]);

function detail(row: ActivityRow, words: string): string | undefined {
  const d = row.details ?? {};
  const reason = reasonWords(d.reason_code);
  const parts = [
    SHOWS_MOVE.has(row.action) && d.status_before && d.status_after
      ? `${adminStatus(d.status_before)} to ${adminStatus(d.status_after)}`
      : undefined,
    // "Car approval expired" needs no second "Expired".
    reason && words.toLowerCase().includes(reason.toLowerCase()) ? undefined : reason,
    typeof d.document_count === "number"
      ? `${d.document_count} ${d.document_count === 1 ? "document" : "documents"}`
      : undefined,
    d.valid_until ? `Until ${shortDay(d.valid_until)}` : undefined,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : undefined;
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
  if (!page) return <Unavailable what="the activity" retryHref={retryHref} />;
  const rows = page.items.flatMap((row) => {
    const words = knownActivity(row.action);
    return words ? [{ row, words }] : [];
  });
  if (!rows.length && !offset) return <Empty>No activity yet.</Empty>;
  return (
    <>
      <ol className="staff-history" aria-label="Activity">
        {rows.map(({ row, words }) => {
          const more = detail(row, words);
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
                {row.actor.name ?? ACTOR[row.actor.kind] ?? "Cardvert"},{" "}
                <time dateTime={row.occurred_at}>{formatWhen(row.occurred_at)}</time>
              </span>
            </li>
          );
        })}
      </ol>
      <ListFoot total={page.total} limit={ACTIVITY_PAGE} offset={offset} hrefFor={hrefFor} />
    </>
  );
}
