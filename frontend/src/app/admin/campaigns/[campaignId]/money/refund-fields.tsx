"use client";

import { useState } from "react";
import { DialogField } from "@/components/staff/action-dialog";
import { formatMoney } from "@/lib/format";

export interface RefundPayment {
  receiptId: string;
  /** How the person knows the payment: its date and amount. */
  label: string;
  /** The most the server accepts as a refund from this payment now. */
  due: string;
  /** Already marked as returned to the advertiser, so only the refund is left. */
  reversed: boolean;
}

/**
 * Record refund's own fields: the payment it comes from (a choice only when more than
 * one has refund due) and its amount, prefilled with that payment's due and never above it.
 */
export function RefundFields({ payments }: { payments: RefundPayment[] }) {
  const [chosen, setChosen] = useState(0);
  const [amount, setAmount] = useState(payments[0]?.due ?? "");
  const payment = payments[chosen];
  if (!payment) return null;
  return (
    <>
      <input type="hidden" name="receipt_id" value={payment.receiptId} />
      <input type="hidden" name="reversed" value={payment.reversed ? "1" : "0"} />
      <input type="hidden" name="refund_due" value={payment.due} />
      {payments.length > 1 ? (
        <DialogField label="Payment">
          <select
            value={chosen}
            onChange={(event) => {
              const next = Number(event.target.value);
              setChosen(next);
              setAmount(payments[next]!.due);
            }}
          >
            {payments.map((item, index) => (
              <option key={item.receiptId} value={index}>
                {item.label}
              </option>
            ))}
          </select>
        </DialogField>
      ) : (
        <p className="staff-note">From the {payment.label} payment.</p>
      )}
      <DialogField label="Amount (₦)" hint={`Up to ${formatMoney(payment.due, "NGN")}.`}>
        <input
          name="amount"
          inputMode="decimal"
          required
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
        />
      </DialogField>
    </>
  );
}
