import type { ReactNode } from "react";
import { Panel } from "./panel";

/** Nothing to list: one line, and a button only where the person can change that. */
export function EmptyState({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <Panel className="flex flex-col items-center gap-3 px-6 py-8 text-center">
      <p>{title}</p>
      {action}
    </Panel>
  );
}
