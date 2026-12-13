"use client";

import { startTransition, useActionState, useEffect, useId, useRef } from "react";
import { DialogField } from "@/components/staff/action-dialog";
import { PasswordInput } from "@/components/ui/password-field";
import { createUserAction, type AdminActionState } from "../actions";
import { DepartmentChoice } from "./department-choice";

const initialState: AdminActionState = {};

/** A staff login with a temporary password, its departments and the acting password. */
export function CreateUserForm() {
  const [state, formAction, pending] = useActionState(createUserAction, initialState);
  const form = useRef<HTMLFormElement>(null);
  const proofId = useId();

  // A refused attempt keeps everything typed except the acting password.
  useEffect(() => {
    if (!state.error) return;
    const proof = form.current?.querySelector<HTMLInputElement>('input[name="current_password"]');
    if (proof) proof.value = "";
  }, [state]);

  return (
    <form
      ref={form}
      className="grid gap-5"
      noValidate
      onSubmit={(event) => {
        // Submitting by hand stops React resetting every field after the action.
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => formAction(data));
      }}
    >
      <div className="staff-two">
        <DialogField label="Full name">
          <input name="full_name" required autoComplete="off" />
        </DialogField>
        <DialogField label="Phone">
          <input name="phone" type="tel" autoComplete="off" />
        </DialogField>
      </div>
      <DialogField label="Email">
        <input name="email" type="email" required autoComplete="off" />
      </DialogField>
      <DialogField label="Temporary password">
        <input name="password" type="text" required autoComplete="off" />
      </DialogField>

      <DepartmentChoice />
      {/* Not DialogField: its wrapping label would add the eye button's name to the field's. */}
      <div className="staff-field">
        <label htmlFor={proofId} className="staff-field-label">
          Your current password
        </label>
        <PasswordInput
          id={proofId}
          name="current_password"
          required
          autoComplete="current-password"
        />
      </div>

      {state.error ? (
        <p role="alert" className="staff-dialog-error mt-0">
          {state.error}
        </p>
      ) : null}

      <button
        type="submit"
        disabled={pending}
        className="staff-btn staff-btn-primary justify-self-end"
      >
        {pending ? "Creating…" : "Create account"}
      </button>
    </form>
  );
}
