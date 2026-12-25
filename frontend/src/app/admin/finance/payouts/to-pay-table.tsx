"use client";

import Link from "next/link";
import { useState } from "react";
import { ActionDialog } from "@/components/staff/action-dialog";
import { Chip } from "@/components/staff/chips";
import { DataTable, type Column } from "@/components/staff/data-table";
import { Empty } from "@/components/staff/states";
import { ToFleet } from "@/components/staff/to-fleet";
import { TransferTrips } from "@/components/staff/transfer-trips";
import { formatMoney } from "@/lib/format";
import { shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { paidTo, payPlan, payReason, type PayRow } from "@/lib/staff/payouts";
import { payAction } from "./actions";
import { payoutsHref } from "./query";

// A payee with no checked account has no id here, but a driver has one row for each fleet.
const keyOf = (row: PayRow) =>
  `${row.driver_profile_id}:${row.payee_id ?? row.fleet_name}:${row.currency}`;
const isPayable = (row: PayRow) => row.kind === "to_pay";

/**
 * The To pay list with its one action. Choosing rows shows a bar with their total; Pay
 * opens one confirmation for exactly those rows, with its own request id, so a repeated
 * click can never pay twice.
 */
export function ToPayTable({
  rows,
  canPay,
  empty,
}: {
  rows: PayRow[];
  canPay: boolean;
  empty: string;
}) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [paying, setPaying] = useState<{ rows: PayRow[]; requestId: string }>();
  // Automatic rows only show what the next run sends, and blocked ones wait for a bank
  // account: neither is ever chosen or paid here.
  const payable = rows.filter(isPayable);
  // Rows that left the list (paid, or no longer payable) drop out of the choice.
  const chosen = payable.filter((row) => selected.has(keyOf(row)));
  const allChosen = payable.length > 0 && chosen.length === payable.length;
  const toggle = (key: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const pay = (list: PayRow[]) => setPaying({ rows: list, requestId: crypto.randomUUID() });
  const plan = paying ? payPlan(paying.rows) : undefined;
  const bar = chosen.length ? payPlan(chosen) : undefined;

  const columns: Column<PayRow>[] = [
    ...(canPay
      ? [
          {
            key: "choose",
            header: "Choose",
            phone: "pick" as const,
            headerContent: (
              <input
                type="checkbox"
                className="staff-tick"
                aria-label="Choose every payment on this page"
                checked={allChosen}
                onChange={() => setSelected(allChosen ? new Set() : new Set(payable.map(keyOf)))}
              />
            ),
            cell: (row: PayRow) =>
              isPayable(row) ? (
                <input
                  type="checkbox"
                  className="staff-tick"
                  aria-label={`Choose ${paidTo(row)}`}
                  checked={selected.has(keyOf(row))}
                  onChange={() => toggle(keyOf(row))}
                />
              ) : null,
          },
        ]
      : []),
    {
      key: "driver",
      phone: "lead",
      header: "Driver",
      cell: (row) => (
        <>
          <Link
            href={`/admin/drivers/${row.driver_profile_id}`}
            className="staff-row-link font-medium"
          >
            {row.driver_name}
          </Link>
          <ToFleet name={row.fleet_name} />
        </>
      ),
    },
    {
      key: "trips",
      header: "Trips",
      cell: (row) => <TransferTrips weeks={row.weeks} currency={row.currency} />,
    },
    {
      key: "since",
      header: "Since",
      cell: (row) => {
        const day = shortDay(row.oldest_at);
        return day ? (
          <span className="staff-num">
            <span className="sm:hidden">Since </span>
            {day}
          </span>
        ) : (
          NONE
        );
      },
    },
    {
      key: "why",
      header: "Why",
      cell: (row) => (
        <>
          <Chip tone={row.reason === "new_bank_account" ? "gold" : undefined}>
            {payReason(row)}
          </Chip>
          {row.reason === "bank_details_checking" ? (
            <Link href={payoutsHref({ tab: "bank-checks" })} className="staff-link staff-sub">
              Bank checks
            </Link>
          ) : null}
        </>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      align: "end",
      cell: (row) => <span className="staff-num">{formatMoney(row.amount, row.currency)}</span>,
    },
    ...(canPay
      ? [
          {
            key: "pay",
            header: "Action",
            align: "end" as const,
            phone: "action" as const,
            cell: (row: PayRow) =>
              isPayable(row) ? (
                <button
                  type="button"
                  className="staff-btn staff-btn-secondary staff-btn-small"
                  aria-label={`Pay ${paidTo(row)}`}
                  onClick={() => pay([row])}
                >
                  Pay
                </button>
              ) : null,
          },
        ]
      : []),
  ];

  return (
    <>
      <DataTable
        caption="Pay waiting for a person"
        rows={rows}
        rowKey={keyOf}
        empty={<Empty>{empty}</Empty>}
        stack="rows"
        columns={columns}
      />
      {canPay && bar ? (
        <div className="staff-actionbar" role="region" aria-label="Chosen pay">
          <p className="staff-actionbar-status staff-num">{bar.summary}</p>
          <div className="staff-actionbar-actions">
            <button
              type="button"
              className="staff-btn staff-btn-secondary"
              onClick={() => setSelected(new Set())}
            >
              Clear
            </button>
            <button
              type="button"
              className="staff-btn staff-btn-primary"
              onClick={() => pay(chosen)}
            >
              Pay
            </button>
          </div>
        </div>
      ) : null}
      {paying && plan ? (
        <ActionDialog
          key={paying.requestId}
          openOnMount
          onClosed={() => setPaying(undefined)}
          label="Pay"
          title={plan.title}
          confirmLabel="Pay"
          action={async (form) => {
            const result = await payAction(form);
            if (!result.error) setSelected(new Set());
            return result;
          }}
          hidden={{
            request_id: paying.requestId,
            rows: JSON.stringify(plan.rows),
            currency: plan.currency,
          }}
          description={
            plan.lines.length || plan.owedBack || plan.newAccount || plan.refusedAccount ? (
              <>
                {plan.lines.length ? (
                  <ul className="staff-pay-lines">
                    {plan.lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                ) : null}
                {plan.owedBack ? <p>{plan.owedBack}</p> : null}
                {plan.newAccount ? <p>{plan.newAccount}</p> : null}
                {plan.refusedAccount ? <p>{plan.refusedAccount}</p> : null}
              </>
            ) : undefined
          }
        />
      ) : null}
    </>
  );
}
