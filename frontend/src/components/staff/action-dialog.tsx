"use client";

import { useRouter } from "next/navigation";
import Link from "next/link";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import { PortalIcon } from "@/components/brand/portal-icon";
import { DialogClose } from "@/components/ui/dialog-close";
import { UNCONFIRMED } from "@/lib/api/form-problem";
import { formatDate } from "@/lib/format";
import { DecisionBar } from "./action-bar";
import { MenuButton } from "./menu-button";
import { useToast } from "./toast";

/** What a staff server action answers: a plain refusal, or what was done and where to go. */
export interface ActionResult {
  error?: string;
  /** The toast; absent when the next page says it. */
  done?: string;
  /** Open this next (the next item in a queue); otherwise the page refreshes. */
  next?: string;
  link?: { href: string; label: string };
  /** With an error: the page behind the dialog is out of date, so it reloads too. */
  refresh?: boolean;
  /** With an error: trying again cannot help, so the dialog offers only Close. */
  final?: boolean;
}

export type StaffAction = (form: FormData) => Promise<ActionResult>;

const ConfirmWaits = createContext<(waiting: boolean) => void>(() => {});

/** Called by a dialog's fields: the confirm button can't be pressed while `waiting`. */
export function useConfirmWaits(waiting: boolean) {
  const wait = useContext(ConfirmWaits);
  useEffect(() => {
    wait(waiting);
    return () => wait(false);
  }, [wait, waiting]);
}

/**
 * A button that opens one confirmation dialog. Its fields post to a server action; a
 * refusal stays in the dialog in plain words, success closes it with a toast and then
 * opens `next` or refreshes the page.
 */
export interface ActionDialogProps {
  label: ReactNode;
  title: string;
  description?: ReactNode;
  confirmLabel: string;
  /** The button that closes without acting; "Back" where "Cancel" would read as the action. */
  dismissLabel?: string;
  action: StaffAction;
  /** Values the action needs that the person does not edit. */
  hidden?: Record<string, string>;
  tone?: "primary" | "danger";
  /** The opening button's look. */
  variant?: "primary" | "secondary" | "danger" | "link";
  disabled?: boolean;
  /** Where to go after success when the action does not say. */
  next?: string;
  children?: ReactNode;
  className?: string;
  /** A form of many fields: two to a line on a wide screen, the buttons always in view. */
  long?: boolean;
  /** Opened by something else (a More menu): no button of its own. */
  openOnMount?: boolean;
  onClosed?: () => void;
}

export function ActionDialog({
  label,
  title,
  description,
  confirmLabel,
  dismissLabel = "Cancel",
  action,
  hidden = {},
  tone = "primary",
  variant = "primary",
  disabled = false,
  next,
  children,
  className,
  long = false,
  openOnMount = false,
  onClosed,
}: ActionDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [error, setError] = useState<string>();
  const [ended, setEnded] = useState(false);
  const [isOpen, setIsOpen] = useState(openOnMount);
  const [waits, setWaits] = useState(false);
  const [pending, start] = useTransition();
  const router = useRouter();
  const { leaving, leave } = useContext(DecisionBar);
  const toast = useToast();
  const titleId = useId();

  function show() {
    const node = dialog.current;
    if (!node || node.open) return;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
  }
  function open() {
    setError(undefined);
    setEnded(false);
    setIsOpen(true);
    show();
  }
  function close() {
    const node = dialog.current;
    if (!node) return;
    if (typeof node.close === "function") node.close();
    else node.removeAttribute("open");
  }

  useEffect(() => {
    if (openOnMount) show();
    // Opened once, when a menu mounts it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      {openOnMount ? null : (
        <button
          type="button"
          className={
            className ?? (variant === "link" ? "staff-link" : `staff-btn staff-btn-${variant}`)
          }
          disabled={disabled || leaving}
          onClick={open}
        >
          {label}
        </button>
      )}
      <dialog
        ref={dialog}
        className={long ? "staff-dialog staff-dialog-form" : "staff-dialog"}
        aria-labelledby={titleId}
        onClose={() => {
          setIsOpen(false);
          onClosed?.();
        }}
        onCancel={(event) => {
          if (pending) event.preventDefault();
        }}
        onKeyDown={(event) => {
          // Tab stays inside the dialog: from the last control back to the first.
          if (event.key !== "Tab") return;
          // In document order (every element, then the focusable ones among them).
          const focusable = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>("*"),
          ).filter((element) => element.matches(FOCUSABLE));
          const first = focusable[0];
          const last = focusable.at(-1);
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last?.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first?.focus();
          }
        }}
      >
        <form
          ref={form}
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            // The app's own message, not the browser's bubble.
            const missing = fieldProblem(event.currentTarget);
            if (missing) {
              setError(missing.message);
              return;
            }
            const data = new FormData(event.currentTarget);
            for (const [name, value] of Object.entries(hidden)) data.set(name, value);
            start(async () => {
              let result: ActionResult;
              try {
                result = await action(data);
              } catch {
                result = { error: UNCONFIRMED };
              }
              if (result.error) {
                setError(result.error);
                setEnded(Boolean(result.final));
                if (result.refresh) router.refresh();
                return;
              }
              close();
              if (result.done)
                toast(
                  result.done,
                  result.link && { href: result.link.href, linkLabel: result.link.label },
                );
              const target = result.next ?? next;
              leave(() => (target ? router.push(target) : router.refresh()));
            });
          }}
        >
          <h2 id={titleId} className="staff-dialog-title">
            {title}
          </h2>
          {description ? <div className="staff-dialog-body">{description}</div> : null}
          {children && isOpen ? (
            <ConfirmWaits value={setWaits}>
              <div className="staff-dialog-fields">{children}</div>
            </ConfirmWaits>
          ) : null}
          <div className="staff-dialog-foot">
            {error ? (
              <p role="alert" className="staff-dialog-error">
                {error}
              </p>
            ) : null}
            <div className="staff-dialog-actions">
              <button
                type="button"
                className="staff-btn staff-btn-secondary"
                disabled={pending}
                onClick={close}
              >
                {ended ? "Close" : dismissLabel}
              </button>
              {ended ? null : (
                <button
                  type="submit"
                  className={`staff-btn ${tone === "danger" ? "staff-btn-danger-solid" : "staff-btn-primary"}`}
                  disabled={pending || waits}
                >
                  {pending ? "Working…" : confirmLabel}
                </button>
              )}
            </div>
          </div>
        </form>
        <DialogClose onClick={close} disabled={pending} />
      </dialog>
    </>
  );
}

type Control = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

const FOCUSABLE =
  'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [href], [tabindex]:not([tabindex="-1"])';

/**
 * The first field the browser would refuse, by name, and "Enter a reason." for it; the field
 * is marked and focused.
 */
export function fieldProblem(form: HTMLFormElement): { name: string; message: string } | undefined {
  const controls = Array.from(form.elements).filter(
    (element): element is Control =>
      element instanceof HTMLInputElement ||
      element instanceof HTMLSelectElement ||
      element instanceof HTMLTextAreaElement,
  );
  for (const control of controls) control.removeAttribute("aria-invalid");
  const control = controls.find((element) => empty(element) || !element.checkValidity());
  if (!control) return undefined;
  control.setAttribute("aria-invalid", "true");
  control.focus();
  return { name: control.name, message: problemWords(control) };
}

const choice = (element: Control) =>
  element instanceof HTMLInputElement && (element.type === "radio" || element.type === "checkbox");
// A space alone is not a reason.
const empty = (element: Control) =>
  choice(element) ? element.validity.valueMissing : element.required && !element.value.trim();

function problemWords(control: Control): string {
  const shown = (
    choice(control)
      ? control.closest("fieldset")?.querySelector("legend")
      : control.closest(".staff-field")?.querySelector(".staff-field-label")
  )?.textContent
    // "Driver pay limit (₦)" is named without its unit.
    ?.replace(/\s*\(.*?\)/g, "")
    .trim();
  const chosen = control instanceof HTMLSelectElement || choice(control);
  // "What needs to change" is a question, not a thing to enter: it is quoted as it stands.
  const asked = /^(what|why|how|when|starts|ends)\b/i.test(shown ?? "");
  const label = shown?.replace(/[A-Za-z]+/g, (word) =>
    word.length > 1 && word === word.toUpperCase() ? word : word.toLowerCase(),
  );
  const dated = control instanceof HTMLInputElement && /^date/.test(control.type);
  if (empty(control) || (dated && control.validity.badInput)) {
    // "Received on" and "Offer expires" are no things to enter: the label is quoted.
    if (dated && shown)
      return `Choose a date${control.type === "date" ? "" : " and time"} for '${shown}'.`;
    if (asked) return chosen ? `Choose an answer to '${shown}'.` : `Fill in '${shown}'.`;
    // "VAT" and "your password" take no article.
    const article = /^([A-Z]{2}|your\b)/.test(label ?? "")
      ? ""
      : /^[aeiou]/.test(label ?? "")
        ? "an "
        : "a ";
    const name = label ? article + label : "this field";
    return `${chosen ? "Choose" : "Enter"} ${name}.`;
  }
  if (control instanceof HTMLInputElement && control.type === "date") {
    if (control.validity.rangeUnderflow) return `Choose ${formatDate(control.min)} or later.`;
    if (control.validity.rangeOverflow) return `Choose ${formatDate(control.max)} or earlier.`;
  }
  if (asked) return `Check your answer to '${shown}'.`;
  return `Check ${label ? `the ${label}` : "this field"}.`;
}

/** A labelled field inside a dialog, or in a form of its own, where `error` shows under it. */
export function DialogField({
  label,
  children,
  hint,
  error,
}: {
  label: string;
  children: ReactNode;
  hint?: ReactNode;
  error?: string;
}) {
  // The hint and error sit outside the label, so a control is named by its label alone, and
  // inside one wrapper, so an error that appears never rebuilds the field and clears it.
  return (
    <div className="staff-field">
      <label className="staff-field">
        <span className="staff-field-label">{label}</span>
        {children}
      </label>
      {hint ? <span className="staff-field-hint">{hint}</span> : null}
      {error ? (
        <span role="alert" className="staff-inline-error mt-0">
          {error}
        </span>
      ) : null}
    </div>
  );
}

export type MoreItem =
  | ({ kind: "dialog" } & Omit<ActionDialogProps, "openOnMount" | "onClosed">)
  | { kind: "link"; label: string; href: string };

/** "More": the record's secondary actions; each opens its own confirmation. */
export function MoreMenu({ items, label = "More actions" }: { items: MoreItem[]; label?: string }) {
  const [active, setActive] = useState<number>();
  const { leaving } = useContext(DecisionBar);
  if (!items.length) return null;
  const chosen = active === undefined ? undefined : items[active];
  return (
    <div className="staff-more">
      <MenuButton
        label={label}
        // "More actions", or "More actions for KJA-123" in a table: each one says which it is.
        buttonName={label}
        buttonClassName="staff-btn staff-btn-secondary staff-more-button"
        menuClassName="staff-more-menu"
        buttonLabel={
          <>
            <PortalIcon name="more" className="size-5" />
            <span className="sr-only sm:not-sr-only">More</span>
          </>
        }
      >
        {(close) =>
          items.map((item, index) =>
            item.kind === "link" ? (
              <Link key={item.label} role="menuitem" href={item.href} onClick={close}>
                {item.label}
              </Link>
            ) : (
              <button
                key={String(item.title)}
                type="button"
                role="menuitem"
                disabled={leaving}
                data-tone={item.tone === "danger" ? "danger" : undefined}
                onClick={() => {
                  close();
                  setActive(index);
                }}
              >
                {item.label}
              </button>
            ),
          )
        }
      </MenuButton>
      {chosen && chosen.kind === "dialog" ? (
        <ActionDialog key={active} {...chosen} openOnMount onClosed={() => setActive(undefined)} />
      ) : null}
    </div>
  );
}
