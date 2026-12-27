import type { Metadata } from "next";
import { AuthPage } from "@/components/auth/auth-page";
import { DriverAccountSetupLink } from "./setup-link";

export const metadata: Metadata = {
  title: "Set up your driver account",
  referrer: "no-referrer",
};

export default function DriverAccountSetupPage() {
  return (
    <AuthPage
      title="Set up your driver account"
      intro="Choose a password to finish setting up your driver account."
    >
      <DriverAccountSetupLink />
    </AuthPage>
  );
}
