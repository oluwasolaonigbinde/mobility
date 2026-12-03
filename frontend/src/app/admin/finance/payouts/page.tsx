import type { Metadata } from "next";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { workspaceAccess } from "@/components/staff/workspace-access";
import { ViewTabs } from "@/components/ui/tabs";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { readSourceCounts, sourceCount } from "@/lib/staff/counts";
import { switchSentence } from "@/lib/staff/payouts";
import { sumSources } from "@/lib/staff/workspaces";
import { switchAutomaticAction } from "./actions";
import { BankChecks } from "./bank-checks";
import { Corrections } from "./corrections";
import { Paid } from "./paid";
import { Problems } from "./problems";
import { PAYOUT_TABS, type PayoutQuery, type PayoutTab } from "./query";
import { ToPay } from "./to-pay";

export const metadata: Metadata = { title: "Driver payouts" };

/** Finance's driver pay: what to pay, what was paid, what went wrong, and the checks. */
export default async function DriverPayoutsPage({
  searchParams,
}: {
  searchParams: Promise<PayoutQuery>;
}) {
  const { access, refusal } = await workspaceAccess("finance");
  if (refusal) return refusal;
  const query = await searchParams;
  const tab = PAYOUT_TABS.find((item) => item.id === query.tab)?.id ?? "to-pay";
  // Started together, never awaited here: the header, the tab counts and the tab's own list
  // render side by side, so the list's read does not wait for these two.
  const counts = readSourceCounts();
  const status = readStatus();
  const canSwitch = access.can("payouts.automatic");

  return (
    <>
      <PayoutsHead status={status} canSwitch={canSwitch} />
      <PayoutTabs counts={counts} tab={tab} />
      {tab === "to-pay" ? (
        <ToPay
          query={query}
          canPay={access.can("payouts.prepare") && access.can("payouts.approve")}
        />
      ) : tab === "paid" ? (
        <Paid query={query} />
      ) : tab === "problems" ? (
        <Problems
          query={query}
          counts={counts}
          unsent={status.then((read) => read?.unsent_count)}
          can={{
            retry: access.can("payouts.prepare") && access.can("payouts.approve"),
            check: access.can("payouts.prepare"),
            followUp: canSwitch,
          }}
        />
      ) : tab === "corrections" ? (
        <Corrections query={query} canCorrect={access.can("pay_corrections.manage")} />
      ) : (
        <BankChecks query={query} canCheck={access.can("bank.manage")} />
      )}
    </>
  );
}

async function readStatus() {
  return createApiClient(await getSessionToken())
    .GET("/api/v1/admin/payouts/automatic/status")
    .then(({ data }) => data)
    .catch(adminValueFailure);
}

async function PayoutsHead({
  status: read,
  canSwitch,
}: {
  status: ReturnType<typeof readStatus>;
  canSwitch: boolean;
}) {
  const status = await read;
  return (
    <header className="staff-head">
      <div className="min-w-0">
        <h1>Driver payouts</h1>
        <p className="staff-head-line">
          {status ? switchSentence(status) : "Automatic payouts: unavailable."}
        </p>
      </div>
      {status && canSwitch ? (
        <ActionDialog
          label={status.paused ? "Restart" : "Pause"}
          variant={status.paused ? "primary" : "danger"}
          tone={status.paused ? "primary" : "danger"}
          title={status.paused ? "Restart automatic payouts?" : "Pause automatic payouts?"}
          confirmLabel={status.paused ? "Restart" : "Pause"}
          action={switchAutomaticAction}
          hidden={{ intent: status.paused ? "resume" : "pause" }}
        >
          <DialogField label="Reason">
            <textarea name="reason" required minLength={3} maxLength={500} />
          </DialogField>
        </ActionDialog>
      ) : null}
    </header>
  );
}

async function PayoutTabs({
  counts: read,
  tab,
}: {
  counts: ReturnType<typeof readSourceCounts>;
  tab: PayoutTab;
}) {
  const counts = await read;
  const href = (id: PayoutTab) => `/admin/finance/payouts${id === "to-pay" ? "" : `?tab=${id}`}`;
  return (
    <ViewTabs
      fit
      label="Driver payouts"
      items={PAYOUT_TABS.map((item) => ({
        href: href(item.id),
        label: item.label,
        active: item.id === tab,
        count: item.sources.length
          ? item.sources.length === 1
            ? sourceCount(counts, item.sources[0])
            : sumSources(counts, item.sources)
          : undefined,
      }))}
    />
  );
}
