"use client";

import type { ReactNode } from "react";

/**
 * A GET filter form that applies a choice (a dropdown, a date) as it is made. Typed search is
 * left to Enter or the Search button: applying each keystroke reloads the page and drops the
 * letters typed after it.
 */
export function AutoApplyForm({ label, children }: { label: string; children: ReactNode }) {
  return (
    <form
      role="search"
      aria-label={label}
      className="staff-toolbar"
      onChange={(event) => {
        const field = event.target;
        if (field instanceof HTMLInputElement && ["search", "text"].includes(field.type)) return;
        event.currentTarget.requestSubmit();
      }}
    >
      {children}
    </form>
  );
}
