import type { Metadata } from "next";
import { PasswordLinkPage } from "@/components/auth/password-link-page";

export const metadata: Metadata = { title: "Choose your password", referrer: "no-referrer" };

export default function RegistrationPasswordPage() {
  return <PasswordLinkPage purpose="registration" />;
}
