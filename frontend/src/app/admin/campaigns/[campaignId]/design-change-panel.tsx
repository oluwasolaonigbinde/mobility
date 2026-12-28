import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { Chip } from "@/components/staff/chips";
import { Facts, Panel } from "@/components/staff/review-layout";
import type { components } from "@/lib/api/schema";
import { DESIGN_STEPS, isOpenDesignChange } from "@/lib/campaigns/design-change";
import { shortDay } from "@/lib/staff/format";
import { closeDesignChangeAction, finishDesignChangeAction, startPrintingAction } from "../actions";

type Change = components["schemas"]["AdminDesignChangeRead"];

/** What each step waits for, and on whom. */
const WAITS: Record<Change["step"], string | undefined> = {
  in_review: "Compliance checks the new design.",
  to_price: "Finance sends a price for printing and fitting.",
  priced: "The advertiser has the price and can accept it.",
  awaiting_payment: "The advertiser accepted. Printing can start after the full payment.",
  paid: "Ready to print.",
  changing_cars: undefined,
  finished: undefined,
  closed: undefined,
};

function waitsFor(change: Change, closed: boolean): string | undefined {
  const { step, close_block: block } = change;
  if (!isOpenDesignChange(change)) return undefined;
  if (step === "changing_cars") {
    if (closed)
      return "This campaign has ended, so no more cars change to the new design. Finish the change.";
    return change.jobs_left
      ? "Contact each driver to fit the new design. Finish once no offer or car is on the old one."
      : "Every car is changed. Finish the change so the advertiser can ask for another.";
  }
  if (closed)
    return `This campaign has ended, so the new design can't be printed. ${
      block === "money_held"
        ? "Money was received for it, so this request stays open unless Finance returns the money."
        : block === "not_credited"
          ? "Close this request once Finance has cleared its price."
          : "Close this request."
    }`;
  if (step === "awaiting_payment" && !block) return "Nothing is owed. Close this request.";
  if (step === "awaiting_payment" && block === "money_held")
    return "Money was received, but printing can't start yet. Finance can say what is still owed.";
  return WAITS[step];
}

/** The newest new design asked for on a running campaign, with Operations' steps. */
export function DesignChangePanel({
  change,
  design,
  replaces,
  closed,
  canOperate,
}: {
  change: Change;
  /** The two designs' names; missing when they are on another page of the list. */
  design?: string;
  replaces?: string;
  /** The campaign is cancelled or ended. */
  closed: boolean;
  canOperate: boolean;
}) {
  const { step } = change;
  const hidden = { campaign_id: change.campaign_id, change_id: change.id };
  const printing = Boolean(change.printing_started_at);
  const wait = waitsFor(change, closed);
  return (
    <Panel
      title="New design"
      action={<Chip tone={DESIGN_STEPS[step].tone}>{DESIGN_STEPS[step].label}</Chip>}
    >
      {wait ? <p className="staff-note">{wait}</p> : null}
      <Facts
        items={[
          // Many are simply named "New design", as the panel is.
          ...(design && design.toLowerCase() !== "new design"
            ? [{ label: "Design", value: design }]
            : []),
          ...(replaces ? [{ label: "Replaces", value: replaces }] : []),
          { label: "Asked for", value: shortDay(change.created_at) },
          ...(printing
            ? [{ label: "Printing started", value: shortDay(change.printing_started_at) }]
            : []),
          ...(step === "changing_cars" && !closed
            ? [
                {
                  label: "Still on the old design",
                  value: <span className="staff-num">{change.jobs_left}</span>,
                },
              ]
            : []),
          ...(step === "finished"
            ? [{ label: "Finished", value: shortDay(change.finished_at) }]
            : []),
          ...(step === "closed"
            ? [
                { label: "Closed", value: shortDay(change.closed_at) },
                { label: "Reason", value: change.close_reason },
              ]
            : []),
        ]}
      />
      {canOperate && isOpenDesignChange(change) ? (
        <div className="flex flex-wrap justify-end gap-2 px-4 pb-4 sm:px-6">
          {printing || change.close_block ? null : (
            <ActionDialog
              label="Close request"
              variant="secondary"
              title="Close this request?"
              description="The new design won't be printed."
              confirmLabel="Close request"
              dismissLabel="Back"
              tone="danger"
              action={closeDesignChangeAction}
              hidden={hidden}
            >
              <DialogField label="Reason" hint="The advertiser sees this.">
                <textarea name="reason" required maxLength={1000} />
              </DialogField>
            </ActionDialog>
          )}
          {step === "paid" && !closed ? (
            <ActionDialog
              label="Start printing"
              title="Start printing the new design?"
              description="The drivers whose cars change are told now. This can't be undone."
              confirmLabel="Start printing"
              action={startPrintingAction}
              hidden={hidden}
            />
          ) : null}
          {step === "changing_cars" && change.jobs_left === 0 ? (
            <ActionDialog
              label="Finish change"
              title="Finish this design change?"
              description="No current offer or job is left on the old design."
              confirmLabel="Finish change"
              action={finishDesignChangeAction}
              hidden={hidden}
            />
          ) : null}
        </div>
      ) : null}
    </Panel>
  );
}
