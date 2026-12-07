"use client";

import Link from "next/link";
import { useState } from "react";
import { ActionDialog } from "@/components/staff/action-dialog";
import { Chip } from "@/components/staff/chips";
import { DataTable, type Column } from "@/components/staff/data-table";
import { Empty } from "@/components/staff/states";
import { formatMoney } from "@/lib/format";
import { shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { TOO_MANY_PAYMENTS, payPlan, payReason, type PayRow } from "@/lib/staff/payouts";
import { payAction } from "./actions";

const keyOf = (row: PayRow) => `${row.driver_profile_id}:${row.kind}`;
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
  // Automatic rows only show what tonight's run sends: they share the driver's recovery
  // debt with the To pay row, so they are never chosen or paid here.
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
  const [refused, setRefused] = useState<string>();
  const pay = (list: PayRow[]) => {
    if (payPlan(list).tooMany) return setRefused(TOO_MANY_PAYMENTS);
    setRefused(undefined);
    setPaying({ rows: list, requestId: crypto.randomUUID() });
  };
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
                aria-label="Choose every driver on this page"
                checked={allChosen}
                onChange={() => setSelected(allChosen ? new Set() : new Set(payable.map(keyOf)))}
              />
            ),
            cell: (row: PayRow) =>
              isPayable(row) ? (
                <input
                  type="checkbox"
                  className="staff-tick"
                  aria-label={`Choose ${row.driver_name}`}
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
        <Link
          href={`/admin/drivers/${row.driver_profile_id}`}
          className="staff-row-link font-medium"
        >
          {row.driver_name}
        </Link>
      ),
    },
    {
      // Trip days in the row, not a waiting time: said in the cell too, for phone rows.
      key: "days",
      header: "Trip days",
      cell: (row) => (
        <span className="staff-num">
          {row.day_count} {row.day_count === 1 ? "trip day" : "trip days"}
        </span>
      ),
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
        <Chip tone={row.reason === "new_bank_account" ? "gold" : undefined}>{payReason(row)}</Chip>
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
                  aria-label={`Pay ${row.driver_name}`}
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
      {refused ? (
        <p role="alert" className="staff-inline-error">
          {refused}
        </p>
      ) : null}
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
              onClick={() => {
                setSelected(new Set());
                setRefused(undefined);
              }}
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
            ledger_entry_ids: JSON.stringify(plan.entryIds),
            expected_total: plan.total,
            currency: plan.currency,
            chosen_drivers: String(plan.count),
          }}
          description={
            plan.lines.length || plan.payments || plan.newAccount ? (
              <>
                {plan.lines.length ? (
                  <ul className="staff-pay-lines">
                    {plan.lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                ) : null}
                {plan.payments ? <p>{plan.payments}</p> : null}
                {plan.newAccount ? <p>{plan.newAccount}</p> : null}
              </>
            ) : undefined
          }
        />
      ) : null}
    </>
  );
}
