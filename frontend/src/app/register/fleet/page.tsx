import type { Metadata } from "next";
import Link from "next/link";
import { Panel } from "@/components/ui/panel";
import { RegisterForm } from "../register-form";

export const metadata: Metadata = { title: "Register your fleet" };

export default function RegisterFleetPage() {
  return (
    <main className="bg-atmosphere flex flex-1 items-center justify-center p-6">
      <div className="animate-rise w-full max-w-md">
        <p className="micro text-amber mb-3">Earn with your cars</p>
        <h1 className="font-display text-4xl font-semibold">Register your fleet</h1>
        <p className="text-muted mt-3 text-sm">
          For companies whose drivers use the company&apos;s cars. We&apos;ll email you a link to
          choose a password. Then you sign in and send your bank details, and once we&apos;ve
          checked them you can invite your drivers.
        </p>
        <Panel className="mt-8 p-6">
          <RegisterForm kind="fleet" />
        </Panel>
        <p className="text-muted mt-5 text-center text-sm">
          Already registered?{" "}
          <Link href="/login" className="text-amber hover:text-amber-soft transition-colors">
            Sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
