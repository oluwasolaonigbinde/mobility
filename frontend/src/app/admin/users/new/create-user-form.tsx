"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import { createUserAction, type AdminActionState } from "../actions";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { cx } from "@/lib/cx";
import { DepartmentChoice } from "./department-choice";

const initialState: AdminActionState = {};

const ROLES = [
  { value: "driver", label: "Driver", hint: "Drives, tracks trips, earns" },
  { value: "admin", label: "Terrax staff", hint: "Terrax Media operations" },
] as const;

export function CreateUserForm({ fixedRole }: { fixedRole?: "admin" | "driver" }) {
  const [state, formAction, pending] = useActionState(createUserAction, initialState);
  const [role, setRole] = useState<string>(fixedRole ?? "driver");
  const form = useRef<HTMLFormElement>(null);

  // A refused attempt keeps everything typed except the acting password.
  useEffect(() => {
    if (!state.error) return;
    const proof = form.current?.querySelector<HTMLInputElement>('input[name="current_password"]');
    if (proof) proof.value = "";
  }, [state]);

  return (
    <form
      ref={form}
      className="flex flex-col gap-5"
      noValidate
      onSubmit={(event) => {
        // Submitting by hand stops React resetting every field after the action.
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => formAction(data));
      }}
    >
      {fixedRole ? (
        <input type="hidden" name="role" value={fixedRole} />
      ) : (
        <fieldset>
          <legend className="micro text-muted mb-2">Role</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {ROLES.map((r) => (
              <label
                key={r.value}
                className={cx(
                  "min-w-0 cursor-pointer rounded-lg border p-3.5 transition-colors",
                  role === r.value
                    ? "border-amber/60 bg-amber/10"
                    : "border-edge bg-raised hover:border-edge-strong",
                )}
              >
                <input
                  type="radio"
                  name="role"
                  value={r.value}
                  checked={role === r.value}
                  onChange={() => setRole(r.value)}
                  className="sr-only"
                />
                <span className="block text-sm font-medium">{r.label}</span>
                <span className="micro text-faint mt-0.5 block">{r.hint}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Full name" name="full_name" required placeholder="e.g. Amina Yusuf" />
        <Field label="Phone" name="phone" placeholder="+234 …" autoComplete="off" />
      </div>
      <Field
        label="Email"
        name="email"
        type="email"
        required
        placeholder="them@company.com"
        autoComplete="off"
      />
      <Field
        label="Temporary password"
        name="password"
        type="text"
        required
        placeholder="min 12 characters — share it with them securely"
        autoComplete="off"
        className="font-mono"
      />

      {role === "admin" ? <DepartmentChoice /> : null}

      {role === "admin" ? (
        <Field
          label="Your current password"
          name="current_password"
          type="password"
          required
          autoComplete="current-password"
        />
      ) : null}

      {state.error ? (
        <p
          role="alert"
          className="border-coral/40 bg-coral/10 text-coral rounded-lg border px-3.5 py-2.5 text-sm"
        >
          {state.error}
        </p>
      ) : null}

      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Creating…" : "Create account"}
      </Button>
    </form>
  );
}
