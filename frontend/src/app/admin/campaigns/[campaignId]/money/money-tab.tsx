import Link from "next/link";
import type { ReactNode } from "react";
import {
  ActionDialog,
  DialogField,
  MoreMenu,
  type MoreItem,
} from "@/components/staff/action-dialog";
import { Chip, type ChipTone } from "@/components/staff/chips";
import { DataTable, type Column } from "@/components/staff/data-table";
import { FiguresBand } from "@/components/staff/figures-band";
import { InfoDialog } from "@/components/staff/info-dialog";
import { Facts } from "@/components/staff/review-layout";
import { Empty, Unavailable } from "@/components/staff/states";
import { adminValueFailure } from "@/lib/api/admin-read";
import type { ApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { invoiceBalance } from "@/lib/billing/invoice-balance";
import { InvoiceDocument, watCalendarDate } from "@/lib/billing/invoice-document";
import { carDays, guaranteeWords, quotedGuarantee } from "@/lib/campaigns/guarantee";
import { vatRateToPercentage } from "@/lib/billing/vat-percentage";
import type { StaffAccess } from "@/lib/staff/access";
import { plural, shortDay } from "@/lib/staff/format";
import {
  changeDeadline,
  driverPayNeeded,
  isFreeExtension,
  isOwnDateChange,
  whoActsNext,
} from "@/lib/staff/campaign-changes";
import { moneyActions, type MoneyAction, type MoneyState } from "@/lib/staff/record-actions";
import {
  approveFundingAction,
  changePayTermsAction,
  creditSettlementAction,
  notReceivedAction,
  quotationAction,
  recordRefundAction,
  reverseAction,
} from "./actions";
import { chargedFor, invoiceState, receiptState } from "../../../finance/payments/query";
import { DesignMoney } from "./design-money";
import { GuaranteeFields } from "./guarantee-fields";
import {
  IssueInvoice,
  money,
  NotesMenu,
  NotesTable,
  plain,
  priceFacts,
  reasonField,
  RecordPayment,
  SectionHead,
  SEES,
} from "./parts";
import { RefundFields, type RefundPayment } from "./refund-fields";

type Campaign = components["schemas"]["AdminCampaignRead"];
type Commercial = components["schemas"]["AdminCampaignCommercialRead"];
type Invoice = components["schemas"]["InvoiceRead"];
type Revision = components["schemas"]["CampaignPayoutRuleRevisionRead"];
type Position = components["schemas"]["CampaignMoneyPositionRead"];
type RulesPage = components["schemas"]["CampaignPayoutRuleListResponse"];

/** A payment on the campaign; "unapplied" is an online payment no invoice needed. */
export type ReceiptRow = Pick<
  components["schemas"]["ReceiptListRow"],
  "id" | "observed_at" | "method" | "amount" | "currency"
> & {
  status: components["schemas"]["ReceiptListRow"]["status"] | "unapplied";
  /** The part of an online payment that went to no invoice, when the rest did. */
  leftOver?: string;
  /** Returning it would take back what paid an invoice still in use. */
  keepWhole?: boolean;
  /** The campaign's own price or a new design's; missing while it is not applied. */
  paidFor?: string;
};
type QueueRow = components["schemas"]["MoneyQueueRow"];

const paymentState = (status: ReceiptRow["status"]): { label: string; tone?: ChipTone } =>
  status === "unapplied" ? { label: "Not applied", tone: "gold" } : receiptState(status);
const PAYMENT_CLASS: Record<string, string> = {
  standard_prepaid: "Pay in advance",
  approved_corporate_credit: "Company credit",
};
/**
 * The cancellation's own list of payments a refund may come from; none when it is missing.
 * A payment split with another campaign is left out: refunding it here would take that
 * campaign's money off it too.
 */
function countedRefunds(position: Position | undefined) {
  return (position?.cancellation?.payments ?? []).filter(
    (item) => Number(item.refund_due) > 0 && !item.split,
  );
}

async function attempt<T>(read: () => Promise<{ data?: T }>): Promise<T | undefined> {
  try {
    return (await read()).data;
  } catch (error) {
    return adminValueFailure(error);
  }
}

/** The quotation's state from what the advertiser asked and Finance sent. */
export function quotationState(commercial: Commercial): MoneyState["quotation"] {
  if (commercial.terms) return "accepted";
  if (commercial.revisions.length) return "sent";
  return commercial.quote_request ? "requested" : "none";
}

/** The campaign's own newest invoice staff may see: never a draft, nor a new design's. */
export function issuedInvoice(commercial: Commercial): Invoice | undefined {
  return commercial.invoices
    .filter((invoice) => invoice.status !== "draft" && !invoice.design_change_id)
    .at(-1);
}

/**
 * The campaign Money tab: every advertiser money action, each only for a login with its
 * capability and only when the campaign is in the state it acts on. One main button.
 */
export async function MoneyTab({
  api,
  campaign,
  commercial,
  access,
  rules,
  invoiceId,
  paymentId,
}: {
  api: ApiClient;
  campaign: Campaign;
  commercial: Commercial | undefined;
  access: StaffAccess;
  /** An invoice a list linked to: it opens in its pop-up when it belongs to this campaign. */
  invoiceId?: string;
  /** A payment Received linked to: read by id, shown marked at the top of Payments. */
  paymentId?: string;
  /** The page's shared read of the pay rules, so the Money tab doesn't read them again. */
  rules?: () => Promise<{ data?: RulesPage }>;
}) {
  const here = `/admin/campaigns/${campaign.id}?tab=money`;
  const can = (capability: string) => access.can(capability);
  const cancelled = campaign.status === "cancelled";
  const closed = cancelled || campaign.status === "finished";

  const [receipts, picked, changes, count, toFund, dueBack, position, revisions, designs] =
    await Promise.all([
      attempt(() =>
        api.GET("/api/v1/admin/receipts", {
          params: { query: { campaign_id: campaign.id, limit: 100 } },
        }),
      ),
      // The server returns it only when it is allocated to this campaign, even past the first 100.
      paymentId
        ? attempt(() =>
            api.GET("/api/v1/admin/receipts", {
              params: { query: { campaign_id: campaign.id, receipt_id: paymentId, limit: 1 } },
            }),
          )
        : undefined,
      attempt(() =>
        api.GET("/api/v1/admin/campaign-change-requests/pending", {
          params: { query: { campaign_id: campaign.id, limit: 25 } },
        }),
      ),
      quotedGuarantee(commercial?.terms)
        ? attempt(() =>
            api.GET("/api/v1/admin/campaigns/{campaign_id}/guarantee", {
              params: { path: { campaign_id: campaign.id } },
            }),
          )
        : undefined,
      commercial?.terms && !closed && can("funding.approve")
        ? attempt(() =>
            api.GET("/api/v1/admin/money-queues", {
              params: { query: { queue: "to_fund", campaign_id: campaign.id, limit: 10 } },
            }),
          )
        : undefined,
      cancelled
        ? attempt(() =>
            api.GET("/api/v1/admin/money-queues", {
              params: { query: { queue: "refunds_due", campaign_id: campaign.id, limit: 10 } },
            }),
          )
        : undefined,
      closed
        ? attempt(() =>
            api.GET("/api/v1/admin/payout-batches/campaigns/{campaign_id}/position", {
              params: { path: { campaign_id: campaign.id }, query: { limit: 100 } },
            }),
          )
        : undefined,
      payTermsHistory(api, campaign.id, rules),
      attempt(() =>
        api.GET("/api/v1/admin/campaigns/{campaign_id}/design-changes", {
          params: { path: { campaign_id: campaign.id } },
        }),
      ).then((page) =>
        // Finance's part starts once the design is approved, and ends with an unpriced close.
        page?.items.filter((item) =>
          item.step === "closed" ? item.commercial_terms_id : item.quote_request_id,
        ),
      ),
    ]);

  if (!commercial)
    return (
      <div className="grid gap-6">
        <Figures />
        <Unavailable retryHref={here} />
      </div>
    );

  const quotation = quotationState(commercial);
  const invoice = issuedInvoice(commercial);
  // Only an issued invoice of this campaign opens from a link; any other id is ignored.
  const linked = invoiceId
    ? commercial.invoices.find((item) => item.id === invoiceId && item.status !== "draft")
    : undefined;
  const balance = invoice ? invoiceBalance(invoice) : undefined;
  // Free extra time needs no money while the advertiser's change of dates is still to be decided.
  const undecided = changes?.items.find(
    (item) =>
      item.status === "pending_admin" && !item.campaign_ended_first && isOwnDateChange(item),
  );
  const forFunding =
    changes?.items.filter(
      (item) => item.status === "pending_funding" && !item.campaign_ended_first,
    ) ?? [];
  // Funding tries them in this order and passes over any that can no longer apply.
  const canApply = forFunding.filter((item) => !item.out_of_date);
  const ready = canApply.filter((item) => !(undecided && isFreeExtension(item)));
  const waiting = ready[0];
  const outOfDate = !canApply.length && Boolean(forFunding.length);
  const seeChange = (
    <Link href={`/admin/campaigns/${campaign.id}?tab=changes`} className="staff-link">
      See change
    </Link>
  );
  const terms = commercial.terms;
  const latest = commercial.revisions.at(-1);
  const credit = (terms?.payment_class ?? latest?.payment_class) === "approved_corporate_credit";
  const marked = picked?.items.find((row) => row.id === paymentId);
  const leftOver = new Map(
    commercial.unapplied_receipts
      .filter((item) => item.partly_applied)
      .map((item) => [item.receipt_id, String(item.amount)]),
  );
  // An ended campaign's design that was never printed: the whole payment can go back.
  const returnable = new Set(
    closed
      ? designs?.filter((item) => item.close_block === "money_held").map((item) => item.id)
      : [],
  );
  const receiptRows: ReceiptRow[] = [
    // The payment a link named leads the list, marked; it is not listed twice.
    ...[
      ...(marked ? [marked] : []),
      ...(receipts?.items ?? []).filter((row) => row.id !== marked?.id),
    ].map((row) => ({
      ...row,
      leftOver: leftOver.get(row.id),
      keepWhole:
        leftOver.has(row.id) &&
        !row.campaigns.some((item) => returnable.has(item.design_change_id ?? "")),
      paidFor: row.campaigns
        .filter((item) => item.id === campaign.id)
        .map(chargedFor)
        .join(", "),
    })),
    ...commercial.unapplied_receipts
      .filter(
        (item) =>
          !item.partly_applied && !receipts?.items.some((row) => row.id === item.receipt_id),
      )
      .map((item) => ({
        id: item.receipt_id,
        observed_at: item.observed_at,
        method: "online" as const,
        amount: String(item.amount),
        currency: item.currency,
        status: item.status === "reversed" ? ("reversed" as const) : ("unapplied" as const),
      })),
  ];
  // Only the payments the server lists as counted with refund still due: never a guess.
  const refundPayments: RefundPayment[] = countedRefunds(position).map((item) => {
    const row = receiptRows.find((receipt) => receipt.id === item.receipt_id);
    return {
      receiptId: item.receipt_id,
      label: row
        ? `${shortDay(row.observed_at) ?? ""} ${plain(row.amount, row.currency)}`.trim()
        : plain(item.refund_due),
      due: String(item.refund_due),
      reversed: row?.status === "reversed",
    };
  });
  const owed = (kind: QueueRow["kind"]) =>
    dueBack?.items.find((row) => row.campaign_id === campaign.id && row.kind === kind);
  const settlementDue = owed("credit_settlement");
  const state: MoneyState = {
    status: campaign.status,
    quotation,
    invoiced: Boolean(invoice),
    issuingAvailable: commercial.issuing_available,
    balanceDue: Boolean(balance && Number(balance) > 0 && commercial.accepts_payments),
    fundingWaiting:
      !commercial.financial_authority ||
      Boolean(waiting) ||
      Boolean(toFund?.items.some((row) => row.campaign_id === campaign.id)),
    // Every invoice under the current terms reports the same confirmed, unreversed funding.
    fundingUsable:
      credit ||
      commercial.invoices.some(
        (item) =>
          item.status !== "draft" &&
          item.commercial_terms_id === terms?.id &&
          Number(item.funded_amount) > 0,
      ),
    creditSettlementDue: Boolean(settlementDue),
    // Company credit is settled, never refunded in cash.
    refundDue: Boolean(terms && !credit && refundPayments.length),
  };
  const { primary, applies } = moneyActions(can, state);
  const authority = commercial.financial_authority;

  type Look = "primary" | "secondary";
  const dialogs: Record<MoneyAction, (variant: Look) => ReactNode> = {
    write_quotation: (variant) => (
      <QuotationDialog
        campaign={campaign}
        commercial={commercial}
        label="Write quotation"
        variant={variant}
      />
    ),
    revise_quotation: (variant) => (
      <QuotationDialog
        campaign={campaign}
        commercial={commercial}
        label="Revise quotation"
        variant={variant}
      />
    ),
    issue_invoice: (variant) =>
      terms ? (
        <IssueInvoice campaignId={campaign.id} termsId={terms.id} price={terms} variant={variant} />
      ) : null,
    record_payment: (variant) =>
      invoice && balance ? (
        <RecordPayment invoice={invoice} balance={balance} variant={variant} />
      ) : null,
    approve_funding: (variant) => (
      <ActionDialog
        label="Approve funding"
        variant={variant}
        title="Approve funding"
        description={
          invoice ? (
            <Facts
              items={[{ label: "Received", value: money(invoice.funded_amount, invoice.currency) }]}
            />
          ) : undefined
        }
        confirmLabel="Approve"
        action={approveFundingAction}
        hidden={{
          campaign_id: campaign.id,
          payment_class: credit ? "approved_corporate_credit" : "standard_prepaid",
        }}
      >
        <DialogField
          label="Driver pay limit (₦)"
          hint={
            authority
              ? `The new total, not the amount to add. It is ${plain(authority.max_driver_liability, terms?.currency)} now.`
              : undefined
          }
        >
          <input
            name="max_driver_liability"
            inputMode="decimal"
            required
            // The total a waiting change needs, else the current limit, or empty: never 0.00.
            defaultValue={
              waiting?.driver_pay?.limit_needed_amount ?? authority?.max_driver_liability ?? ""
            }
          />
        </DialogField>
        {credit ? (
          <>
            <DialogField label="Credit amount (₦)">
              <input
                name="credit_limit"
                inputMode="decimal"
                required
                defaultValue={String(authority?.credit_limit ?? terms?.gross_amount ?? "")}
              />
            </DialogField>
            <DialogField label="Due on">
              <input
                name="due_on"
                type="date"
                required
                defaultValue={watCalendarDate(authority?.credit_due_at)}
              />
            </DialogField>
            <DialogField label="Credit terms">
              <textarea name="credit_terms" required maxLength={2000} />
            </DialogField>
          </>
        ) : null}
        {reasonField()}
      </ActionDialog>
    ),
    record_refund: (variant) =>
      terms ? (
        <ActionDialog
          label="Record refund"
          variant={variant}
          title="Record refund"
          confirmLabel="Record refund"
          action={recordRefundAction}
          hidden={{ campaign_id: campaign.id, commercial_terms_id: terms.id }}
        >
          <RefundFields payments={refundPayments} />
          <DialogField label="Bank reference">
            <input name="external_reference" required maxLength={255} />
          </DialogField>
          {reasonField(SEES)}
        </ActionDialog>
      ) : null,
    credit_settlement: (variant) =>
      terms ? (
        <ActionDialog
          label="Record credit payment"
          variant={variant}
          title="Record credit payment"
          confirmLabel="Record"
          action={creditSettlementAction}
          hidden={{ campaign_id: campaign.id, commercial_terms_id: terms.id }}
        >
          <DialogField label="Bank reference">
            <input name="external_reference" required maxLength={255} />
          </DialogField>
          {reasonField()}
        </ActionDialog>
      ) : null,
  };
  // The main step shows once, at the top; every other action sits in its own section.
  // Record refund belongs to Close-out, beside the refund due, so it never sits in the header.
  const headPrimary = primary === "record_refund" ? undefined : primary;
  const action = (name: MoneyAction) =>
    applies[name] && name !== primary ? dialogs[name]("secondary") : null;
  const refund = applies.record_refund
    ? dialogs.record_refund(primary === "record_refund" ? "primary" : "secondary")
    : null;

  return (
    <div className="grid gap-6">
      {headPrimary || campaign.pause?.kind === "budget" ? (
        <div className="staff-money-head">
          <p className="staff-head-line">
            {campaign.pause?.kind === "budget" && commercial.budget_check
              ? `Paused by budget: ${plain(commercial.budget_check.billing_spend_amount, commercial.budget_check.currency)} spent of ${plain(commercial.budget_check.campaign_budget_amount, commercial.budget_check.currency)}.`
              : campaign.pause?.kind === "budget"
                ? "Paused by budget."
                : null}
          </p>
          {headPrimary ? dialogs[headPrimary]("primary") : null}
        </div>
      ) : null}

      <Figures commercial={commercial} invoice={invoice} balance={balance} />

      {/* An ended or cancelled campaign: what is left to settle comes first. */}
      {closed ? (
        <CloseOut
          position={position}
          settlements={commercial.settlements}
          here={here}
          refund={refund}
        />
      ) : null}

      <section className="staff-surface" aria-labelledby="money-quotation">
        <SectionHead
          id="money-quotation"
          title="Quotation"
          chip={
            quotation !== "none" ? (
              <Chip tone={quotation === "accepted" ? "green" : "gold"}>
                {{ requested: "Requested", sent: "Sent", accepted: "Accepted" }[quotation]}
              </Chip>
            ) : undefined
          }
        >
          {action("write_quotation")}
          {action("revise_quotation")}
        </SectionHead>
        {!commercial.guarantee_fits && !closed ? (
          <p className="staff-note">
            The advertiser can&apos;t accept this quotation any more: it guarantees more days than
            the campaign has left. Finance must send a new one.
          </p>
        ) : null}
        <QuotationFacts commercial={commercial} count={count} />
      </section>

      <section className="staff-surface" aria-labelledby="money-invoice">
        <SectionHead
          id="money-invoice"
          title="Invoice"
          chip={
            invoice ? (
              // The server's own state for the invoice, the one the Invoices list shows.
              <Chip tone={invoiceState(invoice.state).tone}>
                {invoiceState(invoice.state).label}
              </Chip>
            ) : undefined
          }
        >
          {invoice ? (
            <InfoDialog
              label="Open invoice"
              title={invoice.invoice_number ?? "Invoice"}
              print
              openParam={linked?.id === invoice.id ? "invoice" : undefined}
            >
              <InvoiceDocument
                invoice={invoice}
                terms={terms ?? null}
                campaignName={campaign.name}
              />
            </InfoDialog>
          ) : null}
          {/* An earlier invoice a list linked to; a new design's opens in its own section. */}
          {linked && linked.id !== invoice?.id && !linked.design_change_id ? (
            <InfoDialog
              label={`Open ${linked.invoice_number ?? "invoice"}`}
              title={linked.invoice_number ?? "Invoice"}
              print
              openParam="invoice"
            >
              <InvoiceDocument
                invoice={linked}
                terms={linked.commercial_terms_id === terms?.id ? terms : null}
                campaignName={campaign.name}
              />
            </InfoDialog>
          ) : null}
          {action("issue_invoice")}
          {invoice && can("invoices.manage") ? <NotesMenu invoice={invoice} /> : null}
        </SectionHead>
        {invoice ? (
          <>
            {/* Total, received and owing are in the band above; not said twice. */}
            <Facts
              items={[
                {
                  label: "Number",
                  value: <span className="whitespace-nowrap">{invoice.invoice_number}</span>,
                },
                { label: "Issued", value: shortDay(invoice.issued_at) },
              ]}
            />
            <NotesTable invoice={invoice} />
          </>
        ) : terms && !commercial.issuing_available && !cancelled ? (
          <Empty>Terrax&apos;s invoice details are missing.</Empty>
        ) : (
          <Empty>No invoice yet.</Empty>
        )}
      </section>

      {!designs ? (
        <Unavailable retryHref={here}>Couldn&apos;t load new designs</Unavailable>
      ) : (
        designs.map((change) => (
          <DesignMoney
            key={change.id}
            change={change}
            campaign={campaign}
            invoice={commercial.invoices.find(
              (item) => item.design_change_id === change.id && item.status !== "draft",
            )}
            linked={linked?.design_change_id === change.id}
            issuingAvailable={commercial.issuing_available}
            can={can}
          />
        ))
      )}

      <section className="staff-surface" aria-labelledby="money-payments">
        <SectionHead id="money-payments" title="Payments">
          {action("record_payment")}
        </SectionHead>
        {receipts === undefined ? (
          <Unavailable retryHref={here} />
        ) : (
          <DataTable
            caption="Payments"
            rows={receiptRows}
            rowKey={(row) => row.id}
            empty={<Empty>No payments.</Empty>}
            marked={(row) => row.id === marked?.id}
            columns={paymentColumns({
              campaignId: campaign.id,
              can,
              markedId: marked?.id,
            })}
          />
        )}
      </section>

      {/* An ended or cancelled campaign without funding has nothing to say here. */}
      {terms && !(closed && !authority && !waiting) ? (
        <section className="staff-surface" aria-labelledby="money-funding">
          <SectionHead id="money-funding" title="Funding">
            {action("approve_funding")}
            {action("credit_settlement")}
          </SectionHead>
          {waiting ? (
            <p className="staff-note">
              {Number(waiting.driver_pay?.short_amount)
                ? `A change needs ${driverPayNeeded(waiting.driver_pay!, terms.currency)}. Approve it`
                : "The driver pay limit now covers a waiting change. Operations must apply it"}{" "}
              {changeDeadline(waiting)}, when the campaign ends.{" "}
              {ready.length > 1
                ? `${ready.length} changes are waiting and this one goes first. Each new total stands alone: don't add them up. `
                : null}
              {seeChange}
            </p>
          ) : undecided && canApply.length ? (
            <p className="staff-note">
              The advertiser asked to change the dates, and that goes first:{" "}
              {whoActsNext(undecided)}. Until then the free extra time needs no money. {seeChange}
            </p>
          ) : outOfDate ? (
            <p className="staff-note">
              A waiting change can no longer be applied: the campaign changed after it was
              requested. Operations must reject it. {seeChange}
            </p>
          ) : null}
          {authority ? (
            <Facts
              items={[
                {
                  label: "Funding",
                  value:
                    authority.authority_type === "approved_credit"
                      ? "Company credit"
                      : "Pay in advance",
                },
                // The driver pay limit is in the band above.
                ...(authority.authority_type === "approved_credit"
                  ? [{ label: "Credit due", value: shortDay(authority.credit_due_at) }]
                  : []),
              ]}
            />
          ) : (
            <Empty>No funding approved yet.</Empty>
          )}
        </section>
      ) : null}

      {closed && revisions?.length === 0 ? null : (
        <PayTerms
          campaignId={campaign.id}
          history={revisions}
          editable={!closed && can("pay_terms.manage")}
          here={here}
        />
      )}
    </div>
  );
}

function Figures({
  commercial,
  invoice,
  balance,
}: {
  commercial?: Commercial;
  invoice?: Invoice;
  balance?: string;
}) {
  const quoted = commercial?.terms ?? commercial?.revisions.at(-1);
  const dash = commercial ? "—" : undefined;
  return (
    <FiguresBand
      label="Campaign money"
      phone="list"
      figures={[
        { label: "Quoted", value: quoted ? money(quoted.gross_amount, quoted.currency) : dash },
        {
          label: "Invoiced",
          value: invoice ? money(invoice.effective_obligation_amount, invoice.currency) : dash,
        },
        {
          label: "Received",
          value: invoice ? money(invoice.funded_amount, invoice.currency) : dash,
        },
        {
          label: "Owing",
          value: invoice && balance ? money(balance, invoice.currency) : dash,
          note: commercial?.invoices.some((item) => item.design_change_id)
            ? "Campaign invoice only, not new designs"
            : undefined,
        },
        {
          label: "Driver pay limit",
          value: commercial?.financial_authority
            ? money(
                commercial.financial_authority.max_driver_liability,
                commercial.financial_authority.currency,
              )
            : dash,
          note: commercial?.financial_authority ? "Most that drivers can be owed" : undefined,
        },
      ]}
    />
  );
}

function advertiserNote({ quote_request }: Commercial): string | undefined {
  const note = quote_request?.request_details?.notes;
  return typeof note === "string" && note.trim() ? note.trim() : undefined;
}

function QuotationFacts({
  commercial,
  count,
}: {
  commercial: Commercial;
  /** The guarantee as it stands; missing when there is none or it couldn't be read. */
  count?: components["schemas"]["StaffCampaignGuaranteeRead"];
}) {
  const quote = commercial.terms ?? commercial.revisions.at(-1);
  const asked = advertiserNote(commercial);
  const guarantee = commercial.quote_request?.request_details?.guarantee === true;
  const agreed = quotedGuarantee(commercial.terms);
  if (!quote && !asked && !guarantee)
    return (
      <Empty>
        {commercial.quote_request
          ? "The advertiser asked for a quotation."
          : "No quotation asked for."}
      </Empty>
    );
  return (
    <Facts
      items={[
        ...(asked
          ? [
              {
                label: "Advertiser's note",
                value: <span className="whitespace-pre-line">{asked}</span>,
              },
            ]
          : []),
        ...(guarantee
          ? [{ label: "Advertiser asked for", value: "Guaranteed cars and days, at double price" }]
          : []),
        ...(quote
          ? [
              ...priceFacts(quote),
              ...(agreed ? [{ label: "Guaranteed now", value: guaranteedNow(agreed, count) }] : []),
              { label: "Payment", value: PAYMENT_CLASS[quote.payment_class] ?? "—" },
            ]
          : []),
      ]}
    />
  );
}

/** The server lowers the days once the advertiser makes the campaign shorter than them. */
function guaranteedNow(
  agreed: components["schemas"]["QuotationGuarantee"],
  count: components["schemas"]["StaffCampaignGuaranteeRead"] | undefined,
): string {
  if (!count) return "Couldn't load. Refresh the page to try again.";
  const now = `${guaranteeWords(count)} (${carDays(count.promised_car_days)})`;
  return count.days < agreed.days
    ? `${now}. It was ${plural(agreed.days, "day", "days")} before the advertiser shortened the campaign.`
    : now;
}

function QuotationDialog({
  campaign,
  commercial,
  label,
  variant,
}: {
  campaign: Campaign;
  commercial: Commercial;
  label: string;
  variant: "primary" | "secondary";
}) {
  const latest = commercial.revisions.at(-1);
  const request = commercial.quote_request;
  if (!request) return null;
  // The server writes a guarantee's own line again when the quotation is sent.
  const lines: Record<string, unknown>[] = latest?.line_items.length
    ? latest.line_items.filter((line) => line.code !== "GUARANTEE")
    : [{ code: "MEDIA", kind: "media", description: "", quantity: 1, unit_amount: "" }];
  if (!lines.some((line) => line.kind === "production"))
    lines.push({
      code: "PRINT",
      kind: "production",
      description: "Printing and fitting",
      quantity: 1,
      unit_amount: "",
    });
  const scope = latest?.production_scope ?? {};
  const guarantee = quotedGuarantee(latest);
  const note = advertiserNote(commercial);
  return (
    <ActionDialog
      label={label}
      variant={variant}
      title={`Quotation for ${campaign.name}`}
      description={
        note ? (
          <span className="whitespace-pre-line">Advertiser&apos;s note: {note}</span>
        ) : undefined
      }
      confirmLabel="Send quotation"
      action={quotationAction}
      hidden={{
        campaign_id: campaign.id,
        quote_request_id: request.id,
        currency: latest?.currency ?? campaign.currency,
        previous_production_scope: JSON.stringify(scope),
        previous_payment_terms: JSON.stringify(latest?.payment_terms ?? {}),
      }}
    >
      <DialogField label="Quote reference">
        <input
          name="quote_reference"
          required
          maxLength={120}
          defaultValue={latest?.quote_reference ?? `TX-${campaign.id.slice(0, 8).toUpperCase()}`}
        />
      </DialogField>
      {lines.map((line, index) => {
        const production = line.kind === "production";
        return (
          <fieldset key={index} className="staff-fieldset">
            <legend>{production ? "Printing and fitting (optional)" : "Campaign"}</legend>
            <input
              type="hidden"
              name="line_code"
              value={String(line.code ?? (production ? "PRINT" : "MEDIA"))}
            />
            <input type="hidden" name="line_kind" value={String(line.kind ?? "media")} />
            <input type="hidden" name="line_metadata" value={JSON.stringify(line.metadata ?? {})} />
            <DialogField label={production ? "What is made" : "Service"}>
              <input
                name="description"
                required={!production}
                maxLength={500}
                defaultValue={String(line.description ?? "")}
              />
            </DialogField>
            {production ? (
              <input type="hidden" name="quantity" value="1" />
            ) : (
              <DialogField label="Number of campaigns">
                <input
                  name="quantity"
                  type="number"
                  min={1}
                  required
                  defaultValue={String(line.quantity ?? 1)}
                />
              </DialogField>
            )}
            <DialogField label={production ? "Price before VAT (₦)" : "Price each before VAT (₦)"}>
              <input
                name="unit_amount"
                inputMode="decimal"
                required={!production}
                defaultValue={String(line.unit_amount ?? line.amount ?? "")}
              />
            </DialogField>
          </fieldset>
        );
      })}
      <DialogField label="VAT (%)">
        <input
          name="tax_percentage"
          inputMode="decimal"
          required
          defaultValue={vatRateToPercentage(latest?.tax_rate ?? "0.075") ?? ""}
        />
      </DialogField>
      <DialogField label="Starts">
        <input
          name="campaign_start_date"
          type="date"
          required
          defaultValue={String(scope.campaign_start_date ?? watCalendarDate(campaign.start_at))}
        />
      </DialogField>
      <DialogField label="Ends">
        <input
          name="campaign_end_date"
          type="date"
          required
          defaultValue={String(scope.campaign_end_date ?? watCalendarDate(campaign.end_at))}
        />
      </DialogField>
      <GuaranteeFields
        asked={latest ? Boolean(guarantee) : request.request_details.guarantee === true}
        guarantee={guarantee}
      />
      <DialogField label="How the advertiser pays">
        <select
          name="payment_class"
          required
          defaultValue={latest?.payment_class ?? "standard_prepaid"}
        >
          <option value="standard_prepaid">Pay in advance</option>
          <option value="approved_corporate_credit">Company credit</option>
        </select>
      </DialogField>
      <DialogField label="Payment terms">
        <textarea
          name="payment_terms"
          required
          maxLength={2000}
          defaultValue={latest ? String(latest.payment_terms.notes ?? "") : undefined}
        />
      </DialogField>
    </ActionDialog>
  );
}

function paymentColumns({
  campaignId,
  can,
  markedId,
}: {
  campaignId: string;
  can: (capability: string) => boolean;
  markedId?: string;
}): Column<ReceiptRow>[] {
  const items = (row: ReceiptRow): MoreItem[] => {
    const list: MoreItem[] = [];
    const receipt = { campaign_id: campaignId, receipt_id: row.id };
    if (["received", "unapplied"].includes(row.status) && can("receipts.manage"))
      list.push({
        kind: "dialog",
        label: "Reverse",
        title:
          `Reverse ${plain(row.amount, row.currency)} received ${shortDay(row.observed_at) ?? ""}?`.replace(
            " ?",
            "?",
          ),
        confirmLabel: "Reverse",
        tone: "danger",
        action: reverseAction,
        hidden: receipt,
        children: (
          <>
            <fieldset className="staff-fieldset">
              <legend>Why</legend>
              {row.keepWhole ? null : (
                <label className="staff-check">
                  <input type="radio" name="kind" value="refund" required />
                  Returned to the advertiser
                </label>
              )}
              <label className="staff-check">
                <input type="radio" name="kind" value="not_received" required />
                Never arrived
              </label>
            </fieldset>
            {reasonField(SEES)}
          </>
        ),
      });
    if (row.status === "reversed" && can("receipts.manage"))
      list.push({
        kind: "dialog",
        label: "Not received",
        title: "Mark as not received?",
        confirmLabel: "Mark as not received",
        tone: "danger",
        action: notReceivedAction,
        hidden: receipt,
        children: reasonField(SEES),
      });
    return list;
  };
  return [
    {
      key: "date",
      header: "Date",
      cell: (row) => (
        <span className="staff-num">
          {row.id === markedId ? <span className="sr-only">The payment you opened: </span> : null}
          {shortDay(row.observed_at) ?? "—"}
        </span>
      ),
    },
    { key: "for", header: "For", cell: (row) => row.paidFor || "—" },
    {
      key: "how",
      header: "How",
      cell: (row) => (row.method === "online" ? "Online" : "Bank transfer"),
    },
    {
      key: "status",
      header: "Status",
      cell: (row) => (
        <Chip tone={paymentState(row.status).tone}>{paymentState(row.status).label}</Chip>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      align: "end",
      cell: (row) => (
        <>
          {money(row.amount, row.currency)}
          {row.leftOver && row.status === "received" ? (
            <span className="staff-sub">
              {plain(row.leftOver, row.currency)} left over, return it outside Cardvert
            </span>
          ) : null}
        </>
      ),
    },
    {
      key: "actions",
      header: "Action",
      align: "end",
      cell: (row) => (
        <MoreMenu
          label={`More actions for the ${shortDay(row.observed_at) ?? ""} payment`}
          items={items(row)}
        />
      ),
    },
  ];
}

async function payTermsHistory(
  api: ApiClient,
  campaignId: string,
  shared?: () => Promise<{ data?: RulesPage }>,
): Promise<Revision[] | undefined> {
  // The page's own read of the rules when it has one, so the list is read once.
  const rules = await attempt(
    () =>
      shared?.() ??
      api.GET("/api/v1/admin/campaigns/{campaign_id}/payout-rules", {
        params: { path: { campaign_id: campaignId }, query: { limit: 100 } },
      }),
  );
  if (!rules) return undefined;
  const rule = rules.items.find((item) => item.status === "active");
  if (!rule) return [];
  const page = await attempt(() =>
    api.GET("/api/v1/admin/campaigns/{campaign_id}/payout-rules/{rule_id}/revisions", {
      params: { path: { campaign_id: campaignId, rule_id: rule.id }, query: { limit: 50 } },
    }),
  );
  return page?.items;
}

/** The pay in effect now: the newest revision that has started. */
export function currentPay(history: Revision[], now = Date.now()) {
  return history
    .filter((revision) => Date.parse(revision.effective_from) <= now)
    .sort((a, b) => Date.parse(b.effective_from) - Date.parse(a.effective_from))[0];
}

function PayTerms({
  campaignId,
  history,
  editable,
  here,
}: {
  campaignId: string;
  history: Revision[] | undefined;
  editable: boolean;
  here: string;
}) {
  const now = history ? currentPay(history) : undefined;
  return (
    <section className="staff-surface" aria-labelledby="money-pay-terms">
      <SectionHead id="money-pay-terms" title="Pay terms">
        {editable && history ? (
          <ActionDialog
            variant="secondary"
            label={now ? "Change pay terms" : "Set pay terms"}
            title={now ? "Change pay terms" : "Set pay terms"}
            description="Drivers keep the pay they accepted."
            confirmLabel="Publish"
            action={changePayTermsAction}
            hidden={{ campaign_id: campaignId }}
          >
            <DialogField
              label="Weekly amount (₦)"
              hint="For 40 hours in the campaign area. Fewer hours pay a share."
            >
              <input name="weekly_amount_naira" inputMode="decimal" required />
            </DialogField>
            <DialogField label="Starts">
              <input name="effective_from" type="datetime-local" required />
            </DialogField>
            {reasonField()}
          </ActionDialog>
        ) : null}
      </SectionHead>
      {history === undefined ? (
        <Unavailable retryHref={here} />
      ) : (
        <>
          {now ? (
            <p className="staff-head-line staff-section-pad">
              {plain(String(now.weekly_amount_naira), now.currency)} a week for 40 hours in the
              campaign area.
            </p>
          ) : null}
          <DataTable
            caption="Pay history"
            rows={history}
            rowKey={(row) => row.id}
            empty={<Empty>No pay terms yet.</Empty>}
            columns={[
              {
                key: "from",
                header: "From",
                cell: (row) => <span className="staff-num">{shortDay(row.effective_from)}</span>,
              },
              {
                key: "rate",
                header: "Weekly amount",
                align: "end",
                cell: (row) => money(String(row.weekly_amount_naira), row.currency),
              },
              {
                key: "reason",
                header: "Reason",
                cell: (row) => <span className="staff-clip">{row.reason}</span>,
              },
            ]}
          />
        </>
      )}
    </section>
  );
}

function CloseOut({
  position,
  settlements,
  here,
  refund,
}: {
  position: Position | undefined;
  settlements: Commercial["settlements"];
  here: string;
  /** Record refund, when it applies: beside the refund due. */
  refund?: ReactNode;
}) {
  const cancellation = position?.cancellation;
  // Campaign money is in one currency; the campaign total uses the rows' own.
  const currency = position?.items[0]?.currency ?? cancellation?.currency;
  return (
    <section className="staff-surface" aria-labelledby="money-close-out">
      <SectionHead id="money-close-out" title="Close-out">
        {refund}
      </SectionHead>
      {!position ? (
        <Unavailable retryHref={here} />
      ) : (
        <>
          <Facts
            items={[
              // Every driver's, not only the rows shown: the server's own figure.
              { label: "Driver pay not yet paid", value: money(position.unpaid_amount, currency) },
              ...(cancellation
                ? [
                    {
                      label: "Refund due",
                      value:
                        cancellation.refund_still_due === null
                          ? undefined
                          : money(String(cancellation.refund_still_due), cancellation.currency),
                    },
                    ...(cancellation.owed_back !== null && Number(cancellation.owed_back) > 0
                      ? [
                          {
                            // Refunds paid on payments that never arrived: the advertiser repays them.
                            label: "Owed back by the advertiser",
                            value: money(String(cancellation.owed_back), cancellation.currency),
                          },
                        ]
                      : []),
                  ]
                : []),
            ]}
          />
          {(cancellation?.payments ?? []).some(
            (item) => item.split && Number(item.refund_due) > 0,
          ) ? (
            <p className="staff-note">
              A payment that also paid for another campaign can&apos;t be refunded here.
            </p>
          ) : null}
          <DataTable
            caption="Driver pay on this campaign"
            rows={position.items}
            rowKey={(row) => `${row.driver_profile_id}:${row.currency}`}
            empty={<Empty>No driver pay on this campaign.</Empty>}
            columns={[
              {
                key: "driver",
                header: "Driver",
                cell: (row) => (
                  <Link href={`/admin/drivers/${row.driver_profile_id}`} className="staff-row-link">
                    {row.driver_name}
                  </Link>
                ),
              },
              {
                key: "earned",
                header: "Earned",
                align: "end",
                cell: (row) => money(String(row.earned_net), row.currency),
              },
              {
                key: "paid",
                header: "Paid",
                align: "end",
                cell: (row) => money(String(row.cash_paid), row.currency),
              },
              {
                key: "unpaid",
                header: "Not yet paid",
                align: "end",
                // The server's figure: earned less cash paid and recovery offsets, never below zero.
                cell: (row) => money(row.unpaid_amount, row.currency),
              },
            ]}
          />
          {position.total > position.items.length ? (
            <p className="staff-head-line staff-section-pad">
              Showing {position.items.length} of {plural(position.total, "driver", "drivers")}.
            </p>
          ) : null}
          {settlements.length ? (
            <>
              <h3 className="staff-panel-head text-[0.9375rem] font-semibold">Refunds</h3>
              <DataTable
                caption="Refunds"
                rows={settlements}
                rowKey={(row) => row.id}
                empty={null}
                columns={[
                  {
                    key: "date",
                    header: "Date",
                    cell: (row) => <span className="staff-num">{shortDay(row.recorded_at)}</span>,
                  },
                  {
                    key: "kind",
                    header: "Kind",
                    cell: (row) =>
                      row.disposition === "credit_settlement_recorded"
                        ? "Credit payment"
                        : "Refund",
                  },
                  {
                    key: "reference",
                    header: "Bank reference",
                    cell: (row) => row.external_reference,
                  },
                  {
                    key: "amount",
                    header: "Amount",
                    align: "end",
                    cell: (row) => money(String(row.amount), row.currency),
                  },
                ]}
              />
            </>
          ) : null}
        </>
      )}
    </section>
  );
}
