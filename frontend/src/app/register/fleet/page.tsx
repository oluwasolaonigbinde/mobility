import type { Metadata } from "next";
import { RegisterForm } from "../register-form";

export const metadata: Metadata = { title: "Register your fleet" };

export default function RegisterFleetPage() {
  return (
    <RegisterForm
      kind="fleet"
      title="Register your fleet"
      intro="For companies whose drivers use the company's cars."
    />
  );
}
