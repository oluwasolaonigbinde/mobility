"use client";

import { startTransition, useActionState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import type { components } from "@/lib/api/schema";
import { isOutstandingInvoice } from "@/lib/billing/commercial-history";
import { invoiceBalance } from "@/lib/billing/invoice-balance";
import { formatVatRate } from "@/lib/billing/invoice-document";
import { isOpenDesignChange } from "@/lib/campaigns/design-change";
import { CREATIVE_UPLOAD_PHASE_LABELS } from "@/lib/files/creative-upload";
import { useCreativeUpload } from "@/lib/files/use-creative-upload";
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
  invoice,
  running,
}: {
  campaignId: string;
  /** The newest one asked for. */
  change?: Change;
  /** The designs a new one can replace now; empty when none can be asked for. */
  replaceable: Design[];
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
      className="border-edge bg-raised mt-5 scroll-mt-24 rounded-xl border p-4"
    >
      <h2 className="font-semibold">Change the design</h2>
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
          className="brand-action mt-4"
        >
          Pay for the new design →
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
          <p className="text-muted mt-3 text-sm">
            Your current design change isn&apos;t finished yet. You can ask for another one after
            it.
          </p>
        </>
      ) : null}
      {!open && running ? (
        replaceable.length ? (
          // A new form after each request, so the last file is never sent twice.
          <DesignRequest
            key={change?.id ?? "first"}
            campaignId={campaignId}
            replaceable={replaceable}
          />
        ) : (
          <p className="text-muted mt-2 text-sm">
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
      return "Read the price below, then accept it or withdraw your request.";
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
        This price is for printing and fitting. Printing starts after your full payment arrives.
        Cars keep showing the old design until each one is changed. You can&apos;t withdraw after
        accepting.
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
  return (
    <form action={action} className="mt-4">
      <input type="hidden" name="change_id" value={changeId} />
      <Button type="submit" variant="ghost" disabled={pending}>
        {pending ? "Withdrawing…" : "Withdraw this request"}
      </Button>
      <Problem message={state.error} />
    </form>
  );
}

function DesignRequest({ campaignId, replaceable }: { campaignId: string; replaceable: Design[] }) {
  const [state, action, pending] = useActionState(
    requestDesignChangeAction,
    {} as DesignChangeState,
  );
  const [file, upload] = useCreativeUpload();

  return (
    <form
      action={action}
      className="mt-3 grid max-w-md gap-4 text-sm"
      onSubmit={(event) => {
        // Submitting by hand stops React emptying the form when the request is refused.
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => action(data));
      }}
    >
      <p className="text-muted">
        Send your new design here. Terrax Media checks it, then sends you a price for printing and
        fitting it on the cars.
      </p>
      <input type="hidden" name="campaign_id" value={campaignId} />
      <input type="hidden" name="stored_file_id" value={file.stored?.storedFileId ?? ""} />
      <input type="hidden" name="name" value={file.stored?.name ?? ""} />
      {/* The stored file belongs to one request, so sending it again repeats that one. */}
      <input type="hidden" name="client_request_id" value={file.stored?.storedFileId ?? ""} />
      {replaceable.length > 1 ? (
        <label className="grid gap-1.5">
          Which design does it replace?
          <select
            name="replaces_creative_id"
            required
            defaultValue=""
            className="border-edge h-11 w-full rounded-lg border bg-white px-3"
          >
            <option value="" disabled>
              Choose one
            </option>
            {replaceable.map((design) => (
              <option key={design.id} value={design.id}>
                {design.name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <input type="hidden" name="replaces_creative_id" value={replaceable[0]!.id} />
      )}
      <label className="grid gap-1.5">
        Your new design (PNG, JPEG, WebP or PDF)
        <input
          type="file"
          accept="image/png,image/jpeg,image/webp,application/pdf"
          className="border-edge block w-full min-w-0 rounded-lg border bg-white p-2"
          onChange={(event) => void upload(event.currentTarget.files?.[0])}
        />
      </label>
      {file.phase ? (
        <p className="text-muted" aria-live="polite">
          {CREATIVE_UPLOAD_PHASE_LABELS[file.phase]}
        </p>
      ) : null}
      <p className="text-muted">Use the QR code you already have.</p>
      <Button type="submit" disabled={pending || !file.stored} className="justify-self-start">
        {pending ? "Sending…" : "Send new design"}
      </Button>
      <Problem message={file.error ?? state.error} />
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
