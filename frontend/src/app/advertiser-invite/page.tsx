import type { Metadata } from "next";
import { AuthPage } from "@/components/auth/auth-page";
import { InvitePassword } from "./invite-password";

export const metadata: Metadata = { title: "Accept your Cardvert invite", referrer: "no-referrer" };

export default function AdvertiserInvitePage() {
  return (
    <AuthPage
      title="Accept your invite"
      intro="Choose a password, then sign in. Your invite works once. If it has expired, ask Terrax Media for a new one."
    >
      <InvitePassword />
    </AuthPage>
  );
}
