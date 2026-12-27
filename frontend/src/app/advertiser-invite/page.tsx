import type { Metadata } from "next";
import { PasswordLinkPage } from "@/components/auth/password-link-page";

export const metadata: Metadata = { title: "Accept your Cardvert invite", referrer: "no-referrer" };

export default function AdvertiserInvitePage() {
  return <PasswordLinkPage purpose="invite" />;
}
