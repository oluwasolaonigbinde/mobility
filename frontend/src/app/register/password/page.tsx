import type { Metadata } from "next";
import { AuthLink, AuthPage } from "@/components/auth/auth-page";
import { RegistrationPassword } from "./registration-password";

export const metadata: Metadata = { title: "Choose your password", referrer: "no-referrer" };

export default function RegistrationPasswordPage() {
  return (
    <AuthPage
      title="Choose your password"
      intro="This finishes your registration. Then sign in with your email and this password."
      links={
        <AuthLink href="/login" question="Already chose a password?">
          Sign in
        </AuthLink>
      }
    >
      <RegistrationPassword />
    </AuthPage>
  );
}
