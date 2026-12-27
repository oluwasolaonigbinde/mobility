import type { Metadata } from "next";
import { PasswordLinkPage } from "@/components/auth/password-link-page";

export const metadata: Metadata = { title: "Set up your driver account", referrer: "no-referrer" };

export default function DriverAccountSetupPage() {
  return <PasswordLinkPage purpose="driver" />;
}
