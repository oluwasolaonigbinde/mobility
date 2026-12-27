"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import {
  setLinkPasswordAction,
  type PasswordLinkPurpose,
  type PasswordLinkState,
} from "@/app/reset-password/actions";
import { Button, buttonClass } from "@/components/ui/button";
import { ContactText } from "@/components/ui/contact-text";
import { FormMessage } from "@/components/ui/form-message";
import { PasswordField } from "@/components/ui/password-field";
import { ACCOUNT_SETUP_COPY } from "@/lib/auth/account-setup-rules";
import {
  advertiserInviteLink,
  driverAccountSetupLink,
  passwordResetLink,
  registrationLink,
  useFragmentToken,
} from "@/lib/auth/invite-link";
import { NEW_PASSWORD_HINT, PASSWORD_RESET_COPY } from "@/lib/auth/password-rules";
import { AuthLink, AuthPage } from "./auth-page";

const NEW_RESET_LINK = [{ href: "/forgot-password", label: "Get a new link" }];
/** Whoever the registration link was for starts again. */
const REGISTER_AGAIN = [
  { href: "/register", label: "Register your company again" },
  { href: "/register/fleet", label: "Register your fleet again" },
];

/** What each emailed link is for, and where one that can't be used leads. */
const PURPOSES = {
  reset: {
    link: passwordResetLink,
    title: "Choose a new password",
    incomplete: PASSWORD_RESET_COPY.linkIncomplete,
    whenIncomplete: NEW_RESET_LINK,
    whenDead: NEW_RESET_LINK,
  },
  invite: {
    link: advertiserInviteLink,
    title: "Accept your invite",
    incomplete: "This invite link is incomplete. Ask Terrax Media for a new invite.",
    whenIncomplete: [],
    whenDead: [],
  },
  registration: {
    link: registrationLink,
    title: "Choose your password",
    incomplete: "This link is incomplete. Open it again from your email, or register again.",
    whenIncomplete: REGISTER_AGAIN,
    whenDead: REGISTER_AGAIN,
  },
  driver: {
    link: driverAccountSetupLink,
    title: "Set up your driver account",
    incomplete: ACCOUNT_SETUP_COPY.linkIncomplete,
    whenIncomplete: [],
    whenDead: [{ href: "/login", label: "Sign in" }],
  },
};

const initialState: PasswordLinkState = {};

/** The page behind every emailed password link: the two password fields and nothing else to do. */
export function PasswordLinkPage({ purpose }: { purpose: PasswordLinkPurpose }) {
  const { link, title, incomplete, whenIncomplete, whenDead } = PURPOSES[purpose];
  const token = useFragmentToken(link);
  const [answer, action, pending] = useActionState(
    setLinkPasswordAction.bind(null, purpose),
    initialState,
  );
  // An answer belongs to the link it was sent with: another link opened in this tab starts again.
  const [sent, setSent] = useState<string | null>(null);
  const state = sent === token ? answer : initialState;

  return (
    <AuthPage
      title={title}
      links={
        purpose === "registration" && !state.done ? (
          <AuthLink href="/login" question="Already chose a password?">
            Sign in
          </AuthLink>
        ) : undefined
      }
    >
      {token === null ? (
        <p role="status" className="text-muted text-sm">
          Opening your link…
        </p>
      ) : !token ? (
        <LinkProblem text={incomplete} links={whenIncomplete} />
      ) : state.linkDead ? (
        <LinkProblem text={state.error} links={whenDead} />
      ) : state.done ? (
        <div className="flex flex-col gap-5">
          <FormMessage tone="success">{state.done}</FormMessage>
          <Link href="/login" className={buttonClass("primary", "w-full")}>
            Sign in
          </Link>
        </div>
      ) : (
        <form
          // Another link opened in this tab starts with empty fields.
          key={token}
          action={(formData) => {
            setSent(token);
            action(formData);
          }}
          className="flex flex-col gap-5"
          noValidate
        >
          <input type="hidden" name="token" value={token} />
          <PasswordField
            label="New password"
            hint={NEW_PASSWORD_HINT}
            name="new_password"
            autoComplete="new-password"
            required
            error={state.fieldErrors?.newPassword}
          />
          <PasswordField
            label="Confirm new password"
            name="confirm_password"
            autoComplete="new-password"
            required
            error={state.fieldErrors?.confirmPassword}
          />
          <FormMessage>{state.error}</FormMessage>
          <Button type="submit" disabled={pending} className="w-full">
            {pending ? "Saving…" : "Set password"}
          </Button>
        </form>
      )}
    </AuthPage>
  );
}

/** A link that can't be used: why, and where to go. No fields, as they could not work. */
function LinkProblem({ text, links }: { text?: string; links: { href: string; label: string }[] }) {
  return (
    <>
      <FormMessage>
        <ContactText>{text}</ContactText>
      </FormMessage>
      {links.length ? (
        <div className="mt-3 text-sm">
          {links.map(({ href, label }) => (
            <AuthLink key={href} href={href}>
              {label}
            </AuthLink>
          ))}
        </div>
      ) : null}
    </>
  );
}
