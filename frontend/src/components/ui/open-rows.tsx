"use client";

import type { ComponentProps } from "react";
import { openRow } from "./open-row";

/** A page's `main` in which a click anywhere on a row opens what the row links to. */
export function OpenRowsMain(props: ComponentProps<"main">) {
  return <main onClick={openRow} onAuxClick={openRow} {...props} />;
}
