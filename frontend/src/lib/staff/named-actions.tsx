import Link from "next/link";
import type { ReactNode } from "react";
import { ActionDialog, MoreMenu, type MoreItem } from "@/components/staff/action-dialog";

/**
 * A record's other actions: up to two as named buttons, three or more under More
 * (REQ-354's rule). Each keeps its own confirmation. `name` adds hidden words to each
 * button, so two rows' buttons say which row they act on. `links` shows them as plain links,
 * for a table row or a section's heading.
 */
export function NamedActions({
  items,
  label,
  name,
  small = false,
  links = false,
}: {
  items: MoreItem[];
  /** The More button's name when there is a menu. */
  label?: string;
  name?: string;
  small?: boolean;
  links?: boolean;
}): ReactNode {
  if (items.length >= 3) return <MoreMenu items={items} label={label} />;
  const look = (variant: "secondary" | "danger") =>
    links ? "staff-link" : `staff-btn staff-btn-${variant}${small ? " staff-btn-small" : ""}`;
  const named = (text: ReactNode) => (
    <>
      {text}
      {name ? (
        <>
          {" "}
          <span className="sr-only">{name}</span>
        </>
      ) : null}
    </>
  );
  return items.map((item) =>
    item.kind === "link" ? (
      <Link key={item.label} href={item.href} className={look("secondary")}>
        {named(item.label)}
      </Link>
    ) : (
      <ActionDialog
        key={item.title}
        {...item}
        label={named(item.label)}
        className={look(item.tone === "danger" ? "danger" : "secondary")}
      />
    ),
  );
}
