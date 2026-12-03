"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

/**
 * A button that opens a short menu of links or actions. Arrow keys move between items,
 * Escape closes and returns focus to the button, and a click outside closes it.
 */
export function MenuButton({
  label,
  buttonClassName,
  menuClassName,
  children,
  buttonLabel,
  buttonName,
}: {
  /** Accessible name of the menu. */
  label: string;
  /** Accessible name of the button, when its content alone does not say which menu it opens. */
  buttonName?: string;
  buttonClassName: string;
  menuClassName: string;
  /** Button content. */
  buttonLabel: ReactNode;
  /** Menu items; each focusable item gets role="menuitem". */
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();

  const items = () =>
    Array.from(menu.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

  useEffect(() => {
    if (!open) return;
    // Opening leftwards from a button near a phone's left edge: slide back into view.
    const left = menu.current?.getBoundingClientRect().left ?? 0;
    if (left < 0) menu.current!.style.translate = `${16 - left}px 0`;
    const current = menu.current?.querySelector<HTMLElement>('[aria-current="page"]');
    (current ?? items()[0])?.focus();
    function outside(event: PointerEvent) {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  function close(returnFocus = true) {
    setOpen(false);
    if (returnFocus) button.current?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const list = items();
    const index = list.indexOf(document.activeElement as HTMLElement);
    const move = (next: number) => {
      event.preventDefault();
      list[(next + list.length) % list.length]?.focus();
    };
    if (event.key === "ArrowDown") move(index + 1);
    else if (event.key === "ArrowUp") move(index - 1);
    else if (event.key === "Home") move(0);
    else if (event.key === "End") move(list.length - 1);
    else if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "Tab") close(false);
  }

  return (
    <div ref={root} className="contents">
      <button
        ref={button}
        type="button"
        aria-haspopup="menu"
        aria-label={buttonName}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        className={buttonClassName}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        {buttonLabel}
      </button>
      {open ? (
        <div
          ref={menu}
          id={id}
          role="menu"
          aria-label={label}
          className={menuClassName}
          onKeyDown={onKeyDown}
        >
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}
