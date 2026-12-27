import Link from "next/link";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { Facts, Panel } from "@/components/staff/review-layout";
import { Unavailable } from "@/components/staff/states";
import type { components } from "@/lib/api/schema";
import { watCalendarDate } from "@/lib/billing/invoice-document";
import { carDays, daysLeft, guaranteeWords, withToday } from "@/lib/campaigns/guarantee";
import { changeDeadline, isCovered, whoActsNext } from "@/lib/staff/campaign-changes";
import { plural, shortDay } from "@/lib/staff/format";
import { giveFreeExtensionAction } from "../actions";

type Campaign = Pick<
  components["schemas"]["AdminCampaignRecordRead"],
  "id" | "status" | "start_at" | "end_at"
>;
type Change = components["schemas"]["CampaignChangeRead"];

/** How far the missing car-days reach at the guaranteed cars a day; today still counts. */
function daysToAdd(short: number, cars: number, campaign: Campaign): string {
  const needed = Math.ceil(short / cars);
  const left = daysLeft(campaign);
  const advice =
    needed > left
      ? `at least ${plural(needed - left, "day", "days")} beyond the current end, if ${cars} cars drive every day`
      : `${plural(needed, "day", "days")} with ${cars} cars driving ${needed === 1 ? "makes" : "make"} that up, and ${plural(left, "day is", "days are")} left${withToday(campaign.start_at)}`;
  return `Short by ${carDays(short)}: ${advice}. Drivers often drive about five days a week.`;
}

/** The day counted to, never after the campaign's last one. */
function countedTo(day: string, end: string | null): string {
  const last = end ? watCalendarDate(new Date(Date.parse(end) - 1).toISOString()) : undefined;
  return last && last < day ? last : day;
}

/** The first day whose 23:59 is after the campaign's end: free time runs to that minute. */
const firstLaterDay = (end: string | null) =>
  end ? watCalendarDate(new Date(Date.parse(end) + 60_000).toISOString()) : undefined;

/** Promised and delivered car-days, and the free extra time that makes up a shortfall. */
export function GuaranteePanel({
  campaign,
  count,
  given = [],
  ownDateChange,
  canGive,
  retryHref,
}: {
  campaign: Campaign;
  /** Missing when it couldn't be read. */
  count?: components["schemas"]["StaffCampaignGuaranteeRead"];
  /** Free extra time given but not applied yet. */
  given?: Pick<Change, "campaign_end_at" | "driver_pay" | "out_of_date" | "status">[];
  /** The advertiser's own change of dates is still open, and goes first. */
  ownDateChange?: Pick<Change, "status" | "driver_pay">;
  canGive: boolean;
  retryHref: string;
}) {
  if (!count)
    return (
      <Panel title="Guarantee">
        <Unavailable what="the guarantee" retryHref={retryHref} />
      </Panel>
    );
  const short = Math.max(0, count.promised_car_days - count.delivered_car_days);
  const waiting = given.find((change) => !change.out_of_date);
  const open = ["approved", "active", "paused"].includes(campaign.status);
  const changesTab = (
    <Link href={`/admin/campaigns/${campaign.id}?tab=changes`} className="staff-link">
      Open Changes
    </Link>
  );
  const notes = [
    count.days_being_checked
      ? `${plural(count.days_being_checked, "day is", "days are")} still being checked and not counted yet.`
      : "",
    count.company_sees_less
      ? "The company sees a lower number, because days when only one or two cars drove are hidden from them. You may tell them whether the guarantee was met, never the number or the difference."
      : "",
    waiting && !ownDateChange
      ? isCovered(waiting)
        ? `The driver pay limit covers the free extra time now. Operations must apply it on the Changes tab ${changeDeadline(waiting)}.`
        : waiting.driver_pay?.owing
          ? `Free extra time applies by itself after this. ${whoActsNext(waiting)} ${changeDeadline(waiting)}.`
          : `Free extra time applies by itself once Finance raises the driver pay limit. Finance must do that ${changeDeadline(waiting)}.`
      : "",
    !waiting && given.length
      ? "The free extra time given couldn't be applied, because the campaign's dates changed. Operations rejects it on the Changes tab and gives new time here."
      : "",
    open && short && !waiting && !ownDateChange
      ? canGive
        ? "Extra time can't be given after the campaign ends."
        : "Operations can give free extra time until the campaign ends."
      : "",
    campaign.status === "finished" && short
      ? "The campaign has ended, so extra time can't be given. Agree with the company how to settle this."
      : "",
  ].filter(Boolean);
  return (
    <Panel
      title="Guarantee"
      action={
        open && short && canGive && !waiting && !ownDateChange ? (
          <ActionDialog
            label="Give free extra time"
            variant="secondary"
            title="Give free extra time"
            description="The campaign runs longer and the company pays nothing more. Jobs carry on at the same weekly pay, and each driver is told."
            confirmLabel="Give extra time"
            action={giveFreeExtensionAction}
            hidden={{ campaign_id: campaign.id, client_request_id: crypto.randomUUID() }}
          >
            <DialogField label="New last day" hint={daysToAdd(short, count.cars, campaign)}>
              <input name="end_date" type="date" required min={firstLaterDay(campaign.end_at)} />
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
          {
            label: "Delivered",
            value: count.counted_to
              ? `${carDays(count.delivered_car_days)}, counted to ${shortDay(countedTo(count.counted_to, campaign.end_at))}`
              : carDays(count.delivered_car_days),
          },
          ...(short ? [{ label: "Short by", value: carDays(short) }] : []),
        ]}
      />
      <div className="grid gap-1 px-4 pb-4 empty:hidden sm:px-6">
        {notes.map((note) => (
          <p key={note} className="staff-sub">
            {note}
          </p>
        ))}
        {open && ownDateChange && (waiting || short) ? (
          <p className="staff-sub">
            The advertiser asked to change the dates, and that goes first:{" "}
            {whoActsNext(ownDateChange)}. After that{" "}
            {waiting ? "the free extra time can apply" : "Operations can give free extra time"}.{" "}
            {changesTab}
          </p>
        ) : waiting ? (
          <p className="staff-sub">{changesTab}</p>
        ) : null}
      </div>
    </Panel>
  );
}
