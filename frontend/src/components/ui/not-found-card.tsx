import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";

/** Every "Page not found": the way into an account and the way to the website, or only the
 * way back to `home` inside a portal that has one. */
export function NotFoundCard({ home }: { home?: string }) {
  return (
    <Panel className="mx-auto w-full max-w-sm p-8 text-center">
      <h1 className="font-display text-2xl font-semibold">Page not found</h1>
      <p className="text-muted mt-3 text-sm">
        This page doesn&apos;t exist, or you don&apos;t have access to it.
      </p>
      {/* Signed in, /login leads to the person's own home page. */}
      <Link href={home ?? "/login"} className={buttonClass("primary", "mt-6 w-full")}>
        {home ? "Home" : "Go to your account"}
      </Link>
      {home ? null : (
        <Link
          href="/"
          className="text-amber mt-2 inline-flex min-h-11 items-center text-sm hover:underline"
        >
          Terrax Media home page
        </Link>
      )}
    </Panel>
  );
}
