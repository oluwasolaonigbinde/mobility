import type { Metadata } from "next";
import { AuthLink, AuthPage } from "@/components/auth/auth-page";
import { PasswordResetRequestForm } from "./request-form";

export const metadata: Metadata = { title: "Reset password", referrer: "no-referrer" };

export default function ForgotPasswordPage() {
  return (
    <AuthPage
      title="Reset your password"
      intro="Enter your email and we’ll send you a link to choose a new password."
      links={<AuthLink href="/login">Back to sign in</AuthLink>}
    >
      <PasswordResetRequestForm />
    </AuthPage>
  );
}
