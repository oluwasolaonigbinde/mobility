import type { Metadata } from "next";
import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { BackLink } from "@/components/ui/back-link";
import { EmptyState } from "@/components/ui/empty-state";
import { Panel } from "@/components/ui/panel";
import { StatusChip } from "@/components/ui/status-chip";
import { DriverDataUnavailable } from "@/components/driver/data-unavailable";
import { FreshDriverAuthority } from "@/components/driver/fresh-authority";
import { MoneyLine } from "@/components/driver/money-line";
import { presentFraudHold, presentTripEarnings } from "@/lib/driver/earnings-views";
import { loadTripEarnings } from "@/lib/driver/trip-earnings-loader";
import { FULL_WEEK_NOTE } from "@/lib/driver/weekly-pay";
import { DisputeForm } from "./dispute-form";

export const metadata: Metadata = { title: "Trip earnings" };

function TripPage({ children }: { children: ReactNode }) {
  return (
    <div className="animate-rise flex flex-col gap-4">
      <div>
        <BackLink href="/driver/earnings">Earnings</BackLink>
        <h1 className="font-display text-2xl font-semibold tracking-tight">Trip earnings</h1>
      </div>
      {children}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <li className="flex items-baseline justify-between gap-3 text-sm">
      <span className="text-muted">{label}</span>
      <span className="shrink-0 whitespace-nowrap tabular-nums">{value}</span>
    </li>
  );
}

export default async function DriverTripEarningsPage({
  params,
}: {
  params: Promise<{ tripId: string }>;
}) {
  const { tripId } = await params;
  const here = `/driver/earnings/trips/${tripId}`;
  const result = await loadTripEarnings(createApiClient(await getSessionToken()), tripId);
  if (result.state === "auth") redirect("/login");
  if (result.state === "missing")
    return (
      <TripPage>
        <EmptyState title="This trip isn't on your account." />
      </TripPage>
    );
  if (result.state !== "ready")
    return (
      <TripPage>
        <DriverDataUnavailable
          title="This trip couldn't be loaded"
          detail="Try again shortly."
          retryHref={here}
        />
      </TripPage>
    );
  const trip = presentTripEarnings(result.breakdown);
  const holds = result.holds.map(presentFraudHold);

  return (
    <TripPage>
      <FreshDriverAuthority
        refreshKey={crypto.randomUUID()}
        title="You're offline"
        detail="Reconnect to see this trip's pay."
        retryHref={here}
      >
        <Panel className="p-5">
          {trip.date ? <p className="text-muted text-sm">{trip.date}</p> : null}
          <p className="font-display mt-1 text-3xl font-semibold whitespace-nowrap tabular-nums">
            {trip.amount}
          </p>
          {trip.lines.map((line) => (
            <MoneyLine key={`${line.text} ${line.amount}`} line={line} className="mt-2" />
          ))}
          {trip.deductionNote ? <p className="mt-2 text-sm">{trip.deductionNote}</p> : null}
          {trip.recomputed ? (
            <p className="mt-2 text-sm">
              Terrax Media corrected this trip&apos;s pay. Every change is below.
            </p>
          ) : null}

          <div className="border-edge/60 mt-4 border-t pt-4">
            {trip.days.length > 1 ? (
              <ul className="flex flex-col gap-3">
                {trip.days.map((day) => (
                  <li key={day.key} className="text-sm">
                    <p className="flex justify-between gap-3">
                      <span className="font-medium">{day.date}</span>
                      <span className="shrink-0 whitespace-nowrap tabular-nums">{day.amount}</span>
                    </p>
                    <p className="text-muted mt-1 flex justify-between gap-3">
                      <span>{day.time} in the campaign area</span>
                      <span className="shrink-0 whitespace-nowrap tabular-nums">{day.miles}</span>
                    </p>
                  </li>
                ))}
              </ul>
            ) : trip.time ? (
              <ul className="flex flex-col gap-2">
                <Fact label="Time in the campaign area" value={trip.time} />
                {trip.miles ? <Fact label="Distance" value={trip.miles} /> : null}
              </ul>
            ) : (
              <p className="text-muted text-sm">No time counted on this trip.</p>
            )}
            {trip.time ? <p className="text-muted mt-3 text-sm">{FULL_WEEK_NOTE}</p> : null}
          </div>

          {trip.excluded.length > 0 ? (
            <div className="border-edge/60 mt-4 border-t pt-4">
              <h2 className="mb-2 text-sm font-semibold">Time that didn&apos;t count</h2>
              <ul className="flex flex-col gap-2">
                {trip.excluded.map((row) => (
                  <Fact key={row.label} label={row.label} value={row.duration} />
                ))}
              </ul>
            </div>
          ) : null}
        </Panel>

        {holds.map((hold) => (
          <Panel key={hold.id} className="p-5" data-testid={`driver-fraud-hold-${hold.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-display text-lg font-semibold">Trip check</h2>
              <StatusChip tone={hold.status.tone}>{hold.status.label}</StatusChip>
            </div>
            <p className="mt-2 text-sm">{hold.body}</p>

            {hold.dispute ? (
              <div className="border-edge/60 mt-4 border-t pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold">What you told Terrax Media</h3>
                  <StatusChip tone={hold.dispute.status.tone}>
                    {hold.dispute.status.label}
                  </StatusChip>
                </div>
                <p className="mt-2 text-sm whitespace-pre-wrap">{hold.dispute.message}</p>
                {hold.dispute.reply ? (
                  <div className="bg-raised mt-3 rounded-lg p-3">
                    <p className="flex justify-between gap-3 text-sm">
                      <span className="font-medium">Terrax Media replied</span>
                      {hold.dispute.repliedOn ? (
                        <span className="text-muted shrink-0">{hold.dispute.repliedOn}</span>
                      ) : null}
                    </p>
                    <p className="mt-1 text-sm whitespace-pre-wrap">{hold.dispute.reply}</p>
                  </div>
                ) : null}
              </div>
            ) : hold.canDispute ? (
              <DisputeForm flagId={hold.id} tripId={tripId} />
            ) : null}

            {hold.update ? (
              <p className="border-edge/60 text-muted mt-4 flex justify-between gap-3 border-t pt-3 text-sm">
                <span>{hold.update.text}</span>
                <span className="shrink-0">{hold.update.date}</span>
              </p>
            ) : null}
          </Panel>
        ))}

        {trip.entries.length > 0 ? (
          <Panel className="overflow-hidden">
            <h2 className="font-display px-5 pt-5 pb-4 text-lg font-semibold">Pay for this trip</h2>
            <ul className="divide-edge/60 border-edge/60 divide-y border-t">
              {trip.entries.map((e) => (
                <li key={e.id} className="flex items-center justify-between gap-3 px-5 py-3.5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">{e.label}</p>
                    <p className="text-muted text-sm">{e.date}</p>
                  </div>
                  <div className="flex max-w-2/3 shrink-0 flex-wrap items-center justify-end gap-2">
                    {e.chip ? <StatusChip tone={e.chip.tone}>{e.chip.label}</StatusChip> : null}
                    <span className="text-sm whitespace-nowrap tabular-nums">{e.amount}</span>
                  </div>
                </li>
              ))}
            </ul>
          </Panel>
        ) : null}
      </FreshDriverAuthority>
    </TripPage>
  );
}
