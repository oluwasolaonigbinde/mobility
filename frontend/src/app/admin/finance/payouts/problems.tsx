import Link from "next/link";
import type { ReactNode } from "react";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { DataTable, TableToolbar } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { formatMoney } from "@/lib/format";
import { alertDetail, type AutomaticAlert } from "@/lib/payouts/automatic";
import { Pagination } from "@/components/ui/pagination";
import { type readSourceCounts, sourceCount } from "@/lib/staff/counts";
import { countFigure, waitingFor } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { offsetOf, oneOf } from "@/lib/staff/query";
import { financeAlertWords, type PayoutLine } from "@/lib/staff/payouts";
import { followUpAlertAction } from "../../alert-actions";
import { checkNowAction, moveUnsentAction, retryAction } from "./actions";
import { payoutsHref, type PayoutQuery } from "./query";

const PAGE = 25;

/** The bank's reason when it gave one. */
const returnedWords = (line: PayoutLine) => line.failure_reason ?? "The bank returned it";

/**
 * What Problems lists, one kind at a time, so each count opens exactly its rows:
 * failed payments (the `failed_payments` count) and other problems (`payment_alerts`)
 * make up the tab's count; Still sending is its own view that no count includes.
 */
export const PROBLEM_VIEWS = [
  { value: "failed", label: "Failed payments" },
  { value: "alerts", label: "Other problems" },
  { value: "sending", label: "Still sending" },
] as const;
export type ProblemView = (typeof PROBLEM_VIEWS)[number]["value"];

/** Failed payments first; Other problems when it alone has rows. */
async function openingView(read: ReturnType<typeof readSourceCounts>): Promise<ProblemView> {
  const counts = await read;
  const failed = sourceCount(counts, "failed_payments");
  const alerts = sourceCount(counts, "payment_alerts");
  return failed === 0 && alerts ? "alerts" : "failed";
}

interface ProblemRow {
  key: string;
  at: string | null;
  who: ReactNode;
  what: ReactNode;
  amount?: string | null;
  currency?: string | null;
  action?: ReactNode;
}

const reasonField = (label: string, name: string) => (
  <DialogField label={label}>
    <textarea name={name} required minLength={3} maxLength={500} />
  </DialogField>
);

/**
 * Everything in driver pay that went wrong and is not cleared, one kind per view:
 * payments the bank returned, other payment alerts, and payments still on their way
 * an hour after Pay. Each view pages through its full list.
 */
export async function Problems({
  query,
  counts,
  automatic,
  can,
}: {
  query: PayoutQuery;
  /** The tab counts, read once by the page: they pick the opening view. */
  counts: ReturnType<typeof readSourceCounts>;
  /** The automatic switch, read with the page's header so it is not read twice. */
  automatic:
    | Promise<{ paused: boolean; unsent_count: number } | undefined>
    | { paused: boolean; unsent_count: number }
    | undefined;
  can: { retry: boolean; check: boolean; followUp: boolean };
}) {
  const chosen = oneOf(
    PROBLEM_VIEWS.map((item) => item.value),
    query.show,
  );
  // With no view chosen, open the one that has rows: the tab's count is never met by an
  // empty list.
  const view: ProblemView = chosen ?? (await openingView(counts));
  const offset = offsetOf(query.offset);
  const href = (next: number) =>
    payoutsHref({
      tab: "problems",
      show: view === "failed" ? undefined : view,
      offset: next || undefined,
    });
  const api = createApiClient(await getSessionToken());
  const page =
    view === "alerts"
      ? await api
          .GET("/api/v1/admin/payouts/automatic/alerts", {
            params: {
              query: {
                department: "finance",
                alert_status: "open",
                oldest_first: true,
                limit: PAGE,
                offset,
              },
            },
          })
          .then(({ data }) => data)
          .catch(adminValueFailure)
      : await api
          .GET("/api/v1/admin/payout-lines", {
            params: {
              query: { state: view === "failed" ? "failed" : "stuck", limit: PAGE, offset },
            },
          })
          .then(({ data }) => data)
          .catch(adminValueFailure);
  const now = new Date();
  const driver = (line: PayoutLine) => (
    <Link href={`/admin/drivers/${line.driver_profile_id}`} className="staff-row-link font-medium">
      {line.driver_name}
    </Link>
  );
  const switchState = await automatic;
  const unsentCount = countFigure(switchState?.unsent_count) ?? 0;

  const failedRow = (line: PayoutLine): ProblemRow => ({
    key: `failed:${line.id}`,
    at: line.failed_at,
    who: driver(line),
    what: line.retry_destination ? (
      returnedWords(line)
    ) : (
      <span className="grid">
        <span>{returnedWords(line)}</span>
        <Link href={`/admin/drivers/${line.driver_profile_id}`} className="staff-sub staff-link">
          No checked bank account
        </Link>
      </span>
    ),
    amount: line.amount,
    currency: line.currency,
    action:
      // The server names what Retry would send now; with no amount it refuses, so no button.
      can.retry && line.retry_destination && Number(line.retry_amount) > 0 ? (
        <ActionDialog
          label="Retry"
          variant="secondary"
          className="staff-btn staff-btn-secondary staff-btn-small"
          title={`Send ${formatMoney(line.retry_amount!, line.currency)} to ${line.driver_name} again?`}
          description={
            line.retry_destination === "same" ? "Same bank account." : "New bank account."
          }
          confirmLabel="Retry"
          action={retryAction}
          hidden={{ line_id: line.id }}
        />
      ) : undefined,
  });
  const sendingRow = (line: PayoutLine): ProblemRow => ({
    key: `stuck:${line.id}`,
    at: line.sent_at,
    who: driver(line),
    what: "Still sending",
    amount: line.amount,
    currency: line.currency,
    action:
      can.check && line.check_available ? (
        <ActionDialog
          label="Check now"
          variant="secondary"
          className="staff-btn staff-btn-secondary staff-btn-small"
          title={`Check the payment to ${line.driver_name}?`}
          confirmLabel="Check now"
          action={checkNowAction}
          hidden={{ line_id: line.id }}
        />
      ) : undefined,
  });
  const alertRow = (alert: AutomaticAlert): ProblemRow => {
    const detail = alertDetail(alert);
    return {
      key: `alert:${alert.id}`,
      at: alert.created_at,
      // A refusal in a run of several drivers is one row that names no driver.
      who:
        alert.driver_name ??
        (alert.kind === "submission_blocked" ? "Driver payments" : "Automatic payouts"),
      what: detail ? (
        <span className="grid">
          <span>{financeAlertWords(alert.kind)}</span>
          <span className="staff-sub">{detail}</span>
        </span>
      ) : (
        financeAlertWords(alert.kind)
      ),
      amount: alert.amount,
      currency: alert.currency,
      action: can.followUp ? (
        <ActionDialog
          label="Mark followed up"
          variant="secondary"
          className="staff-btn staff-btn-secondary staff-btn-small"
          title="Mark followed up"
          confirmLabel="Mark followed up"
          action={followUpAlertAction}
          hidden={{ alert_id: alert.id }}
        >
          {reasonField("What was done", "note")}
        </ActionDialog>
      ) : undefined,
    };
  };
  const rows: ProblemRow[] | undefined = !page
    ? undefined
    : view === "alerts"
      ? (page.items as AutomaticAlert[]).map(alertRow)
      : (page.items as PayoutLine[]).map(view === "failed" ? failedRow : sendingRow);
  const words = PROBLEM_VIEWS.find((item) => item.value === view)!;

  return (
    <>
      {unsentCount ? (
        // The automatic run's unsent payments are not part of any count: their own line.
        <p className="staff-note staff-surface mb-4 flex flex-wrap items-center justify-between gap-3">
          <span>
            {unsentCount} {unsentCount === 1 ? "payment wasn't" : "payments weren't"} sent by the
            automatic run.
          </span>
          {!can.followUp ? null : !switchState?.paused ? (
            // The server moves them only while automatic payouts are paused.
            <span className="staff-sub">Pause automatic payouts to move them to To pay.</span>
          ) : (
            <ActionDialog
              label="Move to To pay"
              variant="secondary"
              className="staff-btn staff-btn-secondary staff-btn-small"
              title={`Move ${unsentCount} ${unsentCount === 1 ? "payment" : "payments"} to To pay?`}
              confirmLabel="Move"
              action={moveUnsentAction}
            >
              {reasonField("Reason", "reason")}
            </ActionDialog>
          )}
        </p>
      ) : null}
      <TableToolbar
        label="Filter problems"
        hidden={{ tab: "problems" }}
        autoApply
        filters={[
          {
            name: "show",
            label: "Show",
            value: view,
            options: PROBLEM_VIEWS.map(({ value, label }) => ({ value, label })),
          },
        ]}
      />
      <section className="staff-surface" aria-label="Problems">
        {!rows ? (
          <Unavailable retryHref={href(offset)} />
        ) : (
          <DataTable<ProblemRow>
            caption={words.label}
            rows={rows}
            rowKey={(row) => row.key}
            stack="rows"
            empty={
              <Empty>
                {view === "failed"
                  ? "No failed payments."
                  : view === "alerts"
                    ? "No other problems."
                    : "Nothing is stuck sending."}
              </Empty>
            }
            columns={[
              { key: "who", header: "Driver", cell: (row) => row.who },
              { key: "what", header: "What happened", cell: (row) => row.what },
              {
                key: "since",
                header: "Waiting",
                cell: (row) => {
                  const waiting = waitingFor(row.at, now);
                  return waiting ? (
                    <span className="staff-num">
                      <span className="sm:hidden">Waiting </span>
                      {waiting}
                    </span>
                  ) : (
                    NONE
                  );
                },
              },
              {
                key: "amount",
                header: "Amount",
                align: "end",
                cell: (row) =>
                  row.amount ? (
                    <span className="staff-num">
                      {formatMoney(row.amount, row.currency ?? "NGN")}
                    </span>
                  ) : (
                    NONE
                  ),
              },
              {
                key: "action",
                header: "Action",
                align: "end",
                cell: (row) => row.action ?? null,
              },
            ]}
          />
        )}
      </section>
      {page ? <Pagination total={page.total} limit={PAGE} offset={offset} hrefFor={href} /> : null}
    </>
  );
}
