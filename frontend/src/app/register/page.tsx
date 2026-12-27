import type { Metadata } from "next";
import { AuthLink } from "@/components/auth/auth-page";
import { RegisterForm } from "./register-form";

export const metadata: Metadata = { title: "Register your company" };

export default function RegisterCompanyPage() {
  return (
    <RegisterForm
      kind="advertiser"
      title="Register your company"
      intro="For companies that want to advertise."
      otherForm={
        <AuthLink href="/register/fleet" question="Do you own a fleet?">
          Register your fleet
        </AuthLink>
      }
    />
  );
}
