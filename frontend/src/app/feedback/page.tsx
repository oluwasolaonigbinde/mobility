import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { buttonClass } from "@/components/ui/button";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { Pagination } from "@/components/ui/pagination";
import { Panel } from "@/components/ui/panel";
import { ViewTabs } from "@/components/ui/tabs";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import type { components } from "@/lib/api/schema";
import { formatDateTime } from "@/lib/format";
import { safePagePath } from "./page-label";
import { FeedbackStatusForm } from "./status-form";

export const metadata: Metadata = { title: "Feedback", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const PAGE_SIZE = 10;
type FeedbackItem = components["schemas"]["FeedbackItemRead"];
type FeedbackList = components["schemas"]["FeedbackList"];
type Status = "opened" | "resolved";
type Load = { kind: "list"; data: FeedbackList } | { kind: "off" } | { kind: "error" };

async function load(status: Status, offset: number): Promise<Load> {
  try {
    const { data } = await createApiClient().GET("/api/v1/feedback/review", {
      params: { query: { status, limit: PAGE_SIZE, offset } },
    });
    return data ? { kind: "list", data } : { kind: "error" };
  } catch (error) {
    return error instanceof ApiError && error.status === 404 ? { kind: "off" } : { kind: "error" };
  }
}

const hrefFor = (status: Status, page = 1) =>
  `/feedback?status=${status}${page > 1 ? `&page=${page}` : ""}`;

export default async function FeedbackPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[]; page?: string | string[] }>;
}) {
  const query = await searchParams;
  const status: Status = query.status === "resolved" ? "resolved" : "opened";
  const page = Math.max(1, Math.floor(Number(query.page)) || 1);
  const result = await load(status, (page - 1) * PAGE_SIZE);
  const data = result.kind === "list" ? result.data : undefined;
  // The last note of the last page was just resolved: show the page before it.
  if (data?.total && !data.items.length && page > 1)
    redirect(hrefFor(status, Math.min(page - 1, Math.ceil(data.total / PAGE_SIZE))));

  return (
    <main className="bg-raised flex flex-1 justify-center px-4 py-8 sm:py-12">
      <div className="w-full max-w-3xl">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <h1 className="font-display text-3xl font-semibold">Feedback</h1>
          {data ? (
            <a href="/api/feedback/export" className={buttonClass("ghost")}>
              Export CSV
            </a>
          ) : null}
        </div>
        {result.kind === "off" ? (
          <Panel className="p-6">
            <p className="text-sm">Feedback isn&apos;t switched on for this site.</p>
          </Panel>
        ) : (
          <>
            <ViewTabs
              label="Feedback status"
              items={[
                {
                  href: hrefFor("opened"),
                  label: "Open",
                  active: status === "opened",
                  count: data?.counts.opened,
                },
                {
                  href: hrefFor("resolved"),
                  label: "Resolved",
                  active: status === "resolved",
                  count: data?.counts.resolved,
                },
              ]}
            />
            {data ? (
              <FeedbackItems data={data} status={status} />
            ) : (
              <DataUnavailable
                what="Feedback"
                reason="operational"
                retryHref={hrefFor(status, page)}
              />
            )}
          </>
        )}
      </div>
    </main>
  );
}

function FeedbackItems({ data, status }: { data: FeedbackList; status: Status }) {
  if (!data.items.length)
    return (
      <Panel className="p-6">
        <p className="text-muted text-sm">
          {status === "opened" ? "No open feedback." : "No resolved feedback yet."}
        </p>
      </Panel>
    );
  return (
    <>
      <ul className="grid gap-4">
        {data.items.map((item) => (
          <li key={item.id}>
            <FeedbackCard item={item} />
          </li>
        ))}
      </ul>
      <Pagination
        total={data.total}
        limit={PAGE_SIZE}
        offset={data.offset}
        hrefFor={(offset) => hrefFor(status, Math.floor(offset / PAGE_SIZE) + 1)}
      />
    </>
  );
}

function FeedbackCard({ item }: { item: FeedbackItem }) {
  const path = safePagePath(item.page_path);
  const pinned = item.pin_x !== null && item.pin_y !== null;
  return (
    <Panel className="p-5">
      <h2 className="sr-only">Feedback from {item.name}</h2>
      <p className="text-base break-words whitespace-pre-wrap">{item.message}</p>
      <div className="text-muted mt-2 flex flex-wrap items-center gap-x-4 text-sm">
        <span className="wrap-anywhere">{item.name}</span>
        <span>{formatDateTime(item.created_at)}</span>
        {path ? (
          <Link
            href={path}
            target="_blank"
            rel="noreferrer"
            className="text-amber inline-flex min-h-11 items-center wrap-anywhere underline"
          >
            {path}
          </Link>
        ) : (
          <span className="wrap-anywhere">{item.page_path}</span>
        )}
      </div>
      {item.has_screenshot ? (
        <div className="border-edge relative mt-4 overflow-hidden rounded-lg border">
          {/* eslint-disable-next-line @next/next/no-img-element -- private, token-checked image */}
          <img
            src={`/api/feedback/${item.id}/screenshot`}
            alt={`Screenshot of ${path ?? "the page"}`}
            width={item.screenshot_width ?? undefined}
            height={item.screenshot_height ?? undefined}
            loading="lazy"
            className="block h-auto w-full"
          />
          {pinned ? (
            <span
              aria-hidden="true"
              className="bg-coral absolute size-5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow"
              style={{ left: `${Number(item.pin_x) * 100}%`, top: `${Number(item.pin_y) * 100}%` }}
            />
          ) : null}
        </div>
      ) : null}
      <FeedbackStatusForm id={item.id} resolved={item.status === "resolved"} />
    </Panel>
  );
}
