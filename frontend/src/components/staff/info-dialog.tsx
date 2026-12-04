"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { DialogClose } from "@/components/ui/dialog-close";

/**
 * A button that shows something to read in a dialog, with Close and, when asked, Print.
 * The content mounts only while open, so the page itself prints as itself.
 */
export function InfoDialog({
  label,
  title,
  children,
  print = false,
  className = "staff-link",
}: {
  label: ReactNode;
  title: string;
  children: ReactNode;
  print?: boolean;
  className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const close = () => {
    const node = dialog.current;
    if (node && typeof node.close === "function") node.close();
    else node?.removeAttribute("open");
  };
  return (
    <>
      <button
        type="button"
        className={className}
        onClick={() => {
          setOpen(true);
          const node = dialog.current;
          if (!node || node.open) return;
          if (typeof node.showModal === "function") node.showModal();
          else node.setAttribute("open", "");
        }}
      >
        {label}
      </button>
      <dialog
        ref={dialog}
        className="staff-dialog staff-dialog-wide"
        aria-labelledby={titleId}
        onClose={() => setOpen(false)}
      >
        <h2 id={titleId} className="staff-dialog-title">
          {title}
        </h2>
        {open ? <div className="staff-dialog-body">{children}</div> : null}
        <div className="staff-dialog-actions">
          {print ? (
            <button
              type="button"
              className="staff-btn staff-btn-secondary"
              onClick={() => window.print()}
            >
              Print or save as PDF
            </button>
          ) : null}
          <button type="button" className="staff-btn staff-btn-primary" onClick={close}>
            Close
          </button>
        </div>
        <DialogClose onClick={close} />
      </dialog>
    </>
  );
}
