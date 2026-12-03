"use client";

import { useState, useTransition } from "react";
import { ActionDialog } from "@/components/staff/action-dialog";
import { checkBankAction } from "../../drivers/actions";
import { BankCheckFields } from "../../drivers/[driverId]/bank-check-fields";
import { bankVersionAction } from "./actions";

/**
 * Check bank details from the list: the account version is read when the dialog opens,
 * so the check is always for the details the driver gave last.
 */
export function BankCheckButton({ driverId, name }: { driverId: string; name: string }) {
  const [versionId, setVersionId] = useState<string>();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <>
      <button
        type="button"
        className="staff-btn staff-btn-secondary staff-btn-small"
        aria-label={`Check bank details for ${name}`}
        disabled={pending}
        onClick={() =>
          start(async () => {
            const found = await bankVersionAction(driverId);
            setError(found.error);
            setVersionId(found.versionId);
          })
        }
      >
        {pending ? "Opening…" : "Check bank details"}
      </button>
      {error ? (
        <p role="alert" className="staff-inline-error">
          {error}
        </p>
      ) : null}
      {versionId ? (
        <ActionDialog
          key={versionId}
          openOnMount
          onClosed={() => setVersionId(undefined)}
          label="Check bank details"
          title={`Check bank details for ${name}`}
          confirmLabel="Mark as checked"
          action={checkBankAction}
          hidden={{ bank_account_version_id: versionId }}
        >
          <BankCheckFields versionId={versionId} />
        </ActionDialog>
      ) : null}
    </>
  );
}
