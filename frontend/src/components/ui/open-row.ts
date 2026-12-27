import type { MouseEvent } from "react";

const OWN_CONTROLS = "a, button, input, select, textarea, label, summary, details, dialog, [role]";

/**
 * A click anywhere on a row opens what its name links to. Put it on a list's container, as
 * `onClick` and `onAuxClick`: a row is a `tr` or `li` whose name is an `a[data-row-link]` or a
 * `.staff-row-link`, which is a button when the row opens a pop-up. The row's own links and
 * controls, and the cells that hold a button or a field, keep their clicks; beside a fold-out the
 * cell opens the row; selecting text opens nothing; the keyboard uses the name.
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
  const link = row?.querySelector<HTMLElement>("a[data-row-link], .staff-row-link");
  if (!row || !link || !event.currentTarget.contains(row)) return;
  const control = event.target.closest(OWN_CONTROLS);
  if (control && row.contains(control)) return;
  // The name itself, and what its closed pop-up holds, are not controls to keep clear of.
  const beside = event.target.closest("td")?.querySelectorAll("button, input, select");
  if (
    Array.from(beside ?? []).some(
      (item) => !item.matches(".staff-row-link") && !item.closest("dialog"),
    )
  )
    return;
  if (window.getSelection()?.toString()) return;
  // A pop-up has no new tab to open in.
  if (middle && link instanceof HTMLButtonElement) return;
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
