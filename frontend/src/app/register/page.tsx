import type { Metadata } from "next";
import Link from "next/link";
import { AuthLink, AuthPage } from "@/components/auth/auth-page";
import { PortalIcon } from "@/components/brand/portal-icon";
import { CTA, ROUTES } from "@/lib/marketing/site";

export const metadata: Metadata = { title: "Register" };

const CHOICES = [
  {
    href: ROUTES.registerCompany,
    label: CTA.register,
    who: "You want to advertise on cars.",
  },
  {
    href: ROUTES.driverApplication,
    label: CTA.driver,
    who: "You want to earn by driving with adverts on your car.",
  },
  {
    href: ROUTES.registerFleet,
    label: CTA.fleet,
    who: "Your company's drivers use the company's cars.",
  },
];

/** Who is registering: each kind has its own form. */
export default function RegisterPage() {
  return (
    <AuthPage
      title="Register with Cardvert"
      links={
        <AuthLink href={ROUTES.signIn} question="Already registered?">
          Sign in
        </AuthLink>
      }
    >
      <ul className="divide-edge -my-6 divide-y">
        {CHOICES.map(({ href, label, who }) => (
          <li key={href}>
            <Link href={href} className="group flex items-center justify-between gap-4 py-5">
              <span>
                <span className="group-hover:text-green block font-semibold">{label}</span>
                <span className="text-muted mt-1 block text-sm">{who}</span>
              </span>
              <PortalIcon name="arrow" className="text-green size-5 shrink-0" />
            </Link>
          </li>
        ))}
      </ul>
    </AuthPage>
  );
}
