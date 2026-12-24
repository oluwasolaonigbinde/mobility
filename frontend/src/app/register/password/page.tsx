import type { Metadata } from "next";
import Link from "next/link";
import { Panel } from "@/components/ui/panel";
import { RegistrationPassword } from "./registration-password";

export const metadata: Metadata = { title: "Choose your password", referrer: "no-referrer" };

export default function RegistrationPasswordPage() {
  return (
    <main className="bg-atmosphere flex flex-1 items-center justify-center p-6">
      <div className="animate-rise w-full max-w-sm">
        <p className="micro text-amber mb-3">Register your company</p>
        <h1 className="font-display text-4xl font-semibold">Choose your password</h1>
        <p className="text-muted mt-3 text-sm">
          This finishes your registration. Then sign in with your email and this password.
        </p>
        <Panel className="mt-8 p-6">
          <RegistrationPassword />
        </Panel>
        <p className="text-muted mt-5 text-center text-sm">
          Already chose a password?{" "}
          <Link href="/login" className="text-amber hover:text-amber-soft transition-colors">
            Sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
