"use client";

import { startTransition, useActionState } from "react";
import Link from "next/link";
import { formatDate, formatDateTime, formatMoney } from "@/lib/format";
import type { components } from "@/lib/api/schema";
import { Button } from "@/components/ui/button";
import { Done } from "@/components/ui/done";
import { Field } from "@/components/ui/field";
import { StatusChip } from "@/components/ui/status-chip";
import { cx } from "@/lib/cx";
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

/** What every quotation says, first and in this order; other terms follow as recorded. */
const KNOWN_TERMS: Record<string, string> = {
  cars: "Cars",
  campaign_start_date: "Starts",
  campaign_end_date: "Ends",
};

function termLabel(key: string) {
  const known = KNOWN_TERMS[key];
  if (known) return known;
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
    const terms = value as Record<string, unknown>;
    const known = Object.keys(KNOWN_TERMS).filter((key) => key in terms);
    const entries = [
      ...known.map((key) => [key, terms[key]] as const),
      ...Object.entries(terms).filter(([key]) => !known.includes(key)),
    ];
    if (entries.length === 0) return <>None</>;
    return (
      <dl className="grid gap-1.5">
        {entries.map(([key, item]) => (
          <div key={key}>
            <dt className="text-muted text-sm">{termLabel(key)}</dt>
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
  return <>{String(value)}</>;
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
  const money = (amount: unknown) => formatMoney(String(amount), quotation.currency);
  const scope = Object.fromEntries(
    Object.entries(quotation.production_scope).filter(([key]) => key !== "guarantee"),
  );
  const lines = [
    ...quotation.line_items.map((item) => [String(item.description), item.amount]),
    ["Subtotal", quotation.net_amount],
    [`VAT ${formatVatRate(quotation.tax_rate)}`, quotation.tax_amount],
  ] as [string, unknown][];
  return (
    <div>
      <dl className="grid max-w-xl gap-2 text-sm">
        {lines.map(([label, amount], index) => (
          <div
            key={index}
            className={cx(
              "flex justify-between gap-4",
              index === quotation.line_items.length && "border-edge border-t pt-2",
            )}
          >
            <dt className="text-muted min-w-0 break-words">{label}</dt>
            <dd className="shrink-0">{money(amount)}</dd>
          </div>
        ))}
        <div className="border-edge flex justify-between gap-4 border-t pt-2 text-base font-semibold">
          <dt>Total</dt>
          <dd className="shrink-0">{money(quotation.gross_amount)}</dd>
        </div>
      </dl>
      <p className="text-muted mt-1 text-sm">
        Includes {money(quotation.production_cost_amount)} production cost
      </p>
      {closed(status) ? null : (
        <p className="mt-4 text-sm">Pay the full price before printing starts.</p>
      )}
      <GuaranteeFacts
        quotation={quotation}
        asked={asked}
        accepted={accepted}
        status={status}
        count={count}
      />
      {Object.keys(scope).length ? (
        <>
          <h3 className="mt-5 font-semibold">What we&apos;ll produce</h3>
          <div className="mt-2 text-sm break-words">
            <TermsValue value={scope} />
          </div>
        </>
      ) : null}
    </div>
  );
}

export function CommercialPanel({
  campaignId,
  campaignStatus,
  commercial,
  guarantee,
}: {
  campaignId: string;
  /** The campaign's shown status; quotation steps are open while approved, active or paused. */
  campaignStatus: string;
  commercial: Commercial;
  /** The accepted guarantee's car-days so far; missing when they couldn't be read. */
  guarantee?: GuaranteeCount;
}) {
  const open = ["approved", "active", "paused"].includes(campaignStatus);
  const asked = commercial.quote_request?.request_details.guarantee === true;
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
  const quotation = acceptedTerms ?? latest;
  // D220: a quotation comes only once Terrax Media has approved the campaign.
  const beforeApproval = ["draft", "rejected", "pending_review"].includes(campaignStatus);
  // While the campaign is approved, the page's next step says the quotation is being prepared.
  const requestNotes = commercial.quote_request
    ? [
        ["active", "paused"].includes(campaignStatus) &&
          !requestState.done &&
          "Terrax Media is preparing your quotation.",
        closed(campaignStatus) &&
          "This campaign is closed, so this quotation request is closed too.",
        asked && "You asked us to guarantee the number of cars and days.",
      ].filter((note) => note !== false)
    : [];
  return (
    <section aria-label="Quotation">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 not-last:mb-4">
        <h2 className="font-display min-w-0 text-lg font-semibold break-words">
          {quotation ? `Quotation ${quotation.quote_reference}` : "Quotation"}
        </h2>
        {acceptedTerms ? (
          <StatusChip tone="green">Accepted</StatusChip>
        ) : latest ? (
          open && commercial.guarantee_fits ? (
            <StatusChip tone="amber">For you to accept</StatusChip>
          ) : (
            <StatusChip>Not accepted</StatusChip>
          )
        ) : commercial.quote_request ? (
          <StatusChip>Requested</StatusChip>
        ) : null}
      </div>
      {[requestState, acceptState, waiverState].map((state, index) =>
        state.error ? (
          <p key={index} role="alert" className="text-coral mb-4 text-sm">
            {state.error}
          </p>
        ) : state.done && (index !== 0 || !latest) ? (
          <Done key={index} className="mb-4">
            {state.done}
          </Done>
        ) : null,
      )}
      {beforeApproval ? (
        <p className="text-muted text-sm">
          You can request a quotation once Terrax Media approves your campaign.
        </p>
      ) : null}
      {open && !commercial.quote_request && !requestState.done ? (
        <form
          action={requestAction}
          className="grid max-w-xl gap-4"
          onSubmit={(event) => {
            // Submitting by hand stops React emptying the notes when the request is refused.
            // `action` stays so the form still posts, never a GET, before the script loads.
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            startTransition(() => requestAction(data));
          }}
        >
          <input type="hidden" name="campaign_id" value={campaignId} />
          <Field
            label="Notes (optional)"
            hint="How many cars and days, and any dates to work around"
            name="notes"
          />
          <label className="flex items-start gap-3 text-sm">
            <input type="checkbox" name="guarantee" className="mt-1" />
            <span>
              Guarantee the number of cars and days. At least {MIN_GUARANTEED_CARS} cars. This
              doubles the price.
            </span>
          </label>
          <Button type="submit" className="justify-self-start" disabled={requesting}>
            {requesting ? "Requesting…" : "Request a quotation"}
          </Button>
        </form>
      ) : null}
      {quotation ? (
        <QuotationFacts
          quotation={quotation}
          asked={asked}
          accepted={Boolean(acceptedTerms)}
          status={campaignStatus}
          count={acceptedTerms ? guarantee : undefined}
        />
      ) : requestNotes.length ? (
        <div className="text-muted grid gap-2 text-sm">
          {requestNotes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      ) : null}
      {acceptedTerms || !latest || !open ? null : !commercial.guarantee_fits ? (
        <p className="border-edge mt-5 border-t pt-5 text-sm">
          You can&apos;t accept this quotation any more: it guarantees more days than your campaign
          has left. {contactUs} for a new quotation.
        </p>
      ) : (
        <form action={acceptAction} className="border-edge mt-5 border-t pt-5">
          <input type="hidden" name="campaign_id" value={campaignId} />
          <input type="hidden" name="revision_id" value={latest.id} />
          <label className="flex max-w-xl items-start gap-3 text-sm">
            <input type="checkbox" name="confirmed" required className="mt-1" />
            <span>
              I reviewed the scope, dates, every line item, production cost, tax, exact total and
              payment arrangement for revision {latest.revision_number}.
            </span>
          </label>
          <Button type="submit" className="mt-4" disabled={accepting}>
            {accepting ? "Accepting…" : "Accept quotation"}
          </Button>
        </form>
      )}
      {commercial.production_start ? (
        <p className="mt-5 text-sm">
          Production: started {formatDate(commercial.production_start.started_at)}
        </p>
      ) : acceptedTerms && !closed(campaignStatus) ? (
        <p className="mt-5 text-sm">Production: not started yet</p>
      ) : null}
      {open && commercial.printing_from ? (
        <form
          id="earlier-start"
          action={waiverAction}
          className="border-edge mt-5 scroll-mt-24 border-t pt-5"
        >
          <p className="mb-3 text-sm">
            Printing can start after {formatDateTime(commercial.printing_from)}. You can cancel for
            a refund until then.
          </p>
          <input type="hidden" name="campaign_id" value={campaignId} />
          <label className="flex max-w-xl items-start gap-3 text-sm">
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
    </section>
  );
}
