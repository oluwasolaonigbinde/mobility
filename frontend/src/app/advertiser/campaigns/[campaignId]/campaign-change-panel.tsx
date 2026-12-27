"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import type { components } from "@/lib/api/schema";
import { cx } from "@/lib/cx";
import { formatDate, formatMoney } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Done } from "@/components/ui/done";
import { Field, TextareaField } from "@/components/ui/field";
import { StatusChip } from "@/components/ui/status-chip";
import { carDays, guaranteeWords, type Guarantee } from "@/lib/campaigns/guarantee";
import { advertiserStatus } from "@/lib/status/advertiser";
import {
  confirmCampaignChangeAction,
  previewCampaignChangeAction,
  type CampaignReviewActionState,
} from "./actions";

type ChangeRequest = components["schemas"]["AdvertiserCampaignChangeRead"];

const initialState: CampaignReviewActionState = {};

const outcomeCopy = {
  apply_now: "This change applies as soon as you confirm it.",
  await_review: "After confirmation, Terrax Media must review this change before it can apply.",
  await_funding: "After confirmation, Terrax Media must finish this change before it applies.",
} as const;

const fieldLabel: Record<string, string> = {
  budget_amount: "Total budget",
  daily_budget_amount: "Daily budget",
  start_at: "Start",
  end_at: "End",
};

/** One campaign value as the page shows it: money, a date, or "Not set". */
function shown(field: string, value: unknown, currency: string): string {
  if (value === null || value === undefined) return "Not set";
  if (field.endsWith("budget_amount")) return formatMoney(String(value), currency);
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value))
    return formatDate(value);
  return String(value);
}

export function CampaignChangePanel({
  campaignId,
  clientRequestId,
  currency,
  current,
  requests,
  guarantee,
  editable = true,
  amountOwed,
}: {
  campaignId: string;
  clientRequestId: string;
  currency: string;
  /** What the campaign has now, so the person sees what they are changing. */
  current: Record<
    "budget_amount" | "daily_budget_amount" | "start_at" | "end_at",
    string | null | undefined
  >;
  requests: ChangeRequest[];
  /** What the accepted quotation still guarantees. */
  guarantee?: Guarantee;
  /** False outside approved/active/paused, where the server refuses new changes. */
  editable?: boolean;
  /** What is still to pay of the campaign's price; missing when it couldn't be read. */
  amountOwed?: string;
}) {
  const waitsForPayment =
    Number(amountOwed ?? 0) > 0
      ? `This change can go ahead once your campaign is paid in full. ${formatMoney(amountOwed, currency)} is still to pay.`
      : null;
  const [open, setOpen] = useState(false);
  const [commandId, setCommandId] = useState(clientRequestId);
  const [formRevision, setFormRevision] = useState(0);
  const [clearedPreviewCommandId, setClearedPreviewCommandId] = useState<string>();
  const [confirmedRequests, setConfirmedRequests] = useState<ChangeRequest[]>([]);
  const recordedConfirmation = useRef<string | undefined>(undefined);
  const [previewState, previewAction, previewPending] = useActionState(
    async (state: CampaignReviewActionState & { formRevision?: number }, form: FormData) => ({
      ...(await previewCampaignChangeAction(state, form)),
      formRevision: Number(form.get("form_revision")),
    }),
    initialState as CampaignReviewActionState & { formRevision?: number },
  );
  const [confirmState, confirmAction, confirmPending] = useActionState(
    confirmCampaignChangeAction,
    initialState,
  );
  useEffect(() => {
    const confirmed = confirmState.confirmedRequest;
    if (!confirmed || !confirmState.commandId || recordedConfirmation.current === confirmed.id)
      return;
    recordedConfirmation.current = confirmed.id;
    setClearedPreviewCommandId(confirmState.commandId);
    setConfirmedRequests((current) => [
      confirmed,
      ...current.filter((item) => item.id !== confirmed.id),
    ]);
    setCommandId(crypto.randomUUID());
    setOpen(false);
  }, [confirmState.commandId, confirmState.confirmedRequest]);

  const previewIsCurrent =
    Boolean(previewState.commandId) &&
    previewState.commandId !== clearedPreviewCommandId &&
    previewState.formRevision === formRevision;
  const proposal = previewIsCurrent ? previewState.proposal : undefined;
  const preview = previewIsCurrent ? previewState.preview : undefined;
  const currentConfirmation = confirmState.confirmedRequest;
  const localRequests = currentConfirmation
    ? [
        currentConfirmation,
        ...confirmedRequests.filter((item) => item.id !== currentConfirmation.id),
      ]
    : confirmedRequests;
  const visibleRequests = [
    ...localRequests,
    ...requests.filter((item) => !localRequests.some((confirmed) => confirmed.id === item.id)),
  ];
  const now = (field: keyof typeof current) =>
    current[field] ? `Now ${shown(field, current[field], currency)}` : "Not set now";
  return (
    <section
      aria-label="Change budget or dates"
      className={open || visibleRequests.length || confirmState.done ? "basis-full" : undefined}
    >
      {editable && !open ? (
        <Button variant="ghost" onClick={() => setOpen(true)}>
          Change budget or dates
        </Button>
      ) : null}
      {editable && open ? (
        <h2 className="font-display mb-4 text-lg font-semibold">Change budget or dates</h2>
      ) : null}
      {editable && open ? (
        <form
          key={commandId}
          action={previewAction}
          onSubmit={(event) => {
            // Submitting by hand stops React emptying the form when the preview is refused.
            // `action` stays so the form still posts, never a GET, before the script loads.
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            startTransition(() => previewAction(data));
          }}
          onChange={() => setFormRevision((revision) => revision + 1)}
          className="grid gap-4 md:grid-cols-2"
        >
          <input type="hidden" name="form_revision" value={formRevision} />
          <input type="hidden" name="campaign_id" value={campaignId} />
          <input type="hidden" name="client_request_id" value={commandId} />
          <Field
            label="Total budget"
            hint={now("budget_amount")}
            name="budget_amount"
            inputMode="decimal"
          />
          <Field
            label="Daily budget"
            hint={now("daily_budget_amount")}
            name="daily_budget_amount"
            inputMode="decimal"
          />
          <Field
            label="New start, Nigeria time (WAT)"
            hint={now("start_at")}
            name="start_at"
            type="datetime-local"
          />
          <Field
            label="New end, Nigeria time (WAT)"
            hint={now("end_at")}
            name="end_at"
            type="datetime-local"
          />
          {guarantee ? (
            <p className="text-sm md:col-span-2">
              We guarantee {guaranteeWords(guarantee)}. That changes only if your new dates make the
              whole campaign, from its first day to its last, shorter than{" "}
              {guarantee.days === 1 ? "1 day" : `${guarantee.days} days`}. Then we guarantee only as
              many days as it lasts, also if you make it longer again. The price stays the same.
            </p>
          ) : null}
          <div className="md:col-span-2">
            <TextareaField
              label="Reason"
              name="reason"
              required
              maxLength={1000}
              className="min-h-20"
            />
          </div>
          <div className="grid justify-items-start gap-3 md:col-span-2">
            <Button type="submit" variant={preview ? "ghost" : "primary"} disabled={previewPending}>
              {previewPending ? "Checking…" : "Preview change"}
            </Button>
            {previewState.error ? (
              <p role="alert" className="text-coral text-sm">
                {previewState.error}
              </p>
            ) : null}
          </div>
        </form>
      ) : null}
      {confirmState.done && !confirmState.error ? (
        <Done className="mt-4">{confirmState.done}</Done>
      ) : null}
      {editable && open && preview && proposal ? (
        <div className="border-edge mt-6 border-t pt-5" aria-label="Change preview">
          <dl className="grid gap-3 text-sm md:grid-cols-2">
            {Object.entries(preview.after)
              .filter(([field, value]) => value !== preview.before[field])
              .map(([field, value]) => (
                <div key={field}>
                  <dt className="font-medium">{fieldLabel[field] ?? "Other change"}</dt>
                  <dd className="mt-1 break-words">
                    From {shown(field, preview.before[field], currency)} to{" "}
                    <span className="font-semibold">{shown(field, value, currency)}</span>
                  </dd>
                </div>
              ))}
          </dl>
          <p className="mt-4 text-sm">
            {(preview.outcome === "await_funding" ? waitsForPayment : null) ??
              outcomeCopy[preview.outcome as keyof typeof outcomeCopy] ??
              "Cardvert will recheck this change when you confirm."}
          </p>
          {preview.guarantee_after ? (
            <p className="mt-4 text-sm">
              With these dates we guarantee {guaranteeWords(preview.guarantee_after)} (
              {carDays(preview.guarantee_after.cars * preview.guarantee_after.days)}). The price
              stays the same.
            </p>
          ) : null}
          <form action={confirmAction} className="mt-4 grid justify-items-start gap-3">
            <input type="hidden" name="campaign_id" value={campaignId} />
            <input
              type="hidden"
              name="client_request_id"
              value={previewState.commandId ?? commandId}
            />
            <input type="hidden" name="source_sha256" value={preview.source_sha256} />
            <input type="hidden" name="preview_sha256" value={preview.preview_sha256} />
            <input type="hidden" name="budget_amount" value={proposal.budgetAmount ?? ""} />
            <input
              type="hidden"
              name="daily_budget_amount"
              value={proposal.dailyBudgetAmount ?? ""}
            />
            <input type="hidden" name="start_at" value={proposal.startAt ?? ""} />
            <input type="hidden" name="end_at" value={proposal.endAt ?? ""} />
            <input type="hidden" name="reason" value={proposal.reason} />
            <Button type="submit" disabled={confirmPending}>
              {confirmPending ? "Confirming…" : "Confirm change"}
            </Button>
            {confirmState.error ? (
              <p role="alert" className="text-coral text-sm">
                {confirmState.error}
              </p>
            ) : null}
          </form>
        </div>
      ) : null}
      {visibleRequests.length ? (
        <ol
          aria-label="Your change requests"
          className={cx(
            "divide-edge/60 border-edge divide-y",
            editable || confirmState.done ? "mt-5 border-t" : "[&>li:first-child]:pt-0",
          )}
        >
          {visibleRequests.map((request) => (
            <li key={request.id} className="py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <StatusChip
                  tone={
                    request.status === "applied"
                      ? "green"
                      : request.status === "rejected"
                        ? "coral"
                        : request.campaign_ended_first
                          ? "default"
                          : "amber"
                  }
                >
                  {request.campaign_ended_first ? "Not applied" : advertiserStatus(request.status)}
                </StatusChip>
                <span className="text-muted text-sm">{formatDate(request.created_at)}</span>
              </div>
              {request.classifications.includes("free_extension") ? (
                <p className="mt-1 text-sm">
                  Extra time, free. New last day:{" "}
                  {shown("end_at", request.proposed_changes.end_at, currency)}.
                </p>
              ) : (
                <ul className="mt-1 text-sm">
                  {Object.entries(request.proposed_changes).map(([field, value]) => (
                    <li key={field}>
                      {fieldLabel[field] ?? "Other change"} to {shown(field, value, currency)}
                    </li>
                  ))}
                </ul>
              )}
              {request.campaign_ended_first ? (
                <p className="mt-1 text-sm">
                  The campaign ended before this change could be applied.
                </p>
              ) : request.status === "pending_funding" ? (
                <p className="mt-1 text-sm">
                  {waitsForPayment ??
                    `Terrax Media is finishing this change.${amountOwed === undefined ? "" : " There is nothing you need to do."}`}
                </p>
              ) : null}
              {request.review_reason ? (
                <p className="mt-1 text-sm">Decision: {request.review_reason}</p>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
