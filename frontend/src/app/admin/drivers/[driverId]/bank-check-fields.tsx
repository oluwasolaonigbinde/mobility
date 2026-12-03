"use client";

import { useState, useTransition } from "react";
import { DialogField } from "@/components/staff/action-dialog";
import { PortalIcon } from "@/components/brand/portal-icon";
import { Facts } from "@/components/staff/review-layout";
import { revealBankAction, type BankShown } from "../actions";

/**
 * The bank check in one place: Show reads the account (the server logs the read), then
 * Finance enters the reference of the test transfer they made to it.
 */
export function BankCheckFields({ versionId }: { versionId: string }) {
  const [shown, setShown] = useState<BankShown>();
  const [pending, start] = useTransition();
  const show = () => start(async () => setShown(await revealBankAction(versionId)));
  const hidden = <span className="text-faint">Hidden</span>;
  const account = shown && "number" in shown ? shown : undefined;
  return (
    <>
      <Facts
        stack
        items={
          shown && "error" in shown
            ? [{ label: "Account", value: <span className="text-coral">{shown.error}</span> }]
            : [
                { label: "Bank", private: true, value: account?.bank ?? hidden },
                { label: "Account name", private: true, value: account?.name ?? hidden },
                {
                  label: "Account number",
                  private: true,
                  value: account ? <span className="staff-secret">{account.number}</span> : hidden,
                },
              ]
        }
      />
      {account ? (
        <DialogField label="Test-transfer reference">
          <input name="verification_reference" required maxLength={512} autoComplete="off" />
        </DialogField>
      ) : (
        <button
          type="button"
          className="staff-btn staff-btn-secondary"
          disabled={pending}
          onClick={show}
        >
          <PortalIcon name="eye" />
          {pending ? "Showing…" : shown ? "Try again" : "Show"}
        </button>
      )}
    </>
  );
}
