"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { BankPicker } from "./bank-picker";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { FormMessage } from "@/components/ui/form-message";
import { bankDetailsProblem } from "@/lib/apply/application-rules";
import { onboardingResponseJson } from "@/lib/files/onboarding-upload";

type Check = {
  outcome: "resolved" | "unavailable";
  account_name?: string;
  bank_check_receipt: string;
};

/** The checked account in a form that holds `ApplicationBankDetails`. */
export function checkedBankDetails(form: FormData) {
  const text = (name: string) => String(form.get(name) ?? "");
  const details = {
    account_name: text("account_name"),
    account_number: text("account_number"),
    bank_code: text("bank_code"),
    bank_check_receipt: text("bank_check_receipt"),
    account_name_confirmed: form.get("account_name_confirmed") === "true",
  };
  const problem = bankDetailsProblem({
    ...details,
    bank_check_outcome: text("bank_check_outcome"),
  });
  if (problem) throw new Error(problem);
  return details;
}

/** The control a refused bank account needs next, so the form can go to it. */
export function bankField(form: HTMLFormElement): HTMLElement | null {
  const named = (name: string) => form.elements.namedItem(name) as HTMLInputElement | null;
  const next = form.querySelector<HTMLElement>("[data-bank-next]");
  const number = named("account_number");
  if (!named("bank_code")?.value) return next ?? named("bank_code");
  if (!/^\d{10}$/.test(number?.value ?? "")) return number;
  const name = named("account_name");
  return next ?? (name?.type === "text" ? name : number);
}

/** The bank account and its name check: an applicant's by their access token, and with
 * null the signed-in fleet owner's. */
export function ApplicationBankDetails({
  accessToken,
  onChanged,
}: {
  accessToken: string | null;
  /** The account, its check or its confirmation changed. Keep it stable. */
  onChanged: () => void;
}) {
  const [bank, setBank] = useState("");
  const [number, setNumber] = useState("");
  const [check, setCheck] = useState<Check>();
  const [confirmed, setConfirmed] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  const [previousAccessToken, setPreviousAccessToken] = useState(accessToken);
  const generation = useRef(0);
  if (previousAccessToken !== accessToken) {
    setPreviousAccessToken(accessToken);
    setCheck(undefined);
    setConfirmed(false);
    setError(undefined);
    setPending(false);
  }
  function invalidate() {
    generation.current += 1;
    setCheck(undefined);
    setConfirmed(false);
    setError(undefined);
    setPending(false);
  }
  useEffect(() => {
    const current = ++generation.current;
    if (!bank || !/^[0-9]{10}$/.test(number) || accessToken?.trim() === "") return;
    const timer = setTimeout(async () => {
      setPending(true);
      try {
        const account = { bank_code: bank, account_number: number };
        const response = await fetch(
          accessToken === null
            ? "/api/fleet/bank-account/name-check"
            : "/api/apply/onboarding/account-name",
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(
              accessToken === null
                ? account
                : { application_access_token: accessToken.trim(), ...account },
            ),
          },
        );
        const result = await onboardingResponseJson<Check>(response);
        if (generation.current === current) setCheck(result);
      } catch (caught) {
        if (generation.current === current)
          setError(
            caught instanceof Error ? caught.message : "We couldn't check your account. Try again.",
          );
      } finally {
        if (generation.current === current) setPending(false);
      }
    }, 350);
    return () => {
      clearTimeout(timer);
      generation.current += 1;
    };
  }, [bank, number, accessToken, attempt]);
  // The check and its confirmation are no field of the form, so its own change event misses them.
  // Before the next press can be read, so it never clears that press's own message.
  useLayoutEffect(onChanged, [bank, number, check, confirmed, error, onChanged]);
  return (
    <section className="grid gap-5" aria-label="Bank details" data-feedback-private>
      <div className="grid gap-5 sm:grid-cols-2 sm:items-end">
        <BankPicker
          onBank={(code) => {
            invalidate();
            setBank(code);
          }}
        />
        <Field
          label="Account number (10 digits)"
          name="account_number"
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={number}
          onChange={(event) => {
            invalidate();
            setNumber(event.target.value);
          }}
          minLength={10}
          maxLength={10}
          required
        />
      </div>
      {pending ? (
        <p role="status" className="text-muted text-sm">
          Checking account name…
        </p>
      ) : null}
      {check?.outcome === "resolved" ? (
        <div className="grid gap-2 text-sm">
          <p role="status">
            Account name <span className="block font-medium">{check.account_name}</span>
          </p>
          {confirmed ? (
            // As tall as the button it replaces, so nothing below moves.
            <p role="status" className="text-green flex h-11 items-center">
              Confirmed
            </p>
          ) : (
            <Button type="button" variant="ghost" data-bank-next onClick={() => setConfirmed(true)}>
              {accessToken === null ? "This is our account" : "This is me"}
            </Button>
          )}
          <input type="hidden" name="account_name" value={check.account_name ?? ""} />
        </div>
      ) : null}
      {check?.outcome === "unavailable" ? (
        <>
          <p className="text-muted text-sm">
            We can&apos;t check the name right now. Enter it as shown on your bank account.
          </p>
          <Field
            type="text"
            name="account_name"
            label="Name on bank account"
            required
            autoComplete="off"
          />
        </>
      ) : null}
      {error ? (
        <div>
          <FormMessage>{error}</FormMessage>
          <Button
            type="button"
            variant="ghost"
            className="mt-2"
            data-bank-next
            onClick={() => {
              invalidate();
              setAttempt(attempt + 1);
            }}
          >
            Try again
          </Button>
        </div>
      ) : null}
      <input type="hidden" name="bank_check_receipt" value={check?.bank_check_receipt ?? ""} />
      <input type="hidden" name="account_name_confirmed" value={String(confirmed)} />
      <input
        type="hidden"
        name="bank_check_outcome"
        value={check?.outcome ?? (error ? "failed" : "")}
      />
    </section>
  );
}
