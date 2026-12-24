import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { Panel } from "@/components/ui/panel";
import { DriverDataUnavailable } from "@/components/driver/data-unavailable";
import { FreshDriverAuthority } from "@/components/driver/fresh-authority";
import { loadDailyEarnings } from "@/lib/driver/load-daily-earnings";
import { presentEarningsPage } from "@/lib/driver/earnings-views";
import { PortalIcon } from "@/components/brand/portal-icon";

export const metadata: Metadata = { title: "Earnings" };
export default async function DriverEarningsPage() {
  const result = await loadDailyEarnings(createApiClient(await getSessionToken()));
  if (result.state === "auth") redirect("/login");
  const page = result.state === "ready" ? presentEarningsPage(result.data) : null;
  return (
    <FreshDriverAuthority
      refreshKey={crypto.randomUUID()}
      title="Reconnect to check earnings"
      detail="Current amounts are hidden while offline."
      retryHref="/driver/earnings"
    >
      <div className="animate-rise flex flex-col gap-4">
        <h1 className="font-display flex items-center gap-3 text-2xl font-semibold">
          <PortalIcon name="wallet" className="size-6" />
          Earnings
        </h1>
        {!page ? (
          <DriverDataUnavailable
            title="Earnings unavailable"
            detail="Your complete daily history could not be verified."
            retryHref="/driver/earnings"
          />
        ) : page.days.length === 0 ? (
          <Panel className="p-5 text-sm">No earnings yet.</Panel>
        ) : (
          <>
            <Panel className="p-5">
              <p className="font-semibold">{page.weekHours}</p>
              <p className="text-muted mt-1 text-sm">
                Time in the campaign area, from trips already checked.
              </p>
            </Panel>
            {page.totals.map((total) => (
              <Panel key={total.currency} className="grid grid-cols-3 gap-3 p-5">
                <div>
                  <p className="text-muted text-sm">This week</p>
                  <p className="font-mono">{total.thisWeek}</p>
                </div>
                <div>
                  <p className="text-muted text-sm">Total</p>
                  <p className="font-mono">{total.total}</p>
                </div>
                <div>
                  <p className="text-muted text-sm">On hold</p>
                  <p className="font-mono">{total.onHold}</p>
                </div>
              </Panel>
            ))}
            <Panel className="overflow-hidden">
              <ul className="divide-edge divide-y">
                {page.days.map((day) => (
                  <li key={day.key} className="px-5 py-4">
                    <div className="flex items-center justify-between gap-3">
                      <p className="font-medium">{day.date}</p>
                      <p className="font-mono">{day.amount}</p>
                    </div>
                    {day.hours ? <p className="mt-1 text-sm">{day.hours}</p> : null}
                    <div className="mt-1 flex items-center justify-between gap-3">
                      <p className={`text-sm ${day.paid ? "text-green" : "text-muted"}`}>
                        {day.status}
                      </p>
                      {day.onHold ? (
                        <Link href="/driver/help" className="text-amber text-sm">
                          Help
                        </Link>
                      ) : null}
                    </div>
                    {day.trips.length ? (
                      <details className="mt-2 text-sm">
                        <summary className="text-muted cursor-pointer">Trips</summary>
                        <ul className="mt-2 grid gap-2">
                          {day.trips.map((trip) => (
                            <li key={trip.id}>
                              <Link
                                href={`/driver/earnings/trips/${trip.id}`}
                                className="text-amber"
                              >
                                {trip.label}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      </details>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Panel>
          </>
        )}
      </div>
    </FreshDriverAuthority>
  );
}
