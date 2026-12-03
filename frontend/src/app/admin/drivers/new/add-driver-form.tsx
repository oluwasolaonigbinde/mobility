"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { DialogField, type ActionResult } from "@/components/staff/action-dialog";
import { useToast } from "@/components/staff/toast";
import { addDriverAction } from "../../fleet-actions";

/** Name, email, phone and city: the driver finishes the rest through Apply. */
export function AddDriverForm() {
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const sending = useRef(false);
  const router = useRouter();
  const toast = useToast();
  return (
    <form
      className="grid gap-5"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (sending.current) return;
        const data = new FormData(event.currentTarget);
        sending.current = true;
        start(async () => {
          try {
            let result: ActionResult;
            try {
              result = await addDriverAction(data);
            } catch {
              result = { error: "Couldn't reach the server. Try again." };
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
      <div className="staff-two">
        <DialogField label="Full name">
          <input name="full_name" required maxLength={255} autoComplete="off" />
        </DialogField>
        <DialogField label="Email">
          <input name="email" type="email" required autoComplete="off" />
        </DialogField>
      </div>
      <div className="staff-two">
        <DialogField label="Phone">
          <input name="phone" type="tel" maxLength={32} autoComplete="off" />
        </DialogField>
        <DialogField label="City">
          <input name="service_city" required maxLength={128} />
        </DialogField>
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
        {pending ? "Adding…" : "Add driver"}
      </button>
    </form>
  );
}
