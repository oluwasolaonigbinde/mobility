"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cx } from "@/lib/cx";

/** How far the edge fade reaches (globals.css `.staff-tabs[data-more]`). */
const FADE = 16;
/** A staff chip row's side padding on a phone (globals.css `.staff-chip-row`). */
const CHIP_INSET = 16;

export interface TabItem {
  href: string;
  label: ReactNode;
  active: boolean;
  /** Optional count shown beside the label. */
  count?: number;
}

/**
 * A row that scrolls sideways: brings the current item fully into view on load, starting the
 * row at an item's edge so no item shows only its tail (a bare count), and reports which
 * sides have items out of sight so the row can fade there. `inset` is the row's own side
 * padding.
 */
function useScrollRow(item: string, inset: number, activeHref: string | undefined, count: number) {
  const activeRef = useRef<HTMLAnchorElement>(null);
  const row = useRef<HTMLElement>(null);
  const [hidden, setHidden] = useState<"" | "start" | "end" | "both">("");
  useEffect(() => {
    const node = row.current;
    const active = activeRef.current;
    if (!node || !active || node.scrollWidth <= node.clientWidth) return;
    const origin = node.getBoundingClientRect().left - node.scrollLeft;
    const left = (tab: HTMLElement) => tab.getBoundingClientRect().left - origin - inset;
    const end = left(active) + active.offsetWidth;
    const first = [...node.querySelectorAll<HTMLElement>(item)].find(
      (tab) => end <= left(tab) + node.clientWidth - inset - Math.max(inset, FADE),
    );
    node.scrollLeft = Math.min(left(first ?? active), left(active));
  }, [item, inset, activeHref]);
  useEffect(() => {
    const node = row.current;
    if (!node) return;
    const measure = () => {
      const start = node.scrollLeft > 1;
      const end = node.scrollLeft + node.clientWidth < node.scrollWidth - 1;
      setHidden(start && end ? "both" : start ? "start" : end ? "end" : "");
    };
    measure();
    node.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    return () => {
      node.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
    };
  }, [count]);
  return { row, activeRef, hidden };
}

/**
 * Primary view switch for a page ("Complaints / Driver contact"). URL-driven links with
 * aria-current; spread across the width on desktop and scrollable on a phone.
 */
export function ViewTabs({
  label,
  items,
  fit = false,
}: {
  label: string;
  items: TabItem[];
  /** Size each tab to its label, left-aligned, instead of spreading across the width. */
  fit?: boolean;
}) {
  const { row, activeRef, hidden } = useScrollRow(
    "[data-tab]",
    0,
    items.find((item) => item.active)?.href,
    items.length,
  );
  return (
    <nav
      ref={row}
      aria-label={label}
      data-more={hidden || undefined}
      className="staff-tabs border-edge mb-5 overflow-x-auto overflow-y-hidden border-b"
    >
      <div className="flex min-w-max sm:min-w-0">
        {items.map((item) => (
          <Link
            key={item.href}
            ref={item.active ? activeRef : undefined}
            href={item.href}
            data-tab
            aria-current={item.active ? "page" : undefined}
            className={cx(
              "-mb-px flex items-center justify-center gap-2 border-b-2 px-4 py-3 text-[0.9375rem] font-medium whitespace-nowrap transition-colors sm:px-5",
              !fit && "flex-1",
              item.active
                ? "border-amber text-ink"
                : "text-muted hover:text-ink hover:border-edge-strong border-transparent",
            )}
          >
            {item.label}
            {/* A count shows only above zero. */}
            {item.count ? <TabCount value={item.count} active={item.active} /> : null}
          </Link>
        ))}
      </div>
    </nav>
  );
}

/**
 * Secondary filters within a view ("Needs a reply / Resolved / All"). Wraps on a phone,
 * except on staff pages, where they scroll sideways on one line.
 */
export function FilterChips({
  label,
  items,
  visibleLabel,
}: {
  label: string;
  items: TabItem[];
  /** Short visible lead-in such as "Show". */
  visibleLabel?: string;
}) {
  // Staff pages keep the chips on one line that scrolls (16px side padding, globals.css).
  const { row, activeRef, hidden } = useScrollRow(
    "[data-chip]",
    CHIP_INSET,
    items.find((item) => item.active)?.href,
    items.length,
  );
  return (
    <nav
      ref={row}
      aria-label={label}
      data-more={hidden || undefined}
      className="staff-chip-row mb-5 flex flex-wrap items-center gap-2"
    >
      {visibleLabel ? <span className="text-muted mr-1 text-sm">{visibleLabel}</span> : null}
      {items.map((item) => (
        <Link
          key={item.href}
          ref={item.active ? activeRef : undefined}
          href={item.href}
          data-chip
          aria-current={item.active ? "page" : undefined}
          className={cx(
            "inline-flex h-9 items-center gap-2 rounded-full border px-4 text-sm font-medium transition-colors",
            item.active
              ? "border-amber bg-amber text-accent-ink"
              : "border-edge bg-raised text-muted hover:border-edge-strong hover:text-ink",
          )}
        >
          {item.label}
          {item.count !== undefined ? <TabCount value={item.count} active={item.active} /> : null}
        </Link>
      ))}
    </nav>
  );
}

function TabCount({ value, active }: { value: number; active: boolean }) {
  return (
    <span
      className={cx(
        "rounded-full px-2 py-0.5 text-xs tabular-nums",
        active ? "bg-ink/10" : "bg-edge/70 text-muted",
      )}
    >
      {value}
    </span>
  );
}
