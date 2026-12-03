"use client";

import { useState, type ReactNode } from "react";

/**
 * Filters a phone keeps behind a "Filters" toggle so the list starts near the top; on wider
 * screens they sit in the toolbar like any other filter and the toggle is not shown.
 */
export function ToolbarMore({ children, set }: { children: ReactNode; set: boolean }) {
  // A filter already in use shows, so the person can see and change it.
  const [open, setOpen] = useState(set);
  return (
    <>
      <button
        type="button"
        className="staff-btn staff-btn-secondary staff-toolbar-toggle"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        Filters
      </button>
      <div className="staff-toolbar-more" data-open={open ? "" : undefined}>
        {children}
      </div>
    </>
  );
}
