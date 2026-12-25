import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { Facts, Panel } from "@/components/staff/review-layout";
import { Unavailable } from "@/components/staff/states";
import type { components } from "@/lib/api/schema";
import { watCalendarDate } from "@/lib/billing/invoice-document";
import { carDays, guaranteeWords } from "@/lib/campaigns/guarantee";
import { changeDeadline } from "@/lib/staff/campaign-changes";
import { plural, shortDay } from "@/lib/staff/format";
import { giveFreeExtensionAction } from "../actions";

type Campaign = Pick<components["schemas"]["AdminCampaignRecordRead"], "id" | "status" | "end_at">;

/** Promised and delivered car-days, and the free extra time that makes up a shortfall. */
export function GuaranteePanel({
  campaign,
  count,
  waiting,
  canGive,
  retryHref,
}: {
  campaign: Campaign;
  /** Missing when it couldn't be read. */
  count?: components["schemas"]["StaffCampaignGuaranteeRead"];
  /** Free extra time given but not applied yet. */
  waiting?: Pick<components["schemas"]["CampaignChangeRead"], "campaign_end_at" | "out_of_date">;
  canGive: boolean;
  retryHref: string;
}) {
  if (!count)
    return (
      <Panel title="Guarantee">
        <Unavailable retryHref={retryHref} />
      </Panel>
    );
  const short = Math.max(0, count.promised_car_days - count.delivered_car_days);
  const open = ["approved", "active", "paused"].includes(campaign.status);
  const notes = [
    count.counted_to
      ? `Counted to ${shortDay(count.counted_to)}.`
      : "No car has driven on an earlier day yet.",
    count.days_being_checked
      ? `${plural(count.days_being_checked, "day is", "days are")} still being checked and not counted yet.`
      : "",
    count.company_sees_less
      ? "The company sees a lower number, because days when only one or two cars drove are hidden from them. Don't tell them the difference."
      : "",
    waiting?.out_of_date
      ? "The free extra time can no longer be applied: the campaign changed after it was given. Operations must reject it on the Changes tab before giving more."
      : waiting
        ? `Free extra time applies by itself once Finance raises the driver pay limit. Finance must do that ${changeDeadline(waiting)}, when the campaign ends.`
        : "",
    open && short && !waiting
      ? "If the cars won't make this up in time, Operations gives free extra time before the campaign ends."
      : "",
    campaign.status === "finished" && short
      ? "The campaign has ended, so extra time can't be given. Agree with the company how to settle this."
      : "",
  ].filter(Boolean);
  return (
    <Panel
      title="Guarantee"
      action={
        open && short && canGive && !waiting ? (
          <ActionDialog
            label="Give free extra time"
            variant="secondary"
            title="Give free extra time"
            description="The campaign runs longer and the company pays nothing more. Jobs carry on at the same weekly pay, and each driver is told."
            confirmLabel="Give extra time"
            action={giveFreeExtensionAction}
            hidden={{ campaign_id: campaign.id, client_request_id: crypto.randomUUID() }}
          >
            <DialogField
              label="New last day"
              hint={`Short by ${carDays(short)}: ${plural(Math.ceil(short / count.cars), "more day", "more days")} if ${count.cars} cars drive every day.`}
            >
              <input name="end_date" type="date" required min={watCalendarDate(campaign.end_at)} />
            </DialogField>
            <DialogField label="Reason" hint="The company doesn't see this.">
              <textarea name="reason" required maxLength={1000} />
            </DialogField>
          </ActionDialog>
        ) : undefined
      }
    >
      <Facts
        items={[
          {
            label: "Promised",
            value: `${guaranteeWords(count)} (${carDays(count.promised_car_days)})`,
          },
          { label: "Delivered", value: carDays(count.delivered_car_days) },
          { label: "Short by", value: short ? carDays(short) : "Nothing" },
        ]}
      />
      <div className="grid gap-1 px-4 pb-4 sm:px-6">
        {notes.map((note) => (
          <p key={note} className="staff-sub">
            {note}
          </p>
        ))}
      </div>
    </Panel>
  );
}
