"use client";

import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "./button";

const onHashChange = (changed: () => void) => {
  window.addEventListener("hashchange", changed);
  return () => window.removeEventListener("hashchange", changed);
};

/**
 * A long list's first rows, with the rest behind one button. `rows` are its `li`s, keyed.
 * An address that names one of the rows (`#campaign-…`) opens the whole list at it.
 */
export function FirstRows({
  rows,
  shown,
  label = "Show all",
  anchors = [],
  className = "divide-edge/60 divide-y",
}: {
  rows: ReactNode[];
  shown: number;
  label?: string;
  /** The ids that links to this list may name. */
  anchors?: string[];
  className?: string;
}) {
  const hash = useSyncExternalStore(
    onHashChange,
    () => window.location.hash.slice(1),
    () => "",
  );
  const [all, setAll] = useState(false);
  const linked = rows.length > shown && anchors.includes(hash);
  useEffect(() => {
    if (linked) document.getElementById(hash)?.scrollIntoView();
  }, [linked, hash]);

  return (
    <>
      <ul className={className}>{all || linked ? rows : rows.slice(0, shown)}</ul>
      {!all && !linked && rows.length > shown ? (
        <div className="border-edge/60 border-t px-6 py-3">
          <Button type="button" variant="ghost" onClick={() => setAll(true)}>
            {label}
          </Button>
        </div>
      ) : null}
    </>
  );
}
