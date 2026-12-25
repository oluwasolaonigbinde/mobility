import type { Metadata } from "next";
import Link from "next/link";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { Panel } from "@/components/ui/panel";
import { StatusChip } from "@/components/ui/status-chip";
import {
  bankAccountText,
  FLEET_DRIVER_STANDING,
  FLEET_HOURS_NOTE,
  FLEET_SUSPENDED_TEXT,
  PAYMENT_RETURNED_TEXT,
  presentFleetPay,
} from "@/lib/fleet/views";
import { PAY_DAY } from "@/lib/driver/weekly-pay";
import { JoiningLink } from "./joining-link";
import { readFleet, readFleetPay } from "./read-fleet";

export const metadata: Metadata = { title: "Your fleet" };

export default async function FleetPage() {
  const [read, pay] = await Promise.all([readFleet(), readFleetPay()]);
  if (!read.available)
    return <DataUnavailable title="Your fleet" reason={read.reason} retryHref="/fleet" />;
  const fleet = read.data;
  const toSend = fleet.bank_account === "not_sent" || fleet.bank_account === "refused";
  return (
    <div className="grid gap-6">
      <h1 className="font-display text-3xl font-semibold wrap-anywhere">{fleet.name}</h1>
      {fleet.status === "suspended" ? (
        <Panel className="p-6">
          <p role="status">{FLEET_SUSPENDED_TEXT} Email us if you have a question.</p>
        </Panel>
      ) : null}
      {fleet.payment_returned ? (
        <Panel className="p-6">
          <p role="alert">{PAYMENT_RETURNED_TEXT}</p>
          <Link href="/fleet/bank-account" className="text-green mt-4 inline-block underline">
            Change bank details
          </Link>
        </Panel>
      ) : null}
      {fleet.bank_account !== "checked" ? (
        <Panel className="p-6">
          <h2 className="font-display text-xl font-semibold">Your bank account</h2>
          <p className="mt-2">{bankAccountText(fleet)}</p>
          {toSend ? (
            <Link href="/fleet/bank-account" className="text-green mt-4 inline-block underline">
              Send bank details
            </Link>
          ) : null}
        </Panel>
      ) : null}
      {fleet.join_code ? <JoiningLink code={fleet.join_code} /> : null}
      <Panel className="p-6">
        <h2 className="font-display text-xl font-semibold">Your drivers</h2>
        {fleet.drivers.length ? (
          <ul className="divide-edge mt-3 divide-y">
            {fleet.drivers.map((driver) => {
              const standing = FLEET_DRIVER_STANDING[driver.status];
              return (
                <li
                  key={driver.driver_profile_id}
                  className="flex items-center justify-between gap-4 py-3"
                >
                  <div className="min-w-0">
                    <p className="font-medium wrap-anywhere">{driver.full_name}</p>
                    <p className="text-muted mt-0.5 text-sm">
                      {[driver.plate, driver.car].filter(Boolean).join(" · ") || "No car yet"}
                    </p>
                  </div>
                  <StatusChip tone={standing.tone}>{standing.label}</StatusChip>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-muted mt-2">
            No drivers yet. A driver appears here once they&apos;ve applied with your joining link
            and sent us their details.
          </p>
        )}
      </Panel>
      {pay.available ? (
        <Money pay={presentFleetPay(pay.data)} />
      ) : (
        <DataUnavailable title="Your pay" reason={pay.reason} retryHref="/fleet" />
      )}
    </div>
  );
}

function Money({ pay }: { pay: ReturnType<typeof presentFleetPay> }) {
  return (
    <Panel className="p-6">
      <h2 className="font-display text-xl font-semibold">Your pay</h2>
      <p className="text-muted mt-2">
        {PAY_DAY} You get one transfer for each driver. {FLEET_HOURS_NOTE}
      </p>
      {pay.overpaid.map((row) => (
        <p key={row.key} className="mt-3">
          {row.text}
        </p>
      ))}
      {pay.weeks.length ? (
        <div className="divide-edge mt-3 divide-y">
          {pay.weeks.map((week, index) => (
            <details key={week.key} open={index === 0} className="py-3">
              <summary className="cursor-pointer font-medium">{week.title}</summary>
              <ul className="mt-3 grid gap-4">
                {week.drivers.map((driver) => (
                  <li key={driver.key}>
                    <div className="flex justify-between gap-4">
                      <p className="min-w-0 wrap-anywhere">{driver.name}</p>
                      <p className="shrink-0">{driver.hours} in the campaign area</p>
                    </div>
                    {driver.lines.map((line) => (
                      <p key={line} className="text-muted mt-0.5 text-sm">
                        {line}
                      </p>
                    ))}
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </div>
      ) : (
        <p className="mt-3">No pay yet. It appears here after your drivers&apos; first trips.</p>
      )}
    </Panel>
  );
}
