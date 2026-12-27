import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthLink, AuthPage } from "@/components/auth/auth-page";
import { getCurrentUser, roleHome } from "@/lib/auth/current-user";
import { env } from "@/lib/env";
import { LoginBackdrop } from "./login-backdrop";
import { LoginForm } from "./login-form";
import { demoLoginRoleFromPath } from "./demo-role";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  const me = await getCurrentUser();
  if (me) {
    redirect(roleHome(me.user.role));
  }
  const config = env();
  const from = (await searchParams).from;
  const role = demoLoginRoleFromPath(from);
  const demoLoginRole = config.DEMO_LOGIN_ENABLED ? role : undefined;

  return (
    <AuthPage
      title="Sign in"
      intro="Welcome to Cardvert"
      backdrop={<LoginBackdrop />}
      links={
        <>
          <AuthLink href="/apply" question="Want to drive with us?">
            Start an application →
          </AuthLink>
          <AuthLink href="/register" question="Want to advertise with us?">
            Register your company →
          </AuthLink>
          <AuthLink href="/register/fleet" question="Do you own a fleet?">
            Register it →
          </AuthLink>
        </>
      }
    >
      <LoginForm demoLoginRole={demoLoginRole} from={typeof from === "string" ? from : undefined} />
    </AuthPage>
  );
}
