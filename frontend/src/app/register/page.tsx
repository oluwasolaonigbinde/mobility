import type { Metadata } from "next";
import { AuthLink, AuthPage } from "@/components/auth/auth-page";
import { RegisterForm } from "./register-form";

export const metadata: Metadata = { title: "Register your company" };

export default function RegisterCompanyPage() {
  return (
    <AuthPage
      title="Register your company"
      intro="We'll email you a link to choose a password. Then you can sign in and plan your first campaign."
      links={
        <>
          <AuthLink href="/login" question="Already registered?">
            Sign in
          </AuthLink>
          <AuthLink href="/register/fleet" question="Do you own a fleet?">
            Register it here
          </AuthLink>
        </>
      }
    >
      <RegisterForm kind="advertiser" />
    </AuthPage>
  );
}
