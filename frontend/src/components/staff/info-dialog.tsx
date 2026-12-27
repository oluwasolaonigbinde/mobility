"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { DialogClose } from "@/components/ui/dialog-close";

/**
 * A button that shows something to read in a dialog, with Close and, for a document, Print:
 * a document is as wide as its page, anything else as wide as every other dialog.
 * The content mounts only while open, so the page itself prints as itself.
 */
export function InfoDialog({
  label,
  title,
  children,
  print = false,
  className = "staff-link",
  openParam,
}: {
  label: ReactNode;
  title: string;
  children: ReactNode;
  print?: boolean;
  className?: string;
  /**
   * The address value that opened this dialog with the page (an invoice link from a list).
   * It opens at once, and closing it takes the value out of the address, so the page left
   * behind is the tab itself and a reload or Back to it does not open it again.
   */
  openParam?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  // Opened by its address value, the content is ready from the first render.
  const [open, setOpen] = useState(Boolean(openParam));
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const display = () => {
    const node = dialog.current;
    if (!node || node.open) return;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    // The browser would focus the first button, at the foot: a long invoice opened at its end.
    heading.current?.focus();
  };
  const show = () => {
    setOpen(true);
    display();
  };
  const close = () => {
    const node = dialog.current;
    if (node && typeof node.close === "function") node.close();
    else node?.removeAttribute("open");
  };
  useEffect(() => {
    if (openParam) display();
    // Only on arrival: the value names what the link asked to see.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const forget = () => {
    if (!openParam) return;
    const url = new URL(window.location.href);
    if (!url.searchParams.has(openParam)) return;
    url.searchParams.delete(openParam);
    // The entry keeps its own state (the Back trail's id lives there).
    window.history.replaceState(window.history.state, "", url);
  };
  return (
    <>
      <button type="button" className={className} onClick={show}>
        {label}
      </button>
      <dialog
        ref={dialog}
        className={`staff-dialog ${print ? "staff-dialog-wide" : ""}`}
        aria-labelledby={titleId}
        onClose={() => {
          setOpen(false);
          forget();
        }}
      >
        <h2 ref={heading} id={titleId} className="staff-dialog-title" tabIndex={-1}>
          {title}
        </h2>
        {open ? <div className="staff-dialog-body">{children}</div> : null}
        <div className="staff-dialog-actions">
          <button
            type="button"
            className={`staff-btn ${print ? "staff-btn-secondary" : "staff-btn-primary"}`}
            onClick={close}
          >
            Close
          </button>
          {print ? (
            <button
              type="button"
              className="staff-btn staff-btn-primary"
              onClick={() => window.print()}
            >
              Print or save as PDF
            </button>
          ) : null}
        </div>
        <DialogClose onClick={close} />
      </dialog>
    </>
  );
}
