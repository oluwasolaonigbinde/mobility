"use client";

import { useEffect, useId, useState, type ChangeEvent } from "react";
import { Button } from "@/components/ui/button";
import { FormMessage } from "@/components/ui/form-message";
import { filterBanks, onlyBankLeft, type Bank } from "@/lib/driver/document-renewals";

const CONTROL =
  "border-edge bg-raised text-ink placeholder:text-faint h-11 w-full rounded-lg border px-3 text-sm";

/**
 * One question, "Bank": typing narrows the list and chooses the only bank left. A bank the
 * person picked is never replaced; one chosen by itself goes when the text stops matching it.
 */
export function BankPicker({
  disabled,
  onBank,
}: {
  disabled?: boolean;
  onBank?: (code: string) => void;
}) {
  const [banks, setBanks] = useState<Bank[]>([]);
  const [query, setQuery] = useState("");
  const [value, setValue] = useState("");
  const [picked, setPicked] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const id = useId();
  useEffect(() => {
    let current = true;
    fetch("/api/apply/onboarding/banks", { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("Bank list unavailable");
        return response.json() as Promise<Bank[]>;
      })
      .then((result) => {
        if (current) {
          setBanks(result);
          setError(false);
        }
      })
      .catch(() => {
        if (current) setError(true);
      });
    return () => {
      current = false;
    };
  }, [attempt]);
  const filtered = filterBanks(banks, query);
  const selected = banks.find((bank) => bank.code === value);
  function choose(code: string, byHand: boolean) {
    setValue(code);
    setPicked(byHand && Boolean(code));
    onBank?.(code);
  }
  function search(event: ChangeEvent<HTMLInputElement>) {
    const text = event.target.value;
    setQuery(text);
    const code = picked ? value : onlyBankLeft(banks, text);
    // A search that leaves the bank as it was isn't an edit to the form around this.
    if (code === value) event.stopPropagation();
    else choose(code, false);
  }
  return (
    <div className="grid gap-1.5">
      <label htmlFor={id} className="text-ink text-sm font-medium">
        Bank
      </label>
      <div className="grid gap-1">
        <input
          type="search"
          aria-label="Search banks"
          value={query}
          onChange={search}
          disabled={disabled || !banks.length}
          placeholder="Search by name"
          className={CONTROL}
        />
        <select
          id={id}
          name="bank_code"
          value={value}
          required
          disabled={disabled || !banks.length}
          onChange={(event) => choose(event.target.value, true)}
          className={CONTROL}
        >
          <option value="">Choose your bank</option>
          {selected && !filtered.some((bank) => bank.code === value) ? (
            <option value={selected.code}>{selected.name}</option>
          ) : null}
          {filtered.map((bank) => (
            <option key={bank.code} value={bank.code}>
              {bank.name}
            </option>
          ))}
        </select>
      </div>
      {!banks.length && !error ? (
        <p role="status" className="text-muted text-sm">
          Loading banks…
        </p>
      ) : null}
      {banks.length && !filtered.length ? (
        <p role="status" className="text-muted text-sm">
          No banks found. Try another name.
        </p>
      ) : null}
      {error ? (
        <div>
          <FormMessage>We couldn&apos;t load banks.</FormMessage>
          <Button
            type="button"
            variant="ghost"
            className="mt-2"
            data-bank-next
            onClick={() => {
              setError(false);
              setAttempt(attempt + 1);
            }}
          >
            Try again
          </Button>
        </div>
      ) : null}
    </div>
  );
}
