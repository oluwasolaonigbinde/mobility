"use client";

import { useState, useTransition } from "react";
import {
  ApplicationBankDetails,
  checkedBankDetails,
} from "@/components/driver/application-bank-details";
import { Button } from "@/components/ui/button";
import { FLEET_AGREEMENT, FLEET_AGREEMENT_VERSION } from "@/lib/fleet/agreement";
import { sendBankAccountAction } from "../actions";

/** The company's account; the first one goes with the agreement, together or not at all. */
export function BankAccountForm({ withAgreement }: { withAgreement: boolean }) {
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState(false);
  const [pending, startTransition] = useTransition();

  function submit(form: FormData) {
    setError(undefined);
    let details;
    try {
      if (withAgreement && form.get("agreement_accepted") !== "on")
        throw new Error("Read and agree to the fleet agreement.");
      details = checkedBankDetails(form);
    } catch (problem) {
      setError((problem as Error).message);
      return;
    }
    const agreement = withAgreement ? { agreement_version: FLEET_AGREEMENT_VERSION } : {};
    startTransition(async () => {
      const result = await sendBankAccountAction({ ...details, ...agreement });
      setError(result.error);
      setSent(!result.error);
    });
  }

  if (sent)
    return (
      <p role="status" className="text-green mt-5">
        Thanks. We&apos;ve got your bank details and we&apos;ll check them.
      </p>
    );
  return (
    <form
      className="mt-5 grid gap-5"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        submit(new FormData(event.currentTarget));
      }}
    >
      <ApplicationBankDetails accessToken={null} />
      {withAgreement ? (
        <section className="border-edge rounded-xl border p-4" aria-label="Fleet agreement">
          <h2 className="font-semibold">Fleet agreement</h2>
          {FLEET_AGREEMENT.map(({ title, text }) => (
            <div key={title} className="mt-4 text-sm">
              <h3 className="font-medium">{title}</h3>
              <p className="text-muted mt-1 leading-relaxed">{text}</p>
            </div>
          ))}
          <label className="mt-4 flex items-center gap-3 text-sm">
            <input type="checkbox" name="agreement_accepted" required className="h-5 w-5" />I agree
          </label>
        </section>
      ) : null}
      {error ? (
        <p role="alert" className="text-coral text-sm">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? "Sending…" : "Send bank details"}
      </Button>
    </form>
  );
}
