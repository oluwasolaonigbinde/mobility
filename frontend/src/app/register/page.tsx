import type { Metadata } from "next";
import Link from "next/link";
import { Panel } from "@/components/ui/panel";
import { RegisterForm } from "./register-form";

export const metadata: Metadata = { title: "Register your company" };

export default function RegisterCompanyPage() {
  return (
    <main className="bg-atmosphere flex flex-1 items-center justify-center p-6">
      <div className="animate-rise w-full max-w-md">
        <p className="micro text-amber mb-3">Advertise with Terrax Media</p>
        <h1 className="font-display text-4xl font-semibold">Register your company</h1>
        <p className="text-muted mt-3 text-sm">
          We&apos;ll email you a link to choose a password. Then you can sign in and plan your first
          campaign.
        </p>
        <Panel className="mt-8 p-6">
          <RegisterForm kind="advertiser" />
        </Panel>
        <p className="text-muted mt-5 text-center text-sm">
          Already registered?{" "}
          <Link href="/login" className="text-amber hover:text-amber-soft transition-colors">
            Sign in
          </Link>
        </p>
        <p className="text-muted mt-3 text-center text-sm">
          Do you own a fleet?{" "}
          <Link
            href="/register/fleet"
            className="text-amber hover:text-amber-soft transition-colors"
          >
            Register it here
          </Link>
        </p>
      </div>
    </main>
  );
}
