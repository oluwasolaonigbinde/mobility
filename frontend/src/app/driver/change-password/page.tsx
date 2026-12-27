import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ChangePasswordPage } from "@/components/auth/change-password-page";
import { getCurrentUser, roleHome } from "@/lib/auth/current-user";

export const metadata: Metadata = { title: "Change password" };

export default async function DriverChangePasswordPage() {
  const me = await getCurrentUser();
  if (!me) redirect("/login");
  if (me.user.role !== "driver") redirect(roleHome(me.user.role));
  return (
    <ChangePasswordPage
      forced={me.user.must_change_password}
      forcedText="Set your own password before starting a trip."
      back={{ href: "/driver/profile", label: "Back to Profile" }}
    />
  );
}
