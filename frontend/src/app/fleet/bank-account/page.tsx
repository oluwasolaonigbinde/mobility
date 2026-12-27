import type { Metadata } from "next";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { Panel } from "@/components/ui/panel";
import { bankAccountText, PAYMENT_RETURNED_TEXT } from "@/lib/fleet/views";
import { readFleet } from "../read-fleet";
import { BankAccountForm } from "./bank-account-form";

export const metadata: Metadata = { title: "Bank account" };

export default async function FleetBankAccountPage() {
  const read = await readFleet();
  if (!read.available)
    return (
      <DataUnavailable
        what="Your bank account"
        reason={read.reason}
        retryHref="/fleet/bank-account"
      />
    );
  const fleet = read.data;
  const settled =
    !fleet.payment_returned &&
    (fleet.bank_account === "waiting" || fleet.bank_account === "checked");
  const form = <BankAccountForm withAgreement={!fleet.agreement_accepted} />;
  return (
    <div className="grid gap-6">
      <h1 className="font-display text-3xl font-semibold">Bank account</h1>
      <Panel className="p-5 sm:p-6">
        <p role="status">
          {fleet.payment_returned ? PAYMENT_RETURNED_TEXT : bankAccountText(fleet)}
        </p>
        {settled ? (
          // A new account closes this again: the key follows what the server holds.
          <details key={fleet.bank_account} className="mt-5">
            <summary className="text-green cursor-pointer text-sm">Use a different account</summary>
            <p className="text-muted mt-3 text-sm">
              Your transfers wait until we&apos;ve checked the new account.
            </p>
            {form}
          </details>
        ) : (
          form
        )}
      </Panel>
    </div>
  );
}
