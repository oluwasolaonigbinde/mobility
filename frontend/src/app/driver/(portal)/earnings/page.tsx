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
import { PAY_DAY } from "@/lib/driver/weekly-pay";
import { PortalIcon } from "@/components/brand/portal-icon";

export const metadata: Metadata = { title: "Earnings" };
export default async function DriverEarningsPage() {
  const result = await loadDailyEarnings(createApiClient(await getSessionToken()));
  if (result.state === "auth") redirect("/login");
  const page = result.state === "ready" ? presentEarningsPage(result.data) : null;
  return (
    <div className="animate-rise flex flex-col gap-4">
      <h1 className="font-display flex items-center gap-3 text-2xl font-semibold">
        <PortalIcon name="wallet" className="size-6" />
        Earnings
      </h1>
      <FreshDriverAuthority
        refreshKey={crypto.randomUUID()}
        title="You're offline"
        detail="Reconnect to see your earnings."
        retryHref="/driver/earnings"
      >
        {!page ? (
          <DriverDataUnavailable
            title="Earnings unavailable"
            detail="Your complete daily history could not be verified."
            retryHref="/driver/earnings"
          />
        ) : page.days.length === 0 ? (
          <Panel className="p-5 text-sm">
            <p>No earnings yet.</p>
            <p className="text-muted mt-1">{PAY_DAY}</p>
          </Panel>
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
                  <p className="text-sm font-medium whitespace-nowrap tabular-nums">
                    {total.thisWeek}
                  </p>
                </div>
                <div>
                  <p className="text-muted text-sm">Total</p>
                  <p className="text-sm font-medium whitespace-nowrap tabular-nums">
                    {total.total}
                  </p>
                </div>
                <div>
                  <p className="text-muted text-sm">On hold</p>
                  <p className="text-sm font-medium whitespace-nowrap tabular-nums">
                    {total.onHold}
                  </p>
                </div>
              </Panel>
            ))}
            {page.owed.map((line) => (
              <Panel key={line} className="p-5">
                <p>{line}</p>
              </Panel>
            ))}
            <Panel className="overflow-hidden">
              <div className="px-5 pt-5 pb-4">
                <h2 className="font-display text-lg font-semibold">Payments</h2>
                <p className="text-muted mt-1 text-sm">{PAY_DAY}</p>
                {page.payNotes.map((note) => (
                  <p key={note} className="text-muted mt-1 text-sm">
                    {note}
                  </p>
                ))}
                {page.payments.length ? null : <p className="mt-3 text-sm">No payments yet.</p>}
              </div>
              <ul className="divide-edge divide-y">
                {page.payments.map((payment) => (
                  <li key={payment.id} className="px-5 py-4">
                    <div className="flex items-center justify-between gap-3">
                      <p className={payment.paid ? "text-green font-medium" : "font-medium"}>
                        {payment.status}
                      </p>
                      <p className="shrink-0 whitespace-nowrap tabular-nums">{payment.amount}</p>
                    </div>
                    <details className="mt-2 text-sm">
                      <summary className="text-muted cursor-pointer">{payment.trips}</summary>
                      {payment.weeks.map((week) => (
                        <div key={week.key} className="mt-3">
                          <div className="flex justify-between gap-3">
                            <p className="font-medium">{week.title}</p>
                            <p className="shrink-0 whitespace-nowrap tabular-nums">{week.amount}</p>
                          </div>
                          <ul className="mt-2 grid gap-2">
                            {week.trips.map((trip) => (
                              <li key={trip.key} className="flex justify-between gap-3">
                                <div className="min-w-0">
                                  <Link
                                    href={`/driver/earnings/trips/${trip.tripId}`}
                                    className="text-amber"
                                  >
                                    {trip.date}
                                  </Link>
                                  <p className="text-muted break-words">{trip.detail}</p>
                                  {trip.wentToDebt ? (
                                    <p className="text-muted">{trip.wentToDebt}</p>
                                  ) : null}
                                </div>
                                <p className="shrink-0 whitespace-nowrap tabular-nums">
                                  {trip.amount}
                                </p>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </details>
                  </li>
                ))}
              </ul>
            </Panel>
            <Panel className="overflow-hidden">
              <h2 className="font-display px-5 pt-5 text-lg font-semibold">Each day</h2>
              <ul className="divide-edge divide-y">
                {page.days.map((day) => (
                  <li key={day.key} className="px-5 py-4">
                    <div className="flex items-center justify-between gap-3">
                      <p className="font-medium">{day.date}</p>
                      <p className="shrink-0 whitespace-nowrap tabular-nums">{day.amount}</p>
                    </div>
                    {day.hours ? <p className="mt-1 text-sm">{day.hours}</p> : null}
                    {day.lines.map((line) => (
                      <div
                        key={line.text}
                        className="mt-1 flex items-center justify-between gap-3 text-sm"
                      >
                        <p className={line.tone === "paid" ? "text-green" : "text-muted"}>
                          {line.text}
                        </p>
                        {line.tone === "held" ? (
                          <Link href="/driver/help" className="text-amber">
                            Help
                          </Link>
                        ) : null}
                      </div>
                    ))}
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
      </FreshDriverAuthority>
    </div>
  );
}
