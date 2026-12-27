"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { UsualAreasField } from "@/components/driver/usual-areas-field";
import { DialogField, fieldProblem, type ActionResult } from "@/components/staff/action-dialog";
import { useToast } from "@/components/staff/toast";
import { UNCONFIRMED } from "@/lib/api/form-problem";
import { addDriverAction } from "../../fleet-actions";

/** Name, email, phone and usual areas: the driver finishes the rest through Apply. */
export function AddDriverForm() {
  const [error, setError] = useState<string>();
  /** A field left out: said under it, where the page moves to. */
  const [missing, setMissing] = useState<{ name: string; message: string }>();
  const [pending, start] = useTransition();
  const sending = useRef(false);
  const router = useRouter();
  const toast = useToast();
  const of = (name: string) => (missing?.name === name ? missing.message : undefined);
  return (
    <form
      className="grid gap-5"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (sending.current) return;
        const form = event.currentTarget;
        const data = new FormData(form);
        const problem = fieldProblem(form) ?? noArea(form, data);
        setMissing(problem);
        if (problem) return setError(undefined);
        sending.current = true;
        start(async () => {
          try {
            let result: ActionResult;
            try {
              result = await addDriverAction(data);
            } catch {
              result = { error: UNCONFIRMED };
            }
            if (result.error) {
              setError(result.error);
              return;
            }
            setError(undefined);
            if (result.done) toast(result.done);
            if (result.next) router.push(result.next);
          } finally {
            sending.current = false;
          }
        });
      }}
    >
      <DialogField label="Full name" error={of("full_name")}>
        <input name="full_name" required maxLength={255} autoComplete="off" />
      </DialogField>
      <div className="staff-two">
        <DialogField label="Email" error={of("email")}>
          <input name="email" type="email" required autoComplete="off" />
        </DialogField>
        <DialogField label="Phone (optional)" error={of("phone")}>
          <input name="phone" type="tel" maxLength={32} autoComplete="off" />
        </DialogField>
      </div>
      <UsualAreasField staff error={of("usual_areas")} />
      {error ? (
        <p role="alert" className="staff-dialog-error mt-0">
          {error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={pending}
        className="staff-btn staff-btn-primary justify-self-end"
      >
        {pending ? "Adding…" : "Add driver"}
      </button>
    </form>
  );
}

/** Tick boxes can't be required one by one: at least one of them has to be ticked. */
function noArea(form: HTMLFormElement, data: FormData) {
  if (data.has("usual_areas")) return undefined;
  form.querySelector<HTMLInputElement>('[name="usual_areas"]')?.focus();
  return { name: "usual_areas", message: "Choose at least one area." };
}
