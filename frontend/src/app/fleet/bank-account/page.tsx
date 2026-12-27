import type { Metadata } from "next";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { bankPageText } from "@/lib/fleet/views";
import { readFleet } from "../read-fleet";
import { BankAccountPanel } from "./bank-account-form";

export const metadata: Metadata = { title: "Bank account" };

export default async function FleetBankAccountPage() {
  const read = await readFleet();
  if (!read.available)
    return (
      <DataUnavailable
        page="Bank account"
        what="Your bank account"
        reason={read.reason}
        retryHref="/fleet/bank-account"
      />
    );
  const fleet = read.data;
  return (
    <div className="grid gap-6">
      <h1 className="font-display text-3xl font-semibold">Bank account</h1>
      <BankAccountPanel
        text={bankPageText(fleet)}
        settled={
          !fleet.payment_returned &&
          (fleet.bank_account === "waiting" || fleet.bank_account === "checked")
        }
        withAgreement={!fleet.agreement_accepted}
      />
    </div>
  );
}
