import { ChangePasswordForm } from "@/components/auth/change-password-form";
import { SessionLogoutButton } from "@/components/driver/logout-button";
import { AuthLink, AuthPage, authLinkClass } from "./auth-page";

/** Changing your own password, on a page of its own. */
export function ChangePasswordPage({
  forced,
  forcedText,
  back,
}: {
  /** They can't go on until it is changed, so there is no way back. */
  forced: boolean;
  forcedText: string;
  back: { href: string; label: string };
}) {
  return (
    <AuthPage
      title="Change password"
      intro={forced ? forcedText : undefined}
      links={
        <>
          {forced ? null : <AuthLink href={back.href}>{back.label}</AuthLink>}
          <SessionLogoutButton label="Sign out" className={authLinkClass} />
        </>
      }
    >
      <ChangePasswordForm forced={forced} />
    </AuthPage>
  );
}
