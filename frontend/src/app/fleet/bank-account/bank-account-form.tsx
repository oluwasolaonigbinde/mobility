"use client";

import { useCallback, useState, useTransition } from "react";
import {
  ApplicationBankDetails,
  bankField,
  checkedBankDetails,
} from "@/components/driver/application-bank-details";
import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form-message";
import { Panel } from "@/components/ui/panel";
import { problemAfterChange } from "@/lib/apply/application-rules";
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

/** The part of the form a message belongs to; `send` is the answer to sending it all. */
type Problem = { part: "bank" | "agreement" | "send"; message: string };

/** The company's account; the first one goes with the agreement, together or not at all. */
function BankAccountForm({
  withAgreement,
  onSent,
}: {
  withAgreement: boolean;
  onSent: () => void;
}) {
  const [problem, setProblem] = useState<Problem>();
  const [pending, startTransition] = useTransition();
  const clear = useCallback(
    (part: Problem["part"]) => setProblem((current) => problemAfterChange(current, part)),
    [],
  );
  const bankChanged = useCallback(() => clear("bank"), [clear]);

  function submit(formElement: HTMLFormElement) {
    const form = new FormData(formElement);
    // Checked from the top down; the first thing wrong says so beside itself and takes the focus.
    const refuse = (part: Problem["part"], message: string, field: HTMLElement | null) => {
      setProblem({ part, message });
      field?.focus();
    };
    setProblem(undefined);
    let details;
    try {
      details = checkedBankDetails(form);
    } catch (caught) {
      return refuse("bank", (caught as Error).message, bankField(formElement));
    }
    if (withAgreement && form.get("agreement_accepted") !== "on")
      return refuse(
        "agreement",
        "Read and agree to the fleet agreement.",
        formElement.elements.namedItem("agreement_accepted") as HTMLInputElement,
      );
    const agreement = withAgreement ? { agreement_version: FLEET_AGREEMENT_VERSION } : {};
    startTransition(async () => {
      const result = await sendBankAccountAction({ ...details, ...agreement });
      if (result.error) setProblem({ part: "send", message: result.error });
      else onSent();
    });
  }

  const said = (part: Problem["part"]) =>
    problem?.part === part ? <FormMessage>{problem.message}</FormMessage> : null;
  return (
    <form
      className="mt-5"
      noValidate
      onChange={(event) => clear(event.target.name === "agreement_accepted" ? "agreement" : "bank")}
      onSubmit={(event) => {
        event.preventDefault();
        submit(event.currentTarget);
      }}
    >
      {/* Closed while sending, so an answer never lands on details typed after it. */}
      <fieldset disabled={pending} className="grid min-w-0 gap-5">
        <ApplicationBankDetails accessToken={null} onChanged={bankChanged} />
        {said("bank")}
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
              <input type="checkbox" name="agreement_accepted" required className="h-5 w-5" />I
              agree
            </label>
          </section>
        ) : null}
        {said("agreement")}
        {said("send")}
        <Button type="submit">{pending ? "Sending…" : "Send bank details"}</Button>
      </fieldset>
    </form>
  );
}
