import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ChangePasswordPage as PasswordPage } from "@/components/auth/change-password-page";
import { getCurrentUser, roleHome } from "@/lib/auth/current-user";

export const metadata: Metadata = { title: "Change password" };

export default async function ChangePasswordPage() {
  const me = await getCurrentUser();
  if (!me) redirect("/login");
  if (me.user.role === "driver") redirect("/driver/change-password");
  return (
    <PasswordPage
      forced={me.user.must_change_password}
      forcedText="Replace the temporary password before continuing."
      back={{ href: roleHome(me.user.role), label: "Back to Cardvert" }}
    />
  );
}
