"use client";

import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { useToast } from "@/components/staff/toast";
import { replyAction } from "./actions";
import { SENT_UNCONFIRMED } from "./sent";

/**
 * The reply box under a conversation: Send, and Send and resolve when the conversation is
 * Customer Service's to close. One request id per message, kept until it is sent, so a
 * retry after a lost answer cannot post it twice.
 */
export function Composer({
  complaintId,
  canResolve,
  next,
}: {
  complaintId: string;
  canResolve: boolean;
  /** The conversation to open after Send and resolve. */
  next?: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const fieldId = useId();
  const requestId = useRef<string>(crypto.randomUUID());
  const text = useRef<HTMLTextAreaElement>(null);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  return (
    <form
      className="staff-composer"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        const data = new FormData(event.currentTarget);
        if (!String(data.get("message") ?? "").trim()) {
          setError("Write a reply.");
          text.current?.focus();
          return;
        }
        data.set("complaint_id", complaintId);
        data.set("client_request_id", requestId.current);
        data.set("resolve", submitter?.value === "resolve" ? "true" : "false");
        if (next) data.set("next", next);
        setError(undefined);
        start(async () => {
          let result;
          try {
            result = await replyAction(data);
          } catch {
            result = { error: SENT_UNCONFIRMED };
          }
          if (result.error) {
            setError(result.error);
            if (result.refresh) router.refresh();
            return;
          }
          requestId.current = crypto.randomUUID();
          if (text.current) text.current.value = "";
          if (result.done) toast(result.done);
          if (result.next) router.push(result.next);
          else router.refresh();
        });
      }}
    >
      <div className="staff-field">
        <label htmlFor={fieldId} className="staff-field-label">
          Reply
        </label>
        <textarea
          id={fieldId}
          ref={text}
          name="message"
          rows={4}
          maxLength={2000}
          aria-invalid={error === "Write a reply." ? true : undefined}
          aria-describedby={error ? `${fieldId}-error` : undefined}
        />
      </div>
      {error ? (
        <p id={`${fieldId}-error`} role="alert" className="staff-dialog-error">
          {error}
        </p>
      ) : null}
      <div className="staff-composer-actions">
        <button
          type="submit"
          value="send"
          className={`staff-btn ${canResolve ? "staff-btn-secondary" : "staff-btn-primary"}`}
          disabled={pending}
        >
          {pending ? "Sending…" : "Send"}
        </button>
        {canResolve ? (
          <button
            type="submit"
            value="resolve"
            className="staff-btn staff-btn-primary"
            disabled={pending}
          >
            Send and resolve
          </button>
        ) : null}
      </div>
    </form>
  );
}
