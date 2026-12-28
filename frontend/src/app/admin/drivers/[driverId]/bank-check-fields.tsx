"use client";

import { useState, useTransition } from "react";
import { DialogField, useConfirmWaits } from "@/components/staff/action-dialog";
import { PortalIcon } from "@/components/brand/portal-icon";
import { Facts } from "@/components/staff/review-layout";
import { revealBankAction, type BankShown } from "../actions";

/**
 * The bank check in one place: Show reads the account (the server logs the read), then
 * Finance enters the reference of the test transfer they made to it. Nothing can be marked
 * as checked before the account has been seen.
 */
export function BankCheckFields({ versionId }: { versionId: string }) {
  const [shown, setShown] = useState<BankShown>();
  const [pending, start] = useTransition();
  const show = () => start(async () => setShown(await revealBankAction(versionId)));
  const account = shown && "number" in shown ? shown : undefined;
  const failed = shown && "error" in shown ? shown.error : undefined;
  useConfirmWaits(!account);
  if (account)
    return (
      <>
        <Facts
          stack
          items={[
            { label: "Bank", private: true, value: account.bank },
            { label: "Account name", private: true, value: account.name },
            {
              label: "Account number",
              private: true,
              value: <span className="staff-secret">{account.number}</span>,
            },
          ]}
        />
        <DialogField label="Test-transfer reference">
          <input name="verification_reference" required maxLength={512} autoComplete="off" />
        </DialogField>
      </>
    );
  return (
    <>
      {failed ? (
        <p role="alert" className="staff-inline-error mt-0">
          {failed}
        </p>
      ) : null}
      <button
        type="button"
        className="staff-btn staff-btn-secondary"
        disabled={pending}
        onClick={show}
      >
        <PortalIcon name="eye" />
        {pending ? "Showing…" : failed ? "Try again" : "Show bank details"}
      </button>
    </>
  );
}
