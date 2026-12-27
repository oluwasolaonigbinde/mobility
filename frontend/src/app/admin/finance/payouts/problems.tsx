import Link from "next/link";
import type { ReactNode } from "react";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { ListFoot } from "@/components/staff/list-foot";
import { DataTable } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { ToFleet } from "@/components/staff/to-fleet";
import { AlertTrips, TransferTrips } from "@/components/staff/transfer-trips";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { formatMoney } from "@/lib/format";
import { alertDetail, type AutomaticAlert } from "@/lib/payouts/automatic";
import { countFigure, shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { offsetOf } from "@/lib/staff/query";
import { financeAlertWords, paidTo, returnedNext, type PayoutLine } from "@/lib/staff/payouts";
import { followUpAlertAction } from "../../alert-actions";
import { checkNowAction, moveUnsentAction } from "./actions";
import { payoutsHref, type PayoutQuery } from "./query";

const PAGE = 25;

/** The bank's reason when it gave one. */
const returnedWords = (line: PayoutLine) => line.failure_reason ?? "The bank returned it";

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

/** Each list names its own people column, the day its rows began ("Failed on 3 Dec") and itself. */
type Words = { who: string; day: string; what: string };

/**
 * Everything in driver pay that went wrong and is not cleared, on one page: failed payments
 * (the `failed_payments` count), other problems (`payment_alerts`), then payments still on
 * their way an hour after Pay, which no count holds. A list with nothing in it is left out;
 * each pages on its own.
 */
export async function Problems({
  query,
  automatic,
  can,
}: {
  query: PayoutQuery;
  /** The automatic switch, read with the page's header so it is not read twice. */
  automatic:
    | Promise<{ paused: boolean; unsent_count: number } | undefined>
    | { paused: boolean; unsent_count: number }
    | undefined;
  can: { check: boolean; followUp: boolean };
}) {
  const offsets = {
    failed: offsetOf(query.failed_offset),
    alerts: offsetOf(query.alerts_offset),
    sending: offsetOf(query.sending_offset),
  };
  // Moving one list's page leaves the other where it was.
  const href = (next: Partial<typeof offsets>) => {
    const at = { ...offsets, ...next };
    return payoutsHref({
      tab: "problems",
      failed_offset: at.failed || undefined,
      alerts_offset: at.alerts || undefined,
      sending_offset: at.sending || undefined,
    });
  };
  const api = createApiClient(await getSessionToken());
  const lines = (state: "failed" | "stuck", offset: number) =>
    api
      .GET("/api/v1/admin/payout-lines", { params: { query: { state, limit: PAGE, offset } } })
      .then(({ data }) => data)
      .catch(adminValueFailure);
  const [failed, alerts, stuck] = await Promise.all([
    lines("failed", offsets.failed),
    api
      .GET("/api/v1/admin/payouts/automatic/alerts", {
        params: {
          query: {
            department: "finance",
            alert_status: "open",
            oldest_first: true,
            limit: PAGE,
            offset: offsets.alerts,
          },
        },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    lines("stuck", offsets.sending),
  ]);
  const driver = (line: PayoutLine) => (
    <>
      <Link
        href={`/admin/drivers/${line.driver_profile_id}`}
        className="staff-row-link font-medium"
      >
        {line.driver_name}
      </Link>
      <ToFleet name={line.fleet_name} />
    </>
  );
  const switchState = await automatic;
  const unsentCount = countFigure(switchState?.unsent_count) ?? 0;

  const withTrips = (line: PayoutLine, what?: ReactNode) => (
    <span className="grid gap-1">
      {what ? <span>{what}</span> : null}
      <TransferTrips weeks={line.weeks} currency={line.currency} />
    </span>
  );
  // The bank sent the money back: what is still owed is ordinary pay, sent again from To pay.
  const failedRow = (line: PayoutLine): ProblemRow => ({
    key: `failed:${line.id}`,
    at: line.failed_at,
    who: driver(line),
    what: withTrips(
      line,
      <>
        {returnedWords(line)}
        {line.still_owed ? (
          <span className="staff-sub">
            {/* The amount is in its own column; a different figure here is only for part of it. */}
            {Number(line.still_owed) === Number(line.amount)
              ? "Still owed."
              : `${formatMoney(line.still_owed, line.currency)} is still owed.`}{" "}
            {returnedNext(line)}
          </span>
        ) : null}
      </>,
    ),
    amount: line.amount,
    currency: line.currency,
    action: !line.still_owed ? undefined : line.newer_account === "checking" ? (
      <Link href={payoutsHref({ tab: "bank-checks" })} className="staff-link">
        Bank checks
      </Link>
    ) : (
      <Link href={payoutsHref({ q: line.driver_name })} className="staff-link">
        Find in To pay
      </Link>
    ),
  });
  const sendingRow = (line: PayoutLine): ProblemRow => ({
    key: `stuck:${line.id}`,
    at: line.sent_at,
    who: driver(line),
    what: withTrips(line),
    amount: line.amount,
    currency: line.currency,
    action:
      can.check && line.check_available ? (
        <ActionDialog
          label="Check now"
          variant="secondary"
          className="staff-btn staff-btn-secondary staff-btn-small"
          title={`Check the payment to ${paidTo(line)}?`}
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
      what: (
        <span className="grid">
          {/* The first column already says it is the automatic payouts. */}
          <span>{alert.kind === "run_failed" ? "Didn't finish" : financeAlertWords(alert)}</span>
          <AlertTrips trips={alert.trips} />
          {detail ? <span className="staff-sub">{detail}</span> : null}
        </span>
      ),
      amount: alert.amount,
      currency: alert.currency,
      // The server closes an unpriced trip's alert itself, once its pay is worked out.
      action:
        can.followUp && alert.kind !== "unpriced_trip" ? (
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
  const failedRows = failed ? (failed.items as PayoutLine[]).map(failedRow) : undefined;
  const alertRows = alerts ? (alerts.items as AutomaticAlert[]).map(alertRow) : undefined;
  const stuckRows = stuck ? (stuck.items as PayoutLine[]).map(sendingRow) : undefined;
  const table = (caption: string, rows: ProblemRow[], words: Words) => (
    <DataTable<ProblemRow>
      caption={caption}
      rows={rows}
      rowKey={(row) => row.key}
      stack="rows"
      // Only a page number past the end lists nothing here.
      empty={<Empty>Nothing on this page.</Empty>}
      columns={[
        { key: "who", header: words.who, cell: (row) => row.who },
        { key: "what", header: "What happened", cell: (row) => row.what },
        {
          key: "day",
          header: words.day,
          cell: (row) => {
            const day = shortDay(row.at);
            return day ? (
              <span className="staff-num">
                {/* A phone row has no column names: the day says what it is. */}
                <span className="sm:hidden">{words.day} </span>
                {day}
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
              <span className="staff-num">{formatMoney(row.amount, row.currency ?? "NGN")}</span>
            ) : (
              NONE
            ),
        },
        { key: "action", header: "Action", align: "end", cell: (row) => row.action ?? null },
      ]}
    />
  );
  const list = (
    id: string,
    title: string,
    page: { total: number } | undefined,
    rows: ProblemRow[] | undefined,
    offset: number,
    pageHref: (next: number) => string,
    words: Words,
  ) =>
    page && !page.total ? null : (
      <section aria-labelledby={id} className="grid gap-3">
        <h2 id={id} className="staff-section-title">
          {title}
          {page ? (
            <>
              {" "}
              <span className="staff-title-count">{page.total}</span>
            </>
          ) : null}
        </h2>
        <div className="staff-surface">
          {!rows ? (
            <Unavailable what={words.what} retryHref={pageHref(offset)} />
          ) : (
            table(title, rows, words)
          )}
          {page && rows ? (
            <ListFoot total={page.total} limit={PAGE} offset={offset} hrefFor={pageHref} />
          ) : null}
        </div>
      </section>
    );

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
      <div className="grid gap-8">
        {list(
          "failed-payments",
          "Failed payments",
          failed,
          failedRows,
          offsets.failed,
          (next) => href({ failed: next }),
          { who: "Driver", day: "Failed on", what: "failed payments" },
        )}
        {list(
          "other-problems",
          "Other problems",
          alerts,
          alertRows,
          offsets.alerts,
          (next) => href({ alerts: next }),
          // An alert can be about a whole run, not one driver.
          { who: "About", day: "Raised", what: "other problems" },
        )}
        {list(
          "still-sending",
          "Still sending",
          stuck,
          stuckRows,
          offsets.sending,
          (next) => href({ sending: next }),
          { who: "Driver", day: "Sent", what: "payments still sending" },
        )}
        {!unsentCount && [failed, alerts, stuck].every((page) => page?.total === 0) ? (
          <section className="staff-surface" aria-label="Problems">
            <Empty>No problems.</Empty>
          </section>
        ) : null}
      </div>
    </>
  );
}
