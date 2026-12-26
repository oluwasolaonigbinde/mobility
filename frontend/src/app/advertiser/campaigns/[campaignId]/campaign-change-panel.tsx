"use client";

import { startTransition, useActionState, useEffect, useRef, useState } from "react";
import type { components } from "@/lib/api/schema";
import { formatDate, formatMoney } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/panel";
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
  apply_now: "This change can apply as soon as you confirm it.",
  await_review: "After confirmation, Terrax Media must review this change before it can apply.",
  await_funding: "After confirmation, Terrax Media must finish this change before it applies.",
} as const;

const fieldLabel: Record<string, string> = {
  budget_amount: "Total budget",
  daily_budget_amount: "Daily budget",
  start_at: "Start",
  end_at: "End",
};

function exactValue(value: unknown): string {
  if (value === null || value === undefined) return "Not set";
  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}(?:T|$)/.test(value))
    return formatDate(value);
  return String(value);
}

export function CampaignChangePanel({
  campaignId,
  clientRequestId,
  currency,
  requests,
  guarantee,
  editable = true,
  amountOwed,
}: {
  campaignId: string;
  clientRequestId: string;
  currency: string;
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
  return (
    <Panel className="mt-6 p-6" aria-label="Campaign changes">
      <div className="mb-5">
        <h2 className="font-display text-xl font-semibold">Campaign changes</h2>
        <p className="text-muted mt-1 text-sm">
          {editable ? "Request a budget or date change." : "Earlier requests are listed below."}
        </p>
      </div>
      {editable ? (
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
          className="grid gap-3 md:grid-cols-2"
        >
          <input type="hidden" name="form_revision" value={formRevision} />
          <input type="hidden" name="campaign_id" value={campaignId} />
          <input type="hidden" name="client_request_id" value={commandId} />
          <label className="text-sm">
            <span className="micro text-muted">Total budget</span>
            <input
              name="budget_amount"
              inputMode="decimal"
              placeholder={`Amount in ${currency}`}
              className="border-edge bg-raised mt-1 h-11 w-full rounded-lg border px-3.5"
            />
          </label>
          <label className="text-sm">
            <span className="micro text-muted">Daily budget</span>
            <input
              name="daily_budget_amount"
              inputMode="decimal"
              placeholder={`Amount in ${currency}`}
              className="border-edge bg-raised mt-1 h-11 w-full rounded-lg border px-3.5"
            />
          </label>
          <label className="text-sm">
            <span className="micro text-muted">New start, Nigeria time (WAT)</span>
            <input
              name="start_at"
              type="datetime-local"
              className="border-edge bg-raised mt-1 h-11 w-full rounded-lg border px-3.5"
            />
          </label>
          <label className="text-sm">
            <span className="micro text-muted">New end, Nigeria time (WAT)</span>
            <input
              name="end_at"
              type="datetime-local"
              className="border-edge bg-raised mt-1 h-11 w-full rounded-lg border px-3.5"
            />
          </label>
          {guarantee ? (
            <p className="text-sm md:col-span-2">
              We guarantee {guaranteeWords(guarantee)}. That changes only if your new dates make the
              whole campaign, from its first day to its last, shorter than{" "}
              {guarantee.days === 1 ? "1 day" : `${guarantee.days} days`}. Then we guarantee only as
              many days as it lasts, also if you make it longer again. The price stays the same.
            </p>
          ) : null}
          <label className="text-sm md:col-span-2">
            <span className="micro text-muted">Reason</span>
            <textarea
              name="reason"
              required
              maxLength={1000}
              className="border-edge bg-raised mt-1 min-h-20 w-full rounded-lg border px-3.5 py-2"
              placeholder="Explain why this change is needed"
            />
          </label>
          <div className="flex items-center justify-between gap-3 md:col-span-2">
            <div aria-live="polite" className="text-sm">
              {previewState.error ? (
                <p role="alert" className="text-coral">
                  {previewState.error}
                </p>
              ) : null}
            </div>
            <Button type="submit" disabled={previewPending}>
              {previewPending ? "Checking…" : "Preview change"}
            </Button>
          </div>
        </form>
      ) : null}
      {confirmState.done && !confirmState.error ? (
        <p role="status" className="text-green mt-4 text-sm">
          ✓ {confirmState.done}
        </p>
      ) : null}
      {editable && preview && proposal ? (
        <div
          className="border-amber/40 bg-amber/5 mt-5 rounded-lg border p-4"
          aria-label="Change preview"
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="font-medium">Review before confirming</h3>
              <p className="text-muted mt-1 text-sm">
                {(preview.outcome === "await_funding" ? waitsForPayment : null) ??
                  outcomeCopy[preview.outcome as keyof typeof outcomeCopy] ??
                  "Cardvert will recheck this change when you confirm."}
              </p>
            </div>
            <StatusChip tone={preview.outcome === "apply_now" ? "green" : "amber"}>
              {preview.outcome === "apply_now"
                ? "Can apply now"
                : preview.outcome === "await_review"
                  ? "Will be reviewed"
                  : "Terrax Media will finish it"}
            </StatusChip>
          </div>
          <dl className="mt-4 grid gap-3 text-sm md:grid-cols-2">
            {Object.entries(preview.after)
              .filter(([field, value]) => value !== preview.before[field])
              .map(([field, value]) => (
                <div key={field}>
                  <dt className="micro text-muted">{fieldLabel[field] ?? "Other change"}</dt>
                  <dd className="mt-1 font-mono text-xs break-all">
                    {field.endsWith("budget_amount")
                      ? formatMoney(preview.before[field] as string, currency)
                      : exactValue(preview.before[field])}{" "}
                    →{" "}
                    {field.endsWith("budget_amount")
                      ? formatMoney(value as string, currency)
                      : exactValue(value)}
                  </dd>
                </div>
              ))}
          </dl>
          {preview.guarantee_after ? (
            <p className="mt-4 text-sm">
              With these dates we guarantee {guaranteeWords(preview.guarantee_after)} (
              {carDays(preview.guarantee_after.cars * preview.guarantee_after.days)}). The price
              stays the same.
            </p>
          ) : null}
          <form
            action={confirmAction}
            className="mt-4 flex flex-wrap items-center justify-between gap-3"
          >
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
            <div aria-live="polite" className="text-sm">
              {confirmState.error ? (
                <p role="alert" className="text-coral">
                  {confirmState.error}
                </p>
              ) : null}
            </div>
            <Button type="submit" disabled={confirmPending}>
              {confirmPending ? "Confirming…" : "Confirm this change"}
            </Button>
          </form>
        </div>
      ) : null}
      {visibleRequests.length ? (
        <ol className="divide-edge/60 border-edge mt-6 divide-y border-t">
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
                <span className="micro text-faint">{formatDate(request.created_at)}</span>
              </div>
              {request.classifications.includes("free_extension") ? (
                <p className="mt-1 text-sm">
                  Extra time, free. New last day: {exactValue(request.proposed_changes.end_at)}.
                </p>
              ) : null}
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
    </Panel>
  );
}
