"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { DialogField, fieldProblem, type ActionResult } from "@/components/staff/action-dialog";
import { useToast } from "@/components/staff/toast";
import { PasswordInput } from "@/components/ui/password-field";
import { UNCONFIRMED } from "@/lib/api/form-problem";
import { createUserAction } from "../actions";
import { DepartmentChoice } from "./department-choice";

/** A staff login with a temporary password, its departments and the acting password. */
export function CreateUserForm() {
  const [error, setError] = useState<string>();
  /** A field left out or too short: said under it, where the page moves to. */
  const [missing, setMissing] = useState<{ name: string; message: string }>();
  const [pending, start] = useTransition();
  const sending = useRef(false);
  const proofId = useId();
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
        const problem = firstProblem(form, data);
        setMissing(problem);
        if (problem) return setError(undefined);
        sending.current = true;
        start(async () => {
          try {
            let result: ActionResult;
            try {
              result = await createUserAction(data);
            } catch {
              result = { error: UNCONFIRMED };
            }
            if (result.error) {
              setError(result.error);
              // Everything typed stays except the acting password.
              const proof = control(form, "current_password");
              if (proof) proof.value = "";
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
        <DialogField label="Phone (optional)">
          <input name="phone" type="tel" maxLength={32} autoComplete="off" />
        </DialogField>
      </div>
      <DialogField
        label="Temporary password"
        hint="At least 12 characters. Give it to them yourself; no email is sent."
        error={of("password")}
      >
        <input name="password" type="text" required autoComplete="off" />
      </DialogField>

      <DepartmentChoice error={of("staff_departments")} />
      {/* Not DialogField: its wrapping label would add the eye button's name to the field's. */}
      <div className="staff-field">
        <label htmlFor={proofId} className="staff-field-label">
          Your password
        </label>
        <PasswordInput
          id={proofId}
          name="current_password"
          required
          autoComplete="current-password"
        />
        {of("current_password") ? (
          <span role="alert" className="staff-inline-error mt-0">
            {of("current_password")}
          </span>
        ) : null}
      </div>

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
        {pending ? "Adding…" : "Add staff"}
      </button>
    </form>
  );
}

const control = (form: HTMLFormElement, name: string) =>
  form.querySelector<HTMLInputElement>(`[name="${name}"]`);

/** The first field to put right, in the order the form shows them. */
function firstProblem(form: HTMLFormElement, data: FormData) {
  const left = fieldProblem(form);
  if (left && left.name !== "current_password") return left;
  const problem =
    String(data.get("password")).length < 12
      ? { name: "password", message: "Use a password of at least 12 characters." }
      : // Tick boxes can't be required one by one: at least one of them has to be ticked.
        data.has("staff_departments")
        ? left
        : { name: "staff_departments", message: "Choose at least one department." };
  if (problem && problem !== left) {
    control(form, "current_password")?.removeAttribute("aria-invalid");
    const field = control(form, problem.name);
    field?.setAttribute("aria-invalid", "true");
    field?.focus();
  }
  return problem;
}
