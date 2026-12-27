import type { MouseEvent } from "react";

const OWN_CONTROLS = "a, button, input, select, textarea, label, summary, details, dialog, [role]";

/**
 * A click anywhere on a row opens what its name links to. Put it on a list's container, as
 * `onClick` and `onAuxClick`: a row is a `tr` or `li` whose name is an `a[data-row-link]` or
 * `a.staff-row-link`. The row's own links and controls, and the cells that hold them, keep
 * their clicks; selecting text opens nothing; the keyboard uses the link.
 */
export function openRow(event: MouseEvent<HTMLElement>) {
  const middle = event.type === "auxclick" && event.button === 1;
  if (
    event.defaultPrevented ||
    (event.button !== 0 && !middle) ||
    !(event.target instanceof Element)
  )
    return;
  const row = event.target.closest("tr, li");
  const link = row?.querySelector<HTMLAnchorElement>("a[data-row-link], a.staff-row-link");
  if (!row || !link || !event.currentTarget.contains(row)) return;
  const control = event.target.closest(OWN_CONTROLS);
  if (control && row.contains(control)) return;
  if (event.target.closest("td")?.querySelector("button, input, select, summary")) return;
  if (window.getSelection()?.toString()) return;
  link.dispatchEvent(
    new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      // The middle button opens a new tab, as it does on the link.
      ctrlKey: event.ctrlKey || middle,
      metaKey: event.metaKey || middle,
      shiftKey: event.shiftKey,
    }),
  );
}
