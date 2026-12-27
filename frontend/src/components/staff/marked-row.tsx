"use client";

import { useEffect, useRef } from "react";

/** Brings a table's marked row to the middle of the screen when the page opens on it. */
export function MarkedRow() {
  const here = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    here.current
      ?.closest("table")
      ?.querySelector("tr[data-marked]")
      ?.scrollIntoView?.({ block: "center" });
  }, []);
  return <span ref={here} hidden />;
}
