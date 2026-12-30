"use client";

import { createContext, useTransition, type ReactNode } from "react";

/** The bar a decision is made in; outside one, the next page simply opens. */
export const DecisionBar = createContext<{
  /** Decided: the next page is loading, so nothing here can be pressed. */
  leaving: boolean;
  leave: (go: () => void) => void;
}>({ leaving: false, leave: (go) => go() });

/** The decision bar: one status line and the decision buttons, kept in view. */
export function ActionBar({ status, children }: { status?: ReactNode; children: ReactNode }) {
  const [leaving, leave] = useTransition();
  return (
    <DecisionBar value={{ leaving, leave }}>
      <div role="region" aria-label="Decision" className="staff-actionbar">
        <p className="staff-actionbar-status" aria-live="polite">
          {status}
        </p>
        <div className="staff-actionbar-actions">{children}</div>
      </div>
    </DecisionBar>
  );
}
