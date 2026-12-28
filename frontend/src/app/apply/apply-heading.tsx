import type { ReactNode } from "react";

/** The page's heading, which follows where the applicant is. */
export function ApplyHeading({ children }: { children: ReactNode }) {
  return <h1 className="font-display mt-6 text-3xl font-semibold">{children}</h1>;
}
