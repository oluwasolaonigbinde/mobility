import Link from "next/link";
import type { ReactNode } from "react";
import { BrandWordmark } from "@/components/shell/brand-wordmark";
import { Panel } from "@/components/ui/panel";
import { StreetBackdrop } from "./street-backdrop";

/** Every signed-out page: the street map, and the way back to the website above what the page holds. */
export function SignedOutPage({ wide, children }: { wide?: boolean; children: ReactNode }) {
  return (
    <main className="bg-atmosphere relative flex-1 px-6 pt-10 pb-10 sm:pt-20">
      <StreetBackdrop />
      <div className={`animate-rise relative mx-auto w-full ${wide ? "max-w-xl" : "max-w-sm"}`}>
        <Link href="/" className="inline-flex min-h-11 items-center">
          <BrandWordmark />
        </Link>
        {children}
      </div>
    </main>
  );
}

/**
 * Every sign-in, sign-up and password page: the way back to the website, the heading, the form
 * and where else to go. It starts at the top, so an error or a done message never moves the heading.
 */
export function AuthPage({
  title,
  intro,
  links,
  children,
}: {
  title: string;
  /** Only what someone would get wrong without it. */
  intro?: ReactNode;
  /** Under the form: other pages this person may want instead. */
  links?: ReactNode;
  children: ReactNode;
}) {
  return (
    <SignedOutPage>
      <h1 className="font-display mt-6 text-3xl font-semibold">{title}</h1>
      {intro ? <p className="text-muted mt-3 text-sm">{intro}</p> : null}
      <Panel className="mt-6 p-6">{children}</Panel>
      {links ? <div className="text-muted mt-5 text-center text-sm">{links}</div> : null}
    </SignedOutPage>
  );
}

/** The look of a link under the form, for a button that sits beside one. */
export const authLinkClass =
  "text-amber hover:text-amber-soft inline-flex min-h-11 items-center font-medium";

/** One line under the form: a question, if one is needed, and the page that answers it. */
export function AuthLink({
  href,
  question,
  children,
}: {
  href: string;
  question?: string;
  children: ReactNode;
}) {
  return (
    <p>
      {question ? <>{question} </> : null}
      <Link href={href} className={authLinkClass}>
        {children}
      </Link>
    </p>
  );
}
