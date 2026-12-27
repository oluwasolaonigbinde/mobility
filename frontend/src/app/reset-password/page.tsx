import type { Metadata } from "next";
import { AuthPage } from "@/components/auth/auth-page";
import { ResetPasswordLink } from "./reset-link";

export const metadata: Metadata = { title: "Choose a new password", referrer: "no-referrer" };

export default function ResetPasswordPage() {
  return (
    <AuthPage title="Choose a new password">
      <ResetPasswordLink />
    </AuthPage>
  );
}
