import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { PortalIcon } from "@/components/brand/portal-icon";
import { Panel } from "@/components/ui/panel";
import { DriverDataUnavailable } from "@/components/driver/data-unavailable";
import { FreshDriverAuthority } from "@/components/driver/fresh-authority";
import { MoneyLine } from "@/components/driver/money-line";
import { loadDailyEarnings } from "@/lib/driver/load-daily-earnings";
import { presentEarningsPage, recentDays, recentPayments } from "@/lib/driver/earnings-views";
import { PAY_DAY } from "@/lib/driver/weekly-pay";

export const metadata: Metadata = { title: "Earnings" };

const EARNINGS = "/driver/earnings";
type EarningsPage = ReturnType<typeof presentEarningsPage>;

const tripHref = (tripId: string) => `${EARNINGS}/trips/${tripId}`;

function ShowAll({ href, children }: { href: string; children: string }) {
  return (
    <div className="border-edge/60 border-t px-5">
      <Link
        href={href}
        scroll={false}
        className="text-green inline-flex min-h-11 items-center text-sm font-medium"
      >
        {children}
      </Link>
    </div>
  );
}

/** Under a row, what to do about it. */
const RowLink = ({ href, children }: { href: string; children: string }) => (
  <Link
    href={href}
    className="text-green -mt-2 mb-1 ml-5 inline-flex min-h-11 items-center text-sm font-medium"
  >
    {children}
  </Link>
);

const Down = () => (
  <PortalIcon
    name="down"
    className="text-muted size-5 shrink-0 transition-transform group-open:rotate-180"
  />
);

function Payment({ payment }: { payment: EarningsPage["payments"][number] }) {
  return (
    <li>
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer items-center gap-3 px-5 py-3.5">
          <span className="min-w-0 flex-1">
            <span className={`block font-medium ${payment.paid ? "text-green" : ""}`}>
              {payment.status}
            </span>
            <span className="text-muted block text-sm">{payment.trips}</span>
          </span>
          <span className="shrink-0 whitespace-nowrap tabular-nums">{payment.amount}</span>
          <Down />
        </summary>
        <div className="pb-3 text-sm">
          {payment.weeks.map((week) => (
            <div key={week.key}>
              {payment.weeks.length > 1 ? (
                <div className="flex justify-between gap-3 px-5 pt-2 pb-1">
                  <h3 className="font-semibold">{week.title}</h3>
                  <p className="shrink-0 whitespace-nowrap tabular-nums">{week.amount}</p>
                </div>
              ) : null}
              <ul>
                {week.trips.map((trip) => (
                  <li key={trip.key}>
                    <Link
                      href={tripHref(trip.tripId)}
                      className="hover:bg-raised flex min-h-11 items-center gap-3 px-5 py-2 transition-colors"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block font-medium">{trip.date}</span>
                        <span className="text-muted block break-words">{trip.detail}</span>
                        {trip.wentToDebt ? (
                          <span className="text-muted block">{trip.wentToDebt}</span>
                        ) : null}
                      </span>
                      <span className="shrink-0 whitespace-nowrap tabular-nums">{trip.amount}</span>
                      <PortalIcon name="right" className="text-muted size-5 shrink-0" />
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </details>
      {payment.link ? <RowLink href={payment.link.href}>{payment.link.label}</RowLink> : null}
    </li>
  );
}

function WorkDay({ day }: { day: EarningsPage["days"][number] }) {
  const [trip, ...more] = day.trips;
  const row = (
    <>
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-3">
          {trip && !more.length ? (
            <Link href={tripHref(trip.id)} data-row-link className="font-medium">
              {day.date}
            </Link>
          ) : (
            <span className="font-medium">{day.date}</span>
          )}
          <span className="shrink-0 whitespace-nowrap tabular-nums">{day.amount}</span>
        </span>
        {day.oneLine ? (
          <span className="mt-1 flex justify-between gap-3 text-sm">
            {day.hours ? <span className="shrink-0">{day.hours}</span> : null}
            <MoneyLine line={day.lines[0]!} />
          </span>
        ) : (
          <>
            {day.hours ? <span className="mt-1 block text-sm">{day.hours}</span> : null}
            {day.lines.map((line) => (
              <MoneyLine key={`${line.text} ${line.amount}`} line={line} className="mt-1" />
            ))}
          </>
        )}
        {day.tripsHint ? (
          <span className="text-green mt-2 block text-sm font-medium">{day.tripsHint}</span>
        ) : null}
      </span>
      {more.length ? (
        <Down />
      ) : trip ? (
        <PortalIcon name="right" className="text-muted size-5 shrink-0" />
      ) : (
        <span className="size-5 shrink-0" />
      )}
    </>
  );
  return (
    <li className={more.length ? undefined : "hover:bg-raised transition-colors"}>
      {more.length ? (
        <details className="group">
          <summary className="flex cursor-pointer items-center gap-3 px-5 py-3.5">{row}</summary>
          <ul className="pb-2 text-sm">
            {day.trips.map(({ id, label }) => (
              <li key={id}>
                <Link
                  href={tripHref(id)}
                  className="hover:bg-raised flex min-h-11 items-center justify-between gap-3 px-5 transition-colors"
                >
                  {label}
                  <PortalIcon name="right" className="text-muted size-5 shrink-0" />
                </Link>
              </li>
            ))}
          </ul>
        </details>
      ) : (
        <div className="flex items-center gap-3 px-5 py-3.5">{row}</div>
      )}
      {day.link ? (
        <RowLink href={day.link.tripId ? tripHref(day.link.tripId) : "/driver/help"}>
          {day.link.label}
        </RowLink>
      ) : null}
    </li>
  );
}

export default async function DriverEarningsPage({
  searchParams,
}: {
  searchParams: Promise<{ payments?: string; days?: string }>;
}) {
  const shown = await searchParams;
  const allPayments = shown.payments === "all";
  const allDays = shown.days === "all";
  /** This page with one more list shown whole. */
  const showing = (list: { payments?: "all"; days?: "all" }) =>
    `${EARNINGS}?${new URLSearchParams({
      ...(allPayments ? { payments: "all" } : {}),
      ...(allDays ? { days: "all" } : {}),
      ...list,
    })}`;
  const result = await loadDailyEarnings(createApiClient(await getSessionToken()));
  if (result.state === "auth") redirect("/login");
  const page = result.state === "ready" ? presentEarningsPage(result.data) : null;
  const payments = page ? (allPayments ? page.payments : recentPayments(page.payments)) : [];
  const days = page ? (allDays ? page.days : recentDays(page.days)) : [];
  return (
    <div className="animate-rise flex flex-col gap-4">
      <h1 className="font-display text-2xl font-semibold tracking-tight">Earnings</h1>
      <FreshDriverAuthority
        refreshKey={crypto.randomUUID()}
        title="You're offline"
        detail="Reconnect to see your earnings."
        retryHref={EARNINGS}
      >
        {!page ? (
          <DriverDataUnavailable
            title="Your earnings couldn't be loaded"
            detail="Try again shortly."
            retryHref={EARNINGS}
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
                Time in the campaign area, checked trips only.
              </p>
              {page.totals.map((total) => (
                <dl
                  key={total.currency}
                  className="border-edge/60 mt-4 flex flex-col gap-2 border-t pt-4"
                >
                  {total.rows.map((row) => (
                    <div key={row.label} className="flex items-baseline justify-between gap-3">
                      <dt className="text-muted text-sm">{row.label}</dt>
                      <dd className="font-medium whitespace-nowrap tabular-nums">{row.amount}</dd>
                    </div>
                  ))}
                </dl>
              ))}
              {page.owed.map((line) => (
                <p key={line} className="border-edge/60 mt-4 border-t pt-4 text-sm">
                  {line}
                </p>
              ))}
            </Panel>
            <Panel className="overflow-hidden">
              <div className="px-5 pt-5 pb-4">
                <h2 className="font-display text-lg font-semibold">Payments</h2>
                {page.bankNeeded ? (
                  <>
                    <p className="text-coral mt-2 text-sm">{page.bankNeeded.text}</p>
                    <Link
                      href={page.bankNeeded.link.href}
                      className="text-green inline-flex min-h-11 items-center text-sm font-medium"
                    >
                      {page.bankNeeded.link.label}
                    </Link>
                  </>
                ) : null}
                <p className="text-muted mt-1 text-sm">{PAY_DAY}</p>
                {page.payNotes.map((note) => (
                  <p key={note} className="text-muted mt-1 text-sm">
                    {note}
                  </p>
                ))}
                {payments.length ? null : <p className="mt-3 text-sm">No payments yet.</p>}
              </div>
              {payments.length ? (
                <ul className="divide-edge/60 border-edge/60 divide-y border-t">
                  {payments.map((payment) => (
                    <Payment key={payment.id} payment={payment} />
                  ))}
                </ul>
              ) : null}
              {payments.length < page.payments.length ? (
                <ShowAll href={showing({ payments: "all" })}>Show all payments</ShowAll>
              ) : null}
            </Panel>
            <Panel className="overflow-hidden">
              <h2 className="font-display px-5 pt-5 pb-4 text-lg font-semibold">Work days</h2>
              <ul className="divide-edge/60 border-edge/60 divide-y border-t">
                {days.map((day) => (
                  <WorkDay key={day.key} day={day} />
                ))}
              </ul>
              {days.length < page.days.length ? (
                <ShowAll href={showing({ days: "all" })}>Show all days</ShowAll>
              ) : null}
            </Panel>
          </>
        )}
      </FreshDriverAuthority>
    </div>
  );
}
