import type { Metadata } from "next";
import Link from "next/link";
import { Chip } from "@/components/staff/chips";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { ListFoot } from "@/components/staff/list-foot";
import { Empty, Unavailable } from "@/components/staff/states";
import { readSourceCounts, sourceCount } from "@/lib/staff/counts";
import { shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { readFirst } from "@/lib/staff/read-first";
import { sumSources } from "@/lib/staff/workspaces";
import { complianceAccess } from "./access";
import {
  REVIEW_KINDS,
  isReviewKind,
  readReviews,
  type ReviewKind,
  type ReviewPage,
  type ReviewRow,
} from "./queue";

export const metadata: Metadata = { title: "Reviews" };

const PAGE = 25;
const KIND_WORD: Record<ReviewKind, string> = {
  drivers: "Driver",
  cars: "Car",
  artwork: "Artwork",
  installations: "Installation",
  trips: "Trip",
};

/** A Type choice with its waiting count, when the count is known. */
const counted = (label: string, count: number | undefined) =>
  count === undefined ? label : `${label} (${count})`;

/** Every queue merged oldest first: each is read far enough to fill this page exactly. */
async function readAll(offset: number): Promise<ReviewPage | undefined> {
  const reads = await Promise.all(
    REVIEW_KINDS.map((kind) =>
      readFirst((limit, from) => readReviews(kind.id, limit, from), offset + PAGE),
    ),
  );
  if (reads.some((read) => !read)) return undefined;
  const total = reads.reduce((sum, read) => sum + read!.total, 0);
  const items = reads
    .flatMap((read) => read!.items)
    .sort((a, b) => Date.parse(a.order) - Date.parse(b.order) || a.id.localeCompare(b.id))
    .slice(offset, offset + PAGE);
  return { items, total };
}

const isLate = (row: ReviewRow, now: Date) =>
  row.due !== undefined && Date.parse(row.due) < now.getTime();
const LATE = <Chip tone="red">Late</Chip>;

export default async function ReviewsPage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; offset?: string; late?: string }>;
}) {
  const { refusal } = await complianceAccess();
  if (refusal) return refusal;
  const params = await searchParams;
  const kind = isReviewKind(params.kind) ? params.kind : undefined;
  // Trips past the seven-day review: the Overview's late count opens this, applied by the
  // server before paging so its total equals that count.
  const late = kind === "trips" && params.late === "1";
  const offset = Math.max(0, Math.floor(Number(params.offset) || 0));
  const [counts, rows] = await Promise.all([
    readSourceCounts(),
    kind ? readReviews(kind, PAGE, offset, late) : readAll(offset),
  ]);
  const now = new Date();
  const href = (next: { kind?: ReviewKind; offset?: number; late?: boolean }) => {
    const query = new URLSearchParams();
    if (next.kind) query.set("kind", next.kind);
    if (next.late) query.set("late", "1");
    if (next.offset) query.set("offset", String(next.offset));
    return query.size ? `/admin/compliance?${query}` : "/admin/compliance";
  };
  const selected = REVIEW_KINDS.find((item) => item.id === kind);
  // In a list of drivers alone an application is the normal case, so only a renewal is said.
  const whatOf = (row: ReviewRow) =>
    kind === "drivers" && row.what === "Application" ? "" : row.what;
  const details = rows?.items.some((row) => whatOf(row) || row.more);

  return (
    <>
      <div className="staff-skyline" aria-hidden="true" />
      <header className="staff-head">
        <h1>Reviews</h1>
      </header>
      <TableToolbar
        label="Filter reviews"
        autoApply
        filters={[
          {
            name: "kind",
            label: "Type",
            value: kind ?? "",
            options: [
              {
                value: "",
                label: counted(
                  "All",
                  sumSources(
                    counts,
                    REVIEW_KINDS.map((item) => item.source),
                  ),
                ),
              },
              ...REVIEW_KINDS.map((item) => ({
                value: item.id,
                label: counted(item.label, sourceCount(counts, item.source)),
              })),
            ],
          },
          ...(kind === "trips"
            ? [
                {
                  name: "late",
                  label: "Review by",
                  value: late ? "1" : "",
                  options: [
                    { value: "", label: "Any day" },
                    { value: "1", label: "Late" },
                  ],
                },
              ]
            : []),
        ]}
      />
      <section className="staff-surface" aria-label={selected?.label ?? "All reviews"}>
        {!rows ? (
          <Unavailable what="reviews" retryHref={href({ kind, offset, late })} />
        ) : (
          <DataTable<ReviewRow>
            caption={selected ? `${selected.label} waiting for review` : "Everything waiting"}
            rows={rows.items}
            rowKey={(row) => `${row.kind}:${row.id}`}
            stack="rows"
            empty={<Empty>{late ? "No late trips." : "Nothing waiting."}</Empty>}
            columns={[
              {
                key: "name",
                header: "Name",
                cell: (row) => (
                  <Link href={row.href} className="staff-row-link">
                    {row.name}
                  </Link>
                ),
              },
              // One kind chosen: the filter says it.
              ...(selected
                ? []
                : [
                    {
                      key: "type",
                      header: "Type",
                      // On a phone it leads the details: "Car, Toyota Corolla".
                      cell: (row: ReviewRow) => (
                        <span className="max-sm:hidden">{KIND_WORD[row.kind]}</span>
                      ),
                    },
                  ]),
              ...(details
                ? [
                    {
                      key: "details",
                      header: "Details",
                      cell: (row: ReviewRow) => {
                        const what = whatOf(row);
                        const word = selected ? undefined : KIND_WORD[row.kind];
                        return (
                          <>
                            {word ? (
                              <span className="sm:hidden">{what ? `${word}, ` : word}</span>
                            ) : null}
                            {what || <span className="max-sm:hidden">{NONE}</span>}
                          </>
                        );
                      },
                      notes: (row: ReviewRow) => [row.more],
                    },
                  ]
                : []),
              {
                key: "received",
                header: "Received",
                phone: "amount",
                cell: (row) => {
                  const received = shortDay(row.at);
                  return (
                    <span className="max-sm:text-muted flex flex-wrap items-center gap-x-2 gap-y-1 max-sm:flex-col max-sm:items-end max-sm:text-sm max-sm:font-normal">
                      {received ? (
                        <span className="staff-num">
                          {/* A phone row has no column names: the day says what it is. */}
                          <span className="sm:hidden">Received </span>
                          {received}
                        </span>
                      ) : (
                        NONE
                      )}
                      {/* The Trips list says it in its own column. */}
                      {!selected && isLate(row, now) ? LATE : null}
                    </span>
                  );
                },
              },
              // Only trips have a day to be reviewed by (the seven-day review).
              ...(kind === "trips"
                ? [
                    {
                      key: "due",
                      header: "Review by",
                      cell: (row: ReviewRow) => {
                        const due = shortDay(row.due);
                        return due ? (
                          <span className="inline-flex flex-wrap items-center gap-2">
                            <span className="staff-num">
                              <span className="sm:hidden">Review by </span>
                              {due}
                            </span>
                            {isLate(row, now) ? LATE : null}
                          </span>
                        ) : null;
                      },
                    },
                  ]
                : []),
            ]}
          />
        )}
        {rows ? (
          <ListFoot
            total={rows.total}
            limit={PAGE}
            offset={offset}
            hrefFor={(next) => href({ kind, offset: next, late })}
          />
        ) : null}
      </section>
    </>
  );
}
