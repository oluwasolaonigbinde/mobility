"use client";

import Link from "next/link";
import { registrationLink, useFragmentToken } from "@/lib/auth/invite-link";
import { PasswordResetForm, REGISTER_AGAIN } from "../../reset-password/reset-form";

export function RegistrationPassword() {
  const token = useFragmentToken(registrationLink);
  if (token === null) return <p role="status">Opening your link…</p>;
  if (!token)
    return (
      <p role="alert">
        This link is incomplete.
        {REGISTER_AGAIN.map(({ href, label }) => (
          <Link key={href} href={href} className="mt-2 block underline">
            {label}
          </Link>
        ))}
      </p>
    );
  return <PasswordResetForm token={token} purpose="registration" />;
}
