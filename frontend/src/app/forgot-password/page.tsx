import type { Metadata } from "next";
import { PasswordResetRequestForm } from "./request-form";

export const metadata: Metadata = { title: "Reset password", referrer: "no-referrer" };

export default function ForgotPasswordPage() {
  return <PasswordResetRequestForm />;
}
