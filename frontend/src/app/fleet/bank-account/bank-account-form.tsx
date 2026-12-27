"use client";

import { useState, useTransition } from "react";
import {
  ApplicationBankDetails,
  checkedBankDetails,
} from "@/components/driver/application-bank-details";
import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form-message";
import { Panel } from "@/components/ui/panel";
import { FLEET_AGREEMENT, FLEET_AGREEMENT_VERSION } from "@/lib/fleet/agreement";
import { sendBankAccountAction } from "../actions";

/** Where the account stands and the form. Once an account is sent, one line replaces both. */
export function BankAccountPanel({
  text,
  settled,
  withAgreement,
}: {
  text: string;
  /** An account is already sent or checked: a new one is a choice, not the next step. */
  settled: boolean;
  withAgreement: boolean;
}) {
  const [sent, setSent] = useState(false);
  if (sent)
    return (
      <Panel className="p-5 sm:p-6">
        <p role="status">Thanks. We&apos;re checking your bank account.</p>
      </Panel>
    );
  const form = <BankAccountForm withAgreement={withAgreement} onSent={() => setSent(true)} />;
  return (
    <Panel className="p-5 sm:p-6">
      <p role="status">{text}</p>
      {settled ? (
        <details className="mt-3">
          <summary className="text-green min-h-11 cursor-pointer py-3 text-sm">
            Use a different account
          </summary>
          <p className="text-muted mt-1 text-sm">
            Your transfers wait until we&apos;ve checked the new account.
          </p>
          {form}
        </details>
      ) : (
        form
      )}
    </Panel>
  );
}

/** The company's account; the first one goes with the agreement, together or not at all. */
function BankAccountForm({
  withAgreement,
  onSent,
}: {
  withAgreement: boolean;
  onSent: () => void;
}) {
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();

  function submit(form: FormData) {
    setError(undefined);
    let details;
    try {
      details = checkedBankDetails(form);
      if (withAgreement && form.get("agreement_accepted") !== "on")
        throw new Error("Read and agree to the fleet agreement.");
    } catch (problem) {
      setError((problem as Error).message);
      return;
    }
    const agreement = withAgreement ? { agreement_version: FLEET_AGREEMENT_VERSION } : {};
    startTransition(async () => {
      const result = await sendBankAccountAction({ ...details, ...agreement });
      if (result.error) setError(result.error);
      else onSent();
    });
  }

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
        <section className="border-edge border-t pt-5 text-sm" aria-label="Fleet agreement">
          <h2 className="text-base font-semibold">Fleet agreement</h2>
          {FLEET_AGREEMENT.map(({ title, text }) => (
            <div key={title} className="mt-4">
              <h3 className="font-medium">{title}</h3>
              <p className="mt-1 leading-relaxed">{text}</p>
            </div>
          ))}
          <label className="mt-3 flex min-h-11 items-center gap-3">
            <input type="checkbox" name="agreement_accepted" required className="h-5 w-5" />I agree
          </label>
        </section>
      ) : null}
      <FormMessage>{error}</FormMessage>
      <Button type="submit" disabled={pending}>
        {pending ? "Sending…" : "Send bank details"}
      </Button>
    </form>
  );
}
