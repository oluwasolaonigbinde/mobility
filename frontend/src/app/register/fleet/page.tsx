import type { Metadata } from "next";
import { AuthLink, AuthPage } from "@/components/auth/auth-page";
import { RegisterForm } from "../register-form";

export const metadata: Metadata = { title: "Register your fleet" };

export default function RegisterFleetPage() {
  return (
    <AuthPage
      title="Register your fleet"
      intro="For companies whose drivers use the company's cars. We'll email you a link to choose a password. Then you sign in and send your bank details, and once we've checked them you can invite your drivers."
      links={
        <AuthLink href="/login" question="Already registered?">
          Sign in
        </AuthLink>
      }
    >
      <RegisterForm kind="fleet" />
    </AuthPage>
  );
}
