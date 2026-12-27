"use client";

import { useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, buttonClass } from "@/components/ui/button";
import { Done } from "@/components/ui/done";
import { Field, SelectField } from "@/components/ui/field";
import { PageHeader } from "@/components/ui/page-header";
import { Pagination } from "@/components/ui/pagination";
import { Panel } from "@/components/ui/panel";
import { StatusChip } from "@/components/ui/status-chip";
import { formatDateRange } from "@/lib/format";
import { advertiserReportKind } from "@/lib/status/advertiser";
import type { components } from "@/lib/api/schema";

type ReportList = components["schemas"]["CampaignReportList"];
type RequestBody = components["schemas"]["CampaignReportCreate"];
/** `start` and `end` are the campaign's first and last day in Nigeria (YYYY-MM-DD). */
type Campaign = { id: string; name: string; start: string; end: string };

const PAGE_SIZE = 25;
const UNCERTAIN = "Your last request may not have gone through.";

function subscribeToStorage(callback: () => void) {
  window.addEventListener("storage", callback);
  return () => window.removeEventListener("storage", callback);
}

const subscribeToNothing = () => () => {};

async function readReports(url: string): Promise<ReportList> {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error("Reports couldn't be loaded.");
  return response.json() as Promise<ReportList>;
}

/** The day `days` before one, both YYYY-MM-DD. */
const daysBefore = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) - days * 86400000).toISOString().slice(0, 10);

const min = (one: string, other: string) => (one < other ? one : other);

/** The page's title with "Create a report" beside it, the form when asked for, and the reports. */
export function Reports({
  title,
  campaigns,
  noCampaigns,
  today,
  offset,
  campaignId,
  sessionScope,
}: {
  title: string;
  /** The ones a report can be made for. */
  campaigns: Campaign[];
  /** Shown instead of the form while there are none. */
  noCampaigns: string;
  today: string;
  /** Where the list starts, from the address. */
  offset: number;
  /** One campaign's own tab. */
  campaignId?: string;
  sessionScope: string;
}) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const page = campaignId ? `/advertiser/campaigns/${campaignId}/report` : "/advertiser/reports";
  const [selection, setSelection] = useState(campaignId || "all");
  const yesterday = daysBefore(today, 1);
  // The last seven days, within the campaign on its own tab: one day alone is often blank,
  // because a result needs three cars.
  const own = campaignId ? campaigns[0] : undefined;
  const last = own?.end && own.end < yesterday ? own.end : yesterday;
  const week = daysBefore(last, 6);
  const [start, setStart] = useState(own && own.start > week ? min(own.start, last) : week);
  const [end, setEnd] = useState(last);
  const [opened, setOpened] = useState(false);
  const [pendingRequest, setPending] = useState<RequestBody | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const storageKey = `campaign-report-request:${sessionScope}:${campaignId || "all"}`;
  const queryKey = ["campaign-reports", sessionScope, campaignId, offset];
  const url = `/api/advertiser/reports?${new URLSearchParams({
    offset: String(offset),
    ...(campaignId ? { campaign_id: campaignId } : {}),
  })}`;
  const reports = useQuery({
    queryKey,
    queryFn: () => readReports(url),
    refetchInterval: (query) =>
      query.state.data?.items.some((item) => item.status === "queued") ? 3000 : false,
  });

  const saved = useSyncExternalStore(
    subscribeToStorage,
    () => {
      try {
        return sessionStorage.getItem(storageKey);
      } catch {
        return null;
      }
    },
    () => null,
  );
  let restored: RequestBody | null = null;
  if (saved) {
    try {
      const value = JSON.parse(saved) as RequestBody;
      if (value.client_request_id && value.start_date && value.end_date) {
        restored = value;
      }
    } catch {
      /* An unavailable browser store does not block reports. */
    }
  }
  const pending = pendingRequest || restored;
  // Server HTML stays disabled until React hydrates; a date typed earlier would be lost.
  const hydrated = useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );
  const locked = !hydrated || busy;

  async function requestReport() {
    const payload = pending || {
      client_request_id: crypto.randomUUID(),
      start_date: start,
      end_date: end,
      campaign_id: selection === "all" ? null : selection,
    };
    setPending(payload);
    setBusy(true);
    setOpened(true);
    setError("");
    setDone("");
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(payload));
    } catch {
      /* retry uses state */
    }
    try {
      const response = await fetch("/api/advertiser/reports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const answer = (await response.json()) as { error?: { message?: string } };
      const refused = response.status >= 400 && response.status < 500;
      if (!response.ok && !refused) throw new Error("No clear answer");
      setPending(null);
      try {
        sessionStorage.removeItem(storageKey);
      } catch {
        /* optional */
      }
      if (refused) {
        setError(answer.error?.message ?? "Your report wasn't created. Try again.");
        return;
      }
      setDone("Report requested. Its downloads will appear when it is ready.");
      if (offset) router.push(page);
      await queryClient.invalidateQueries({ queryKey: ["campaign-reports", sessionScope] });
    } catch {
      setError(UNCERTAIN);
    } finally {
      setBusy(false);
    }
  }

  const problem = error || (restored && !busy ? UNCERTAIN : "");
  const canCreate = campaigns.length > 0;
  const formOpen =
    canCreate && (opened || Boolean(pending) || (reports.isSuccess && !reports.data.total));
  return (
    <div>
      <PageHeader
        title={title}
        actions={
          canCreate && !formOpen ? (
            <Button onClick={() => setOpened(true)}>Create a report</Button>
          ) : null
        }
      />
      {formOpen ? (
        <Panel className="mb-6 p-5 md:p-6">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void requestReport();
            }}
            className="space-y-4"
          >
            <h2 className="font-display text-xl font-semibold">Create a report</h2>
            <div className="grid gap-4 md:grid-cols-2">
              {campaignId ? null : (
                <div className="min-w-0 md:col-span-2">
                  <SelectField
                    label="Campaign"
                    autoFocus={opened}
                    value={pending ? pending.campaign_id || "all" : selection}
                    disabled={locked || !!pending}
                    onChange={(event) => setSelection(event.target.value)}
                  >
                    <option value="all">All my campaigns</option>
                    {campaigns.map((campaign) => (
                      <option key={campaign.id} value={campaign.id}>
                        {campaign.name}
                      </option>
                    ))}
                  </SelectField>
                </div>
              )}
              <Field
                label="From"
                type="date"
                autoFocus={opened && Boolean(campaignId)}
                required
                value={pending?.start_date || start}
                max={end || yesterday}
                disabled={locked || !!pending}
                onChange={(event) => setStart(event.target.value)}
              />
              <Field
                label="To"
                hint="Up to yesterday"
                type="date"
                required
                value={pending?.end_date || end}
                min={start}
                // Today's figures aren't ready, so the latest day to report on is yesterday (WAT).
                max={yesterday}
                disabled={locked || !!pending}
                onChange={(event) => setEnd(event.target.value)}
              />
            </div>
            {problem ? (
              <p role="alert" className="text-coral text-sm">
                {problem}
              </p>
            ) : null}
            {done ? <Done>{done}</Done> : null}
            <Button type="submit" disabled={locked}>
              {busy ? "Checking…" : pending ? "Check if it went through" : "Create report"}
            </Button>
          </form>
        </Panel>
      ) : null}
      {canCreate ? null : <p className="text-muted mb-6 text-sm">{noCampaigns}</p>}
      <section aria-label="Reports">
        {reports.isPending ? (
          <p role="status" className="text-muted text-sm">
            Loading reports…
          </p>
        ) : reports.isError ? (
          <Panel role="alert" className="p-5">
            <p>
              Reports couldn&apos;t be loaded.{" "}
              <button
                type="button"
                onClick={() => void reports.refetch()}
                className="text-green font-semibold hover:underline"
              >
                Try again
              </button>
            </p>
          </Panel>
        ) : (
          <>
            {reports.data.items.length ? (
              <Panel>
                <ul className="divide-edge/60 divide-y">
                  {reports.data.items.map((report) => (
                    <ReportRow
                      key={report.id}
                      report={report}
                      ownTab={Boolean(campaignId) && report.campaigns.length === 1}
                    />
                  ))}
                </ul>
              </Panel>
            ) : canCreate && !offset ? (
              <p className="text-muted text-sm">No reports yet.</p>
            ) : null}
            <Pagination
              total={reports.data.total}
              limit={PAGE_SIZE}
              offset={offset}
              hrefFor={(to) => (to ? `${page}?offset=${to}` : page)}
            />
          </>
        )}
        {canCreate ? (
          <p className="text-muted mt-4 max-w-3xl text-sm leading-relaxed">
            Views are estimates. To protect drivers&apos; privacy, we only show a result when at
            least three cars drove, and only for finished days. A hidden result is not zero.
          </p>
        ) : null}
      </section>
    </div>
  );
}

const DOWNLOADS = [
  ["pdf", "PDF"],
  ["csv", "Spreadsheet (CSV)"],
] as const;

function ReportRow({
  report,
  ownTab,
}: {
  report: ReportList["items"][number];
  /** The page's title names the campaign already. */
  ownTab: boolean;
}) {
  const kind = advertiserReportKind(report.kind);
  const title = ownTab ? kind : report.campaigns.map((campaign) => campaign.name).join(", ");
  const dates = formatDateRange(report.start_date, report.end_date);
  return (
    <li className="flex flex-col gap-3 p-4 md:flex-row md:items-center md:justify-between md:px-5">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="min-w-0 font-semibold break-words">{title}</h2>
          {report.version > 1 ? <StatusChip>Updated</StatusChip> : null}
        </div>
        <p className="text-muted mt-1 flex flex-wrap gap-x-5 text-sm">
          <span>{dates}</span>
          {ownTab ? null : <span>{kind}</span>}
        </p>
      </div>
      {report.status === "ready" ? (
        <div className="flex shrink-0 flex-wrap gap-3">
          {DOWNLOADS.map(([format, label]) => (
            <a
              key={format}
              className={buttonClass("ghost")}
              aria-label={`${label}, ${title}, ${dates}`}
              href={`/api/advertiser/reports/${report.id}/download?format=${format}&legacy=${report.legacy}`}
            >
              {label}
            </a>
          ))}
        </div>
      ) : (
        <p role="status" className="text-muted text-sm">
          {report.status === "queued" ? "Preparing report…" : report.error}
        </p>
      )}
    </li>
  );
}
