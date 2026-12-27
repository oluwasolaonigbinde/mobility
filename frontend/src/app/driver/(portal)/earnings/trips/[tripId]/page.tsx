import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { Panel } from "@/components/ui/panel";
import { StatusChip } from "@/components/ui/status-chip";
import { DriverDataUnavailable } from "@/components/driver/data-unavailable";
import { FreshDriverAuthority } from "@/components/driver/fresh-authority";
import { presentFraudHold, presentTripEarnings } from "@/lib/driver/earnings-views";
import { loadTripEarnings } from "@/lib/driver/trip-earnings-loader";
import { FULL_WEEK_NOTE, PAY_DAY } from "@/lib/driver/weekly-pay";
import { DisputeForm } from "./dispute-form";

export const metadata: Metadata = { title: "Trip earnings" };

export default async function DriverTripEarningsPage({
  params,
}: {
  params: Promise<{ tripId: string }>;
}) {
  const { tripId } = await params;
  const result = await loadTripEarnings(createApiClient(await getSessionToken()), tripId);
  if (result.state === "auth") redirect("/login");
  if (result.state === "missing") notFound();
  if (result.state !== "ready") {
    return (
      <div className="animate-rise flex flex-col gap-4">
        <div>
          <Link href="/driver/earnings" className="micro text-faint hover:text-muted">
            ← Earnings
          </Link>
          <h1 className="font-display mt-1 text-2xl font-semibold tracking-tight">Trip earnings</h1>
        </div>
        <DriverDataUnavailable
          title={
            result.state === "holds_unavailable"
              ? "Trip check status is unavailable"
              : "Trip earnings are unavailable"
          }
          detail="We couldn't load this trip's pay. Try again shortly."
          retryHref={`/driver/earnings/trips/${tripId}`}
        />
      </div>
    );
  }
  const trip = presentTripEarnings(result.breakdown);
  const holds = result.holds.map(presentFraudHold);

  return (
    <div className="animate-rise flex flex-col gap-4">
      <div>
        <Link href="/driver/earnings" className="micro text-faint hover:text-muted">
          ← Earnings
        </Link>
        <h1 className="font-display mt-1 text-2xl font-semibold tracking-tight">Trip earnings</h1>
      </div>
      <FreshDriverAuthority
        refreshKey={crypto.randomUUID()}
        title="You're offline"
        detail="Reconnect to see this trip's pay."
        retryHref={`/driver/earnings/trips/${tripId}`}
      >
        <Panel className="p-5">
          <p className="micro text-faint">This trip earned</p>
          <p className="font-display text-green mt-1 text-3xl font-semibold whitespace-nowrap tabular-nums">
            {trip.amount}
          </p>
          {trip.lines.map((line) => (
            <p
              key={line.text}
              className={`mt-2 text-sm ${line.tone === "paid" ? "text-green" : "text-muted"}`}
            >
              {line.text}
            </p>
          ))}
          {trip.deductionNote ? (
            <p className="micro text-amber mt-2">{trip.deductionNote}</p>
          ) : null}
          {trip.recomputed ? (
            <p className="micro text-amber mt-2">
              Updated after a Terrax Media review — the entries below show every change.
            </p>
          ) : null}
        </Panel>

        {holds.map((hold) => (
          <Panel key={hold.id} className="p-5" data-testid={`driver-fraud-hold-${hold.id}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-muted text-sm">Trip check</p>
                <h2 className="font-display mt-1 text-lg font-semibold">{hold.title}</h2>
              </div>
              <StatusChip tone={hold.status.tone}>{hold.status.label}</StatusChip>
            </div>
            <p className="text-muted mt-2 text-sm">{hold.body}</p>

            {hold.notices.length > 0 ? (
              <div className="border-edge/60 mt-4 border-t pt-3">
                <h3 className="mb-2 text-sm font-semibold">Updates</h3>
                <ul className="flex flex-col gap-2">
                  {hold.notices.map((notice) => (
                    <li key={notice.id} className="text-sm">
                      <p>{notice.text}</p>
                      <p className="micro text-faint mt-0.5">{notice.date}</p>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            {hold.dispute ? (
              <div className="border-edge/60 mt-4 border-t pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">What you told Terrax Media</h3>
                  <StatusChip tone={hold.dispute.status.tone}>
                    {hold.dispute.status.label}
                  </StatusChip>
                </div>
                <p className="mt-2 text-sm whitespace-pre-wrap">{hold.dispute.message}</p>
                {hold.dispute.reply ? (
                  <div className="bg-raised mt-3 rounded-lg p-3">
                    <p className="text-muted text-sm font-medium">Terrax Media replied</p>
                    <p className="mt-1 text-sm whitespace-pre-wrap">{hold.dispute.reply}</p>
                  </div>
                ) : null}
              </div>
            ) : hold.canDispute ? (
              <DisputeForm flagId={hold.id} tripId={tripId} />
            ) : (
              <p className="micro text-green mt-4">
                This review is closed and no dispute is needed.
              </p>
            )}
          </Panel>
        ))}

        <Panel className="p-5">
          <h2 className="font-display mb-3 text-lg font-semibold">Time counted</h2>
          {trip.days.length > 0 ? (
            <>
              <ul className="divide-edge/60 divide-y">
                {trip.days.map((day) => (
                  <li key={day.key} className="grid grid-cols-[1fr_auto] gap-4 py-2.5">
                    <div>
                      <p className="text-sm font-medium">{day.date}</p>
                      <p className="micro text-faint mt-0.5">{day.time}</p>
                    </div>
                    <p className="text-sm whitespace-nowrap tabular-nums">{day.amount}</p>
                  </li>
                ))}
              </ul>
              <p className="text-muted mt-2 text-sm">{FULL_WEEK_NOTE}</p>
            </>
          ) : (
            <p className="text-muted text-sm">No time counted on this trip.</p>
          )}
          {trip.excluded.length > 0 ? (
            <div className="border-edge/60 mt-4 border-t pt-3">
              <p className="text-muted mb-1 text-sm font-medium">Time that didn&apos;t count</p>
              <ul className="flex flex-col gap-1.5">
                {trip.excluded.map((row) => (
                  <li key={row.label} className="flex items-center justify-between text-sm">
                    <span className="text-muted">{row.label}</span>
                    <span className="shrink-0 whitespace-nowrap tabular-nums">{row.duration}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Panel>

        {trip.entries.length > 0 ? (
          <Panel className="overflow-hidden">
            <div className="border-edge border-b px-5 py-3.5">
              <h2 className="font-display text-lg font-semibold">Pay for this trip</h2>
              <p className="text-muted mt-1 text-sm">{PAY_DAY}</p>
            </div>
            <ul className="divide-edge/60 divide-y">
              {trip.entries.map((e) => (
                <li key={e.id} className="flex items-center justify-between gap-3 px-5 py-3.5">
                  <div className="min-w-0">
                    <p className="truncate text-sm">{e.label}</p>
                    <p className="micro text-faint mt-0.5">{e.date}</p>
                  </div>
                  <div className="flex max-w-2/3 shrink-0 flex-wrap items-center justify-end gap-2">
                    <span className="text-sm whitespace-nowrap tabular-nums">{e.amount}</span>
                    {e.chip ? <StatusChip tone={e.chip.tone}>{e.chip.label}</StatusChip> : null}
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        ) : null}
      </FreshDriverAuthority>
    </div>
  );
}
