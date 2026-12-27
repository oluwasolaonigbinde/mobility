"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";
import { UsualAreasField } from "@/components/driver/usual-areas-field";
import { DialogField, type ActionResult } from "@/components/staff/action-dialog";
import { useToast } from "@/components/staff/toast";
import { UNCONFIRMED } from "@/lib/api/form-problem";
import { addDriverAction } from "../../fleet-actions";

/** Name, email, phone and usual areas: the driver finishes the rest through Apply. */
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
      <div className="staff-two">
        <DialogField label="Full name">
          <input name="full_name" required maxLength={255} autoComplete="off" />
        </DialogField>
        <DialogField label="Email">
          <input name="email" type="email" required autoComplete="off" />
        </DialogField>
      </div>
      <DialogField label="Phone">
        <input name="phone" type="tel" maxLength={32} autoComplete="off" />
      </DialogField>
      <UsualAreasField staff />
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
