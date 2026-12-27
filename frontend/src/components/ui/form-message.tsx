import type { ReactNode } from "react";
import { cx } from "@/lib/cx";

/** What a form answers, under its fields: plain red or green words, no box. Nothing when empty. */
export function FormMessage({
  tone = "error",
  className,
  children,
}: {
  tone?: "error" | "success";
  className?: string;
  children?: ReactNode;
}) {
  if (!children) return null;
  return (
    <p
      role={tone === "error" ? "alert" : "status"}
      className={cx("text-sm", tone === "error" ? "text-coral" : "text-green", className)}
    >
      {children}
    </p>
  );
}
