"use client";

import { useActionState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { PasswordField } from "@/components/ui/password-field";
import {
  completeAdvertiserInviteAction,
  completePasswordResetAction,
  completeRegistrationAction,
  type PasswordResetCompleteState,
} from "./actions";

const initialState: PasswordResetCompleteState = {};

/** An expired or broken registration link: whoever it was for starts again. */
export const REGISTER_AGAIN = [
  { href: "/register", label: "Register your company again" },
  { href: "/register/fleet", label: "Register your fleet again" },
];

/** What the emailed link is for: its action, its button and where a dead link leads. */
const PURPOSES = {
  reset: {
    action: completePasswordResetAction,
    submit: "Reset password",
    whenDead: [{ href: "/forgot-password", label: "Send a new link" }],
  },
  invite: { action: completeAdvertiserInviteAction, submit: "Set password", whenDead: [] },
  registration: {
    action: completeRegistrationAction,
    submit: "Set password",
    whenDead: [...REGISTER_AGAIN, { href: "/login", label: "Already finished? Sign in" }],
  },
};

export function PasswordResetForm({
  token,
  purpose = "reset",
}: {
  token: string;
  purpose?: keyof typeof PURPOSES;
}) {
  const { action: complete, submit, whenDead } = PURPOSES[purpose];
  const [state, action, pending] = useActionState(complete, initialState);
  if (state.done)
    return (
      <div
        role="status"
        className="border-green/40 bg-green/10 text-green rounded-lg border p-3 text-sm"
      >
        <p>{state.done}</p>
        <Link href="/login" className="mt-2 inline-block underline">
          Continue to sign in
        </Link>
      </div>
    );
  return (
    <form action={action} className="flex flex-col gap-5" noValidate>
      <input type="hidden" name="token" value={token} />
      <PasswordField
        label="New password"
        name="new_password"
        autoComplete="new-password"
        required
      />
      <PasswordField
        label="Confirm new password"
        name="confirm_password"
        autoComplete="new-password"
        required
      />
      {state.error ? (
        <p
          role="alert"
          className="border-coral/40 bg-coral/10 text-coral rounded-lg border p-3 text-sm"
        >
          {state.error}
          {state.requestNewLink
            ? whenDead.map(({ href, label }) => (
                <Link key={href} href={href} className="mt-2 block underline">
                  {label}
                </Link>
              ))
            : null}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="w-full">
        {pending ? "Saving…" : submit}
      </Button>
    </form>
  );
}
