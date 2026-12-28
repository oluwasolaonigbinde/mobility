import type { Metadata } from "next";
import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { Panel } from "@/components/ui/panel";
import { StatusChip } from "@/components/ui/status-chip";
import {
  bankAccountText,
  FLEET_DRIVER_STANDING,
  FLEET_SUSPENDED_TEXT,
  PAYMENT_RETURNED_TEXT,
  presentFleetPay,
} from "@/lib/fleet/views";
import { JoiningLink } from "./joining-link";
import { readFleet, readFleetPay } from "./read-fleet";

export const metadata: Metadata = { title: "Your fleet" };

const HEADING = "font-display text-xl font-semibold";

export default async function FleetPage() {
  const [read, pay] = await Promise.all([readFleet(), readFleetPay()]);
  if (!read.available)
    return (
      <DataUnavailable
        page="Your fleet"
        what="Your fleet"
        reason={read.reason}
        retryHref="/fleet"
      />
    );
  const fleet = read.data;
  const toSend = fleet.bank_account === "not_sent" || fleet.bank_account === "refused";
  // Fixing the account comes before inviting drivers: one main button at a time.
  const bankFirst = toSend || fleet.payment_returned;
  return (
    <div className="grid gap-6">
      <h1 className="font-display text-3xl font-semibold wrap-anywhere">{fleet.name}</h1>
      {fleet.status === "suspended" ? (
        <Panel className="p-5">
          <p role="status">{FLEET_SUSPENDED_TEXT}</p>
        </Panel>
      ) : null}
      {fleet.payment_returned ? (
        <Panel className="p-5">
          <p role="alert">{PAYMENT_RETURNED_TEXT}</p>
          <Link href="/fleet/bank-account" className={buttonClass("primary", "mt-4")}>
            Change bank details
          </Link>
        </Panel>
      ) : null}
      {fleet.bank_account !== "checked" ? (
        <Panel className="p-5">
          <p>{bankAccountText(fleet)}</p>
          {toSend ? (
            <Link href="/fleet/bank-account" className={buttonClass("primary", "mt-4")}>
              Send bank details
            </Link>
          ) : null}
        </Panel>
      ) : null}
      {/* A new fleet has nothing to list until its account is checked. */}
      {fleet.status === "pending" && !fleet.drivers.length ? null : (
        <Panel className="p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
            <h2 className={`${HEADING} sm:flex sm:min-h-11 sm:items-center`}>Drivers</h2>
            {fleet.join_code ? <JoiningLink code={fleet.join_code} quiet={bankFirst} /> : null}
          </div>
          {fleet.drivers.length ? (
            <ul className="divide-edge mt-2 divide-y">
              {fleet.drivers.map((driver) => {
                const standing = FLEET_DRIVER_STANDING[driver.status];
                return (
                  <li
                    key={driver.driver_profile_id}
                    className="flex min-h-14 items-center gap-4 py-3 sm:grid sm:grid-cols-[1fr_1fr_8rem]"
                  >
                    <div className="min-w-0 flex-1 sm:contents">
                      <p className="font-medium wrap-anywhere">{driver.full_name}</p>
                      <p className="text-muted text-sm">
                        {[driver.plate, driver.car].filter(Boolean).join(", ") || "No car yet"}
                      </p>
                    </div>
                    {driver.status === "active" ? null : (
                      <span className="shrink-0 sm:justify-self-end">
                        <StatusChip tone={standing.tone}>{standing.label}</StatusChip>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="text-muted mt-2">
              No drivers yet. They appear here once they&apos;ve applied with your joining link.
            </p>
          )}
        </Panel>
      )}
      {!pay.available ? (
        <DataUnavailable what="Your pay" reason={pay.reason} retryHref="/fleet" />
      ) : fleet.drivers.length || pay.data.weeks.length || pay.data.overpaid.length ? (
        <Pay pay={presentFleetPay(pay.data)} />
      ) : null}
    </div>
  );
}

function Pay({ pay }: { pay: ReturnType<typeof presentFleetPay> }) {
  return (
    <Panel className="p-5 sm:p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4">
        <h2 className={HEADING}>Pay</h2>
        <p className="text-muted text-sm">
          Paid every week, usually on Monday, one transfer for each driver
        </p>
      </div>
      {pay.overpaid.map((row) => (
        <p key={row.key} className="mt-3">
          {row.text}
        </p>
      ))}
      {pay.weeks.length ? (
        <div className="divide-edge mt-2 divide-y">
          {pay.weeks.map((week, index) => (
            <details key={week.key} open={index === 0} className="py-3">
              <summary className="cursor-pointer font-medium">{week.title}</summary>
              {week.note ? <p className="text-muted mt-2 text-sm">{week.note}</p> : null}
              <ul className="mt-2 grid gap-3">
                {week.drivers.map((driver) => (
                  <li
                    key={driver.key}
                    className="sm:grid sm:grid-cols-2 sm:items-baseline sm:gap-4"
                  >
                    <p>
                      <span className="wrap-anywhere">{driver.name}</span>
                      <span className="text-muted block text-sm">
                        {driver.hours} in the campaign area
                      </span>
                    </p>
                    <div>
                      {driver.parts.map((part) => (
                        <p
                          key={part.status}
                          className="flex items-baseline justify-between gap-4 max-sm:mt-0.5"
                        >
                          <span className="text-muted text-sm">{part.status}</span>
                          <span className="shrink-0 font-medium tabular-nums">{part.amount}</span>
                        </p>
                      ))}
                    </div>
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </div>
      ) : (
        <p className="text-muted mt-2">No pay yet.</p>
      )}
    </Panel>
  );
}
