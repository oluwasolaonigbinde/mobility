import type { Metadata } from "next";
import { RegisterForm } from "../register-form";

export const metadata: Metadata = { title: "Register your company" };

export default function RegisterCompanyPage() {
  return (
    <RegisterForm
      kind="advertiser"
      title="Register your company"
      intro="For companies that want to advertise."
    />
  );
}
