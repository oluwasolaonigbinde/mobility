"use client";

import { startTransition, useActionState, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { Button, buttonClass } from "@/components/ui/button";
import { ConfirmationDialog } from "@/components/ui/confirmation-dialog";
import { SelectField } from "@/components/ui/field";
import { FilePicker } from "@/components/ui/file-picker";
import type { components } from "@/lib/api/schema";
import { cx } from "@/lib/cx";
import { isOutstandingInvoice } from "@/lib/billing/commercial-history";
import { invoiceBalance } from "@/lib/billing/invoice-balance";
import { formatVatRate } from "@/lib/billing/invoice-document";
import { isOpenDesignChange } from "@/lib/campaigns/design-change";
import { ARTWORK_LIMITS, ARTWORK_TYPES, useCreativeUpload } from "@/lib/files/use-creative-upload";
import { formatMoney } from "@/lib/format";
import { acceptQuoteAction, type CommercialActionState } from "./commercial-actions";
import {
  requestDesignChangeAction,
  withdrawDesignChangeAction,
  type DesignChangeState,
} from "./design-change-actions";

type Change = components["schemas"]["DesignChangeRead"];
type Invoice = components["schemas"]["InvoiceRead"];
type Design = { id: string; name: string };

/** Where the request has got to while the campaign runs; "Closed" says how. */
const STEP: Record<Exclude<Change["step"], "closed">, string> = {
  in_review: "In review",
  to_price: "Approved",
  priced: "Price ready",
  awaiting_payment: "Price accepted",
  paid: "Paid",
  changing_cars: "Cars are being changed",
  finished: "Finished",
};
const CLOSED: Record<NonNullable<Change["closed_as"]>, string> = {
  sent_back: "Sent back",
  withdrawn: "Withdrawn",
  closed_by_terrax: "Closed by Terrax Media",
};

/** A new design on a campaign whose cars are already being fitted, from asking to Finish. */
export function DesignChange({
  campaignId,
  change,
  replaceable,
  severalDesigns,
  invoice,
  running,
}: {
  campaignId: string;
  /** The newest one asked for. */
  change?: Change;
  /** The designs a new one can replace now; empty when none can be asked for. */
  replaceable: Design[];
  /** Cars carry more than one design, so another one may be waiting for its turn. */
  severalDesigns: boolean;
  /** The new design's own invoice. */
  invoice?: Invoice;
  running: boolean;
}) {
  if (!running && !change) return null;
  const open = change && isOpenDesignChange(change);
  const owed = invoice && isOutstandingInvoice(invoice);
  const printed = Boolean(change?.printing_started_at);
  return (
    <section
      id="change-design"
      aria-label="Change the design"
      className="border-edge mt-6 scroll-mt-24 border-t pt-5"
    >
      {change ? <h3 className="font-semibold">Change the design</h3> : null}
      {change ? (
        <p className="mt-2 text-sm">
          {open && !running ? null : (
            <>
              <span className="font-semibold">
                {change.step === "closed" ? CLOSED[change.closed_as!] : STEP[change.step]}.
              </span>{" "}
            </>
          )}
          {nextStep(change, invoice, running)}
        </p>
      ) : null}
      {owed && printed ? (
        <p className="mt-2 text-sm">
          You still owe {formatMoney(invoiceBalance(invoice), invoice.currency)} for this design.
        </p>
      ) : null}
      {owed && (printed || (running && change?.step === "awaiting_payment")) ? (
        <Link
          href={`/advertiser/billing/${campaignId}/invoices/${invoice.id}`}
          className={buttonClass("primary", "mt-4")}
        >
          Pay for the new design
        </Link>
      ) : null}
      {open && running ? (
        <>
          {change.step === "priced" && change.quotation ? (
            <DesignPrice campaignId={campaignId} price={change.quotation} />
          ) : null}
          {["in_review", "to_price", "priced"].includes(change.step) ? (
            <WithdrawRequest changeId={change.id} />
          ) : null}
          {severalDesigns ? (
            <p className="text-muted mt-3 text-sm">
              You can ask for another change once this one is finished.
            </p>
          ) : null}
        </>
      ) : null}
      {!open && running ? (
        replaceable.length ? (
          // A new form after each request, so the last file is never sent twice.
          <DesignRequest
            key={change?.id ?? "first"}
            campaignId={campaignId}
            replaceable={replaceable}
            last={change}
          />
        ) : (
          <p className={cx("text-muted text-sm", change && "mt-2")}>
            The design can&apos;t be changed here right now.{" "}
            <Link href="/advertiser/help" className="underline">
              Contact Terrax Media
            </Link>
            .
          </p>
        )
      ) : null}
    </section>
  );
}

/** What happens next, true at every step whether or not the campaign still runs. */
function nextStep(change: Change, invoice: Invoice | undefined, running: boolean): string {
  if (change.step === "closed")
    return change.closed_as === "withdrawn"
      ? "This new design won't be printed."
      : (change.close_reason ?? "");
  if (change.step === "finished") return "Your new design has replaced the old one.";
  if (!running) {
    if (change.step === "changing_cars")
      return "This campaign has ended, so no more cars will be changed to the new design.";
    return `This campaign has ended, so the new design won't be printed. ${
      invoice && isOutstandingInvoice(invoice)
        ? "Its invoice is still open. Contact Terrax Media before you pay it."
        : "Contact Terrax Media if you have a question."
    }`;
  }
  switch (change.step) {
    case "in_review":
      return "Terrax Media is checking your new design. If it's approved, you'll get a price for printing and fitting.";
    case "to_price":
      return "Your new design is approved. Terrax Media is working out the price for printing and fitting.";
    case "priced":
      return "";
    case "awaiting_payment":
      if (invoice?.status !== "issued") return "Terrax Media is preparing your invoice.";
      return isOutstandingInvoice(invoice)
        ? "Printing starts after your full payment arrives."
        : "Nothing is owed for this design now. Contact Terrax Media if you have a question.";
    case "paid":
      return "Your full payment has arrived. Terrax Media will start printing.";
    case "changing_cars":
      return "Cars keep showing the old design until each one is changed.";
  }
}

function DesignPrice({
  campaignId,
  price,
}: {
  campaignId: string;
  price: NonNullable<Change["quotation"]>;
}) {
  const [state, action, pending] = useActionState(acceptQuoteAction, {} as CommercialActionState);
  const lines = [
    ...price.line_items.map((line) => [String(line.description), String(line.amount)]),
    [`VAT ${formatVatRate(price.tax_rate)}`, price.tax_amount],
  ];
  return (
    <form action={action} className="border-edge mt-4 border-t pt-4">
      <input type="hidden" name="campaign_id" value={campaignId} />
      <input type="hidden" name="revision_id" value={price.id} />
      <dl className="grid max-w-md gap-2 text-sm">
        {lines.map(([label, amount], index) => (
          <div key={index} className="flex justify-between gap-4">
            <dt className="text-muted min-w-0 break-words">{label}</dt>
            <dd>{formatMoney(amount!, price.currency)}</dd>
          </div>
        ))}
        <div className="border-edge flex justify-between gap-4 border-t pt-2 font-semibold">
          <dt>Total</dt>
          <dd>{formatMoney(price.gross_amount, price.currency)}</dd>
        </div>
      </dl>
      <p className="mt-4 text-sm">
        Printing starts once you&apos;ve paid in full. Cars keep the old design until each one is
        changed. You can&apos;t withdraw after accepting.
      </p>
      <label className="mt-3 flex items-start gap-3 text-sm">
        <input type="checkbox" name="confirmed" required className="mt-1" />
        <span>I agree to pay this price.</span>
      </label>
      <Button type="submit" className="mt-3" disabled={pending}>
        {pending ? "Accepting…" : "Accept the price"}
      </Button>
      <Problem message={state.error} />
    </form>
  );
}

function WithdrawRequest({ changeId }: { changeId: string }) {
  const [state, action, pending] = useActionState(
    withdrawDesignChangeAction,
    {} as DesignChangeState,
  );
  const [asking, setAsking] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <div className="mt-4">
      <Button ref={button} variant="ghost" onClick={() => setAsking(true)}>
        Withdraw this request
      </Button>
      <ConfirmationDialog
        open={asking}
        onOpenChange={setAsking}
        title="Withdraw this request?"
        description="This new design won't be printed."
        cancelLabel="Keep request"
        confirmLabel="Withdraw request"
        pending={pending}
        error={state.error}
        returnFocusRef={button}
        onConfirm={() => {
          const data = new FormData();
          data.set("change_id", changeId);
          startTransition(() => action(data));
        }}
      />
    </div>
  );
}

const isLinked = () => window.location.hash === "#change-design";
function onHashChange(changed: () => void) {
  window.addEventListener("hashchange", changed);
  return () => window.removeEventListener("hashchange", changed);
}

/** The form for a new design, behind its button until it is wanted. */
function DesignRequest({
  campaignId,
  replaceable,
  last,
}: {
  campaignId: string;
  replaceable: Design[];
  /** The request before this one, finished or closed. */
  last?: Change;
}) {
  // A design sent back needs another one, and a link to this section asks for the form.
  const linked = useSyncExternalStore(onHashChange, isLinked, () => false);
  const [pressed, setPressed] = useState(false);
  const open = pressed || linked || last?.closed_as === "sent_back";
  const [state, action, pending] = useActionState(
    requestDesignChangeAction,
    {} as DesignChangeState,
  );
  const [file, upload] = useCreativeUpload();
  const [noFile, setNoFile] = useState(false);

  if (!open)
    return (
      <Button
        variant="ghost"
        className={last ? "mt-3" : undefined}
        onClick={() => setPressed(true)}
      >
        {last ? "Ask for another change" : "Change the design"}
      </Button>
    );
  return (
    <form
      action={action}
      className={cx("grid max-w-md gap-4 text-sm", last && "mt-3")}
      onSubmit={(event) => {
        // Submitting by hand stops React emptying the form when the request is refused.
        event.preventDefault();
        setNoFile(!file.stored);
        if (!file.stored) return;
        const data = new FormData(event.currentTarget);
        startTransition(() => action(data));
      }}
    >
      {last ? null : <h3 className="text-base font-semibold">Change the design</h3>}
      <p className="text-muted">
        Terrax Media checks your new design, then sends you a price for printing and fitting.
      </p>
      <input type="hidden" name="campaign_id" value={campaignId} />
      <input type="hidden" name="stored_file_id" value={file.stored?.storedFileId ?? ""} />
      <input type="hidden" name="name" value={file.stored?.name ?? ""} />
      {/* The stored file belongs to one request, so sending it again repeats that one. */}
      <input type="hidden" name="client_request_id" value={file.stored?.storedFileId ?? ""} />
      {replaceable.length > 1 ? (
        <SelectField
          label="Which design does it replace?"
          name="replaces_creative_id"
          required
          defaultValue=""
        >
          <option value="" disabled>
            Choose one
          </option>
          {replaceable.map((design) => (
            <option key={design.id} value={design.id}>
              {design.name}
            </option>
          ))}
        </SelectField>
      ) : (
        <input type="hidden" name="replaces_creative_id" value={replaceable[0]!.id} />
      )}
      <FilePicker
        label={`Your new design (${ARTWORK_LIMITS})`}
        hint="Put your current QR code on the new design."
        accept={ARTWORK_TYPES}
        state={file.state}
        error={
          file.error ??
          (noFile && file.state === "idle" ? "Choose your new design first." : undefined)
        }
        onFile={(chosen) => {
          setNoFile(false);
          void upload(chosen);
        }}
      />
      <Button
        type="submit"
        disabled={pending || file.state === "uploading" || file.state === "checking"}
        className="justify-self-start"
      >
        {pending ? "Sending…" : "Send new design"}
      </Button>
      <Problem message={state.error} />
    </form>
  );
}

function Problem({ message }: { message?: string }) {
  return message ? (
    <p role="alert" className="text-coral mt-2 text-sm">
      {message}
    </p>
  ) : null;
}
