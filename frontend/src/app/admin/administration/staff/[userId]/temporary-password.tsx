"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { useToast } from "@/components/staff/toast";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { Field } from "@/components/ui/field";
import { PasswordField } from "@/components/ui/password-field";
import { setTemporaryPasswordAction } from "../../../users/actions";

/** A Super Admin replaces another staff member's password (REQ-365). */
export function TemporaryPassword({ userId, name }: { userId: string; name: string }) {
  const router = useRouter();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [temporary, setTemporary] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string>();
  const [pending, startTransition] = useTransition();
  const trigger = useRef<HTMLButtonElement>(null);

  /** Closing by any route forgets both passwords; an error keeps the pop-up, and them, open. */
  function show(next: boolean) {
    if (!next) {
      setTemporary("");
      setPassword("");
    }
    setOpen(next);
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="staff-btn staff-btn-secondary"
        onClick={() => {
          setError(undefined);
          setOpen(true);
        }}
      >
        Set temporary password
      </button>
      <ConfirmationDialog
        open={open}
        onOpenChange={show}
        tone="primary"
        title={`Set a temporary password for ${name}?`}
        description="They are signed out everywhere and must choose their own password at the next sign-in. Give them this password yourself."
        cancelLabel="Cancel"
        confirmLabel="Set password"
        returnFocusRef={trigger}
        pending={pending}
        error={error}
        onConfirm={() => {
          if (temporary.length < 12) {
            setError("Use a password of at least 12 characters.");
            return;
          }
          if (!password) {
            setError("Enter your password.");
            return;
          }
          startTransition(async () => {
            const result = await setTemporaryPasswordAction({
              userId,
              password: temporary,
              current_password: password,
            });
            if (result.error) {
              setError(result.error);
              return;
            }
            show(false);
            toast(`Temporary password set for ${name}.`);
            router.refresh();
          });
        }}
      >
        <Field
          label="Temporary password"
          name="password"
          type="text"
          autoComplete="off"
          required
          value={temporary}
          onChange={(event) => setTemporary(event.target.value)}
        />
        <PasswordField
          label="Your password"
          name="current_password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(event) => setPassword(event.target.value)}
        />
      </ConfirmationDialog>
    </>
  );
}
