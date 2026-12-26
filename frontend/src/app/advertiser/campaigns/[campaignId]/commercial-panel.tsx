"use client";

import { startTransition, useActionState, useState } from "react";
import Link from "next/link";
import { formatDate, formatMoney } from "@/lib/format";
import type { components } from "@/lib/api/schema";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
import { StatusChip } from "@/components/ui/status-chip";
import { formatVatRate } from "@/lib/billing/invoice-document";
import {
  carDays,
  guaranteeWords,
  MIN_GUARANTEED_CARS,
  quotedGuarantee,
} from "@/lib/campaigns/guarantee";
import {
  acceptExpeditedWaiverAction,
  acceptQuoteAction,
  requestQuoteAction,
  type CommercialActionState,
} from "./commercial-actions";

type Commercial = components["schemas"]["AdvertiserCampaignCommercialRead"];
type Quotation = Commercial["revisions"][number] | NonNullable<Commercial["terms"]>;
type GuaranteeCount = components["schemas"]["CampaignGuaranteeRead"];

const initialState: CommercialActionState = {};

function paymentLabel(value: string) {
  return value === "standard_prepaid" || value === "prepaid_cash"
    ? "Pay before production"
    : value === "approved_credit" || value === "approved_corporate_credit"
      ? "Approved company credit"
      : termLabel(value);
}

function exactMoney(currency: string, amount: string | number) {
  return formatMoney(amount, currency);
}

function termLabel(key: string) {
  const words = key.replaceAll("_", " ").trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key;
}

/**
 * Render recorded quotation terms completely and readably: every key (as a
 * readable label) and every value is shown, nothing is summarised, and nesting
 * is preserved.
 */
function TermsValue({ value }: { value: unknown }) {
  if (value === null || value === undefined || value === "") return <>Not specified</>;
  if (typeof value === "boolean") return <>{value ? "Yes" : "No"}</>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <>None</>;
    return (
      <ul className="list-disc pl-4">
        {value.map((item, index) => (
          <li key={index}>
            <TermsValue value={item} />
          </li>
        ))}
      </ul>
    );
  }
  if (typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return <>None</>;
    return (
      <dl className="grid gap-1.5">
        {entries.map(([key, item]) => (
          <div key={key}>
            <dt className="text-faint text-xs">{termLabel(key)}</dt>
            <dd className="text-sm">
              {typeof item === "string" &&
              ["campaign_start_date", "campaign_end_date"].includes(key) ? (
                formatDate(item)
              ) : (
                <TermsValue value={item} />
              )}
            </dd>
          </div>
        ))}
      </dl>
    );
  }
  return (
    <>
      {typeof value === "string" && ["standard_prepaid", "prepaid_cash"].includes(value)
        ? paymentLabel(value)
        : String(value)}
    </>
  );
}

const closed = (status: string) => ["finished", "cancelled"].includes(status);

const contactUs = (
  <Link href="/advertiser/help" className="underline">
    Contact Terrax Media
  </Link>
);

/** What the quotation promises and, once it is accepted, how much of that has run. */
function GuaranteeFacts({
  quotation,
  asked,
  accepted,
  status,
  count,
}: {
  quotation: Quotation;
  /** The advertiser asked for a guarantee. */
  asked: boolean;
  accepted: boolean;
  /** The campaign's shown status. */
  status: string;
  count?: GuaranteeCount;
}) {
  const guarantee = quotedGuarantee(quotation);
  const ended = closed(status);
  if (!guarantee)
    return (
      <div className="mt-4 grid gap-2 text-sm">
        <p>This quotation does not promise a number of cars or days.</p>
        {asked && !accepted && !ended ? (
          <p>
            You asked for a guarantee, but this quotation comes without one. {contactUs} if you
            still want it.
          </p>
        ) : null}
      </div>
    );
  // As it stands: the server lowers the days once the advertiser shortens the campaign.
  const { cars, days } = count ?? guarantee;
  const promised = `${guaranteeWords({ cars, days })} (${carDays(cars * days)})`;
  if (ended && !accepted)
    return (
      <p className="mt-4 text-sm">
        This quotation offered to guarantee {promised}. It wasn&apos;t accepted, so nothing was
        guaranteed.
      </p>
    );
  return (
    <div className="mt-4 grid gap-2 text-sm">
      <p>
        {ended ? "We guaranteed" : "We guarantee"} {promised}.
        {ended ? "" : " If fewer run, your campaign runs longer at no extra cost."}
      </p>
      {days < guarantee.days ? (
        <p>It was {guarantee.days} days before you shortened the campaign.</p>
      ) : null}
      <p className="text-muted">A car-day is one car that drove for your campaign on one day.</p>
      {count ? (
        <GuaranteeResult count={count} status={status} />
      ) : accepted ? (
        <p>We couldn&apos;t load how many have run. Refresh the page to try again.</p>
      ) : null}
    </div>
  );
}

/** What has run. With hidden days the page can't know whether the guarantee was met. */
function GuaranteeResult({ count, status }: { count: GuaranteeCount; status: string }) {
  const ended = closed(status);
  if (count.some_days_hidden)
    return (
      <>
        <p className="font-semibold">
          {carDays(count.delivered_car_days)} shown{ended ? "." : " so far."}
        </p>
        <p>
          Some days are hidden, and they count towards the guarantee too. To protect drivers&apos;
          privacy, we only show a day once it is checked and at least three cars drove.
        </p>
        {status === "finished" ? (
          <p>{contactUs} to confirm whether the guarantee was met.</p>
        ) : null}
      </>
    );
  const met = count.delivered_car_days >= count.promised_car_days;
  return (
    <>
      <p className="font-semibold">
        {count.delivered_car_days} of {carDays(count.promised_car_days)}
        {ended ? "." : " so far."}
      </p>
      {met ? (
        <p>The guarantee {ended ? "was" : "has been"} met.</p>
      ) : status === "finished" ? (
        <p>That is less than we guaranteed. {contactUs} to settle this.</p>
      ) : null}
    </>
  );
}

function QuotationFacts({
  quotation,
  asked,
  accepted,
  status,
  count,
}: {
  quotation: Quotation;
  asked: boolean;
  accepted: boolean;
  status: string;
  count?: GuaranteeCount;
}) {
  const scope = Object.fromEntries(
    Object.entries(quotation.production_scope).filter(([key]) => key !== "guarantee"),
  );
  return (
    <div
      className="border-edge mt-4 rounded-lg border p-4"
      aria-label={accepted ? "Accepted quotation" : "Latest quotation for review"}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Quote {quotation.quote_reference}</p>
          <p className="micro text-muted mt-1">
            {accepted ? "Accepted quotation" : "Latest quotation for review"}
          </p>
        </div>
      </div>
      <div className="mt-4">
        <table className="block w-full text-left text-sm sm:table">
          <thead className="micro text-muted sr-only sm:not-sr-only sm:table-header-group">
            <tr>
              <th className="pb-2 font-normal">Item</th>
              <th className="pb-2 text-right font-normal">Amount</th>
            </tr>
          </thead>
          <tbody className="divide-edge/60 block divide-y sm:table-row-group">
            {quotation.line_items.map((item, index) => (
              <tr key={`${String(item.code)}:${index}`} className="block py-2 sm:table-row sm:py-0">
                <td className="block break-words sm:table-cell sm:py-2 sm:pr-3">
                  <span className="font-medium">{String(item.description)}</span>
                </td>
                <td className="mt-1 block font-mono text-xs sm:table-cell sm:py-2 sm:text-right">
                  {exactMoney(quotation.currency, String(item.amount))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <dl className="border-edge mt-4 grid gap-3 border-t pt-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="micro text-muted">Production cost</dt>
          <dd className="mt-1 font-mono text-xs">
            {exactMoney(quotation.currency, quotation.production_cost_amount)}
          </dd>
        </div>
        <div>
          <dt className="micro text-muted">Net</dt>
          <dd className="mt-1 font-mono text-xs">
            {exactMoney(quotation.currency, quotation.net_amount)}
          </dd>
        </div>
        <div>
          <dt className="micro text-muted">Included VAT</dt>
          <dd className="mt-1 font-mono text-xs">
            VAT {formatVatRate(quotation.tax_rate)} ·{" "}
            {exactMoney(quotation.currency, quotation.tax_amount)}
          </dd>
        </div>
        <div>
          <dt className="micro text-muted">VAT-inclusive total</dt>
          <dd className="mt-1 font-mono text-xs">
            {exactMoney(quotation.currency, quotation.gross_amount)}
          </dd>
        </div>
      </dl>
      <GuaranteeFacts
        quotation={quotation}
        asked={asked}
        accepted={accepted}
        status={status}
        count={count}
      />
      <div className="mt-4 grid gap-4 md:grid-cols-3">
        <div>
          <p className="micro text-muted">Payment arrangement</p>
          <p className="mt-1 text-sm">{paymentLabel(quotation.payment_class)}</p>
        </div>
        <div>
          <p className="micro text-muted">What we&apos;ll produce</p>
          <div className="mt-1 break-words">
            <TermsValue value={scope} />
          </div>
        </div>
        <div>
          <p className="micro text-muted">Payment dates and conditions</p>
          <div className="mt-1 break-words">
            {Object.keys(quotation.payment_terms).length ? (
              <TermsValue value={quotation.payment_terms} />
            ) : (
              "No additional conditions"
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** D220: a quotation comes only once Terrax Media has approved the campaign. */
const beforeApproval: Record<string, string> = {
  draft:
    "Your quotation comes after approval. Send your campaign for review; once Terrax Media approves it, you can request your quotation here.",
  rejected:
    "Your quotation comes after approval. Send your campaign for review; once Terrax Media approves it, you can request your quotation here.",
  pending_review:
    "Terrax Media is reviewing your campaign. Once it is approved, you can request your quotation here.",
};

export function CommercialPanel({
  campaignId,
  campaignStatus,
  commercial,
  guarantee,
  error,
}: {
  campaignId: string;
  /** The campaign's shown status; quotation steps are open while approved, active or paused. */
  campaignStatus: string;
  commercial: Commercial;
  /** The accepted guarantee's car-days so far; missing when they couldn't be read. */
  guarantee?: GuaranteeCount;
  error?: string;
}) {
  const open = ["approved", "active", "paused"].includes(campaignStatus);
  const asked = commercial.quote_request?.request_details.guarantee === true;
  const [wantsGuarantee, setWantsGuarantee] = useState(false);
  const latest = commercial.revisions.at(-1);
  const [requestState, requestAction, requesting] = useActionState(
    requestQuoteAction,
    initialState,
  );
  const [acceptState, acceptAction, accepting] = useActionState(acceptQuoteAction, initialState);
  const [waiverState, waiverAction, waiving] = useActionState(
    acceptExpeditedWaiverAction,
    initialState,
  );
  const acceptedTerms = commercial.terms ?? acceptState.acceptedTerms;
  return (
    <>
      <Panel className="mt-6 p-6">
        <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-xl font-semibold">Quotation and payments</h2>
            <p className="micro text-muted mt-1">Your quotation, payment and production status</p>
          </div>
          {acceptedTerms ? (
            <StatusChip tone="green">Accepted</StatusChip>
          ) : !latest && commercial.quote_request ? (
            <StatusChip tone="default">Quotation requested</StatusChip>
          ) : null}
        </div>
        {error ? <p className="text-coral mb-4 text-sm">{error}</p> : null}
        {[requestState, acceptState, waiverState].map((state, index) =>
          state.error || (state.done && (index !== 0 || !latest)) ? (
            <p
              key={index}
              role={state.error ? "alert" : "status"}
              className={`${state.error ? "text-coral" : "text-green"} mb-4 text-sm`}
            >
              {state.error ?? `✓ ${state.done}`}
            </p>
          ) : null,
        )}
        {beforeApproval[campaignStatus] ? (
          <p className="text-muted text-sm">{beforeApproval[campaignStatus]}</p>
        ) : null}
        {open && !commercial.quote_request && !requestState.done ? (
          <form
            action={requestAction}
            className="grid gap-3"
            onSubmit={(event) => {
              // Submitting by hand stops React emptying the notes when the request is refused.
              // `action` stays so the form still posts, never a GET, before the script loads.
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              startTransition(() => requestAction(data));
            }}
          >
            <input type="hidden" name="campaign_id" value={campaignId} />
            <input
              name="notes"
              aria-label="Quotation notes"
              placeholder={
                wantsGuarantee
                  ? "How many cars and days do you have in mind?"
                  : "Timing or production notes"
              }
              className="border-edge bg-raised h-11 w-full rounded-lg border px-3.5 text-sm"
            />
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                name="guarantee"
                className="mt-1"
                checked={wantsGuarantee}
                onChange={(event) => setWantsGuarantee(event.target.checked)}
              />
              <span>
                Guarantee the number of cars and days. At least {MIN_GUARANTEED_CARS} cars. This
                doubles the price.
              </span>
            </label>
            <Button type="submit" className="justify-self-start" disabled={requesting}>
              {requesting ? "Requesting…" : "Request custom quotation"}
            </Button>
          </form>
        ) : null}
        {acceptedTerms ? (
          <QuotationFacts
            quotation={acceptedTerms}
            asked={asked}
            accepted
            status={campaignStatus}
            count={guarantee}
          />
        ) : latest ? (
          <>
            <QuotationFacts
              quotation={latest}
              asked={asked}
              accepted={false}
              status={campaignStatus}
            />
            {open && !commercial.guarantee_fits ? (
              <p className="border-edge mt-4 border-t pt-4 text-sm">
                You can&apos;t accept this quotation any more: it guarantees more days than your
                campaign has left. {contactUs} for a new quotation.
              </p>
            ) : open ? (
              <form action={acceptAction} className="border-edge mt-4 border-t pt-4">
                <input type="hidden" name="campaign_id" value={campaignId} />
                <input type="hidden" name="revision_id" value={latest.id} />
                <label className="flex items-start gap-3 text-sm">
                  <input type="checkbox" name="confirmed" required className="mt-1" />
                  <span>
                    I reviewed the scope, every line item, production cost, tax, exact total,
                    payment arrangement, dates and conditions for revision {latest.revision_number}.
                  </span>
                </label>
                <Button type="submit" className="mt-3" disabled={accepting}>
                  {accepting ? "Accepting…" : "Accept these exact terms"}
                </Button>
              </form>
            ) : null}
          </>
        ) : commercial.quote_request ? (
          <div className="text-muted grid gap-2 text-sm">
            {requestState.done ? null : (
              <p>
                {open || beforeApproval[campaignStatus]
                  ? "Your request has been received. Our team will prepare a quotation for you to review here."
                  : "This campaign is closed, so this quotation request is closed too."}
              </p>
            )}
            {asked ? <p>You asked us to guarantee the number of cars and days.</p> : null}
          </div>
        ) : null}
        {acceptedTerms ? (
          <div className="border-edge mt-5 grid gap-4 border-t pt-5 md:grid-cols-3">
            <div>
              <p className="micro text-muted">Production</p>
              <p className="mt-1 text-sm">
                {commercial.production_start
                  ? `Started ${formatDate(commercial.production_start.started_at)}`
                  : "Not started yet"}
              </p>
            </div>
            <div>
              <p className="micro text-muted">Budget alerts</p>
              <p className="mt-1 text-sm">
                We’ll email you if extra charges take you past your agreed price.
              </p>
            </div>
          </div>
        ) : null}
        {commercial.terms?.payment_class === "standard_prepaid" &&
        !commercial.waiver &&
        !commercial.production_start ? (
          <form action={waiverAction} className="border-edge mt-5 border-t pt-5">
            <input type="hidden" name="campaign_id" value={campaignId} />
            <label className="flex items-start gap-3 text-sm">
              <input type="checkbox" required className="mt-1" />
              <span>{commercial.expedited_waiver_copy.accepted_wording}</span>
            </label>
            <input
              type="hidden"
              name="wording_version"
              value={commercial.expedited_waiver_copy.wording_version}
            />
            <input
              type="hidden"
              name="accepted_wording"
              value={commercial.expedited_waiver_copy.accepted_wording}
            />
            <input
              type="hidden"
              name="accepted_wording_hash"
              value={commercial.expedited_waiver_copy.accepted_wording_hash}
            />
            <Button type="submit" variant="ghost" className="mt-3" disabled={waiving}>
              {waiving ? "Saving…" : "Agree to an earlier production start"}
            </Button>
          </form>
        ) : null}
      </Panel>
      <Link
        href="/advertiser/billing"
        className="text-green mt-5 inline-block text-sm font-medium hover:underline"
      >
        View invoices and payments in Billing
      </Link>
    </>
  );
}
