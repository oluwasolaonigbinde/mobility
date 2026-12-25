import type { Metadata } from "next";
import Link from "next/link";
import { DataUnavailable } from "@/components/ui/data-unavailable";
import { Panel } from "@/components/ui/panel";
import { StatusChip } from "@/components/ui/status-chip";
import { bankAccountText, FLEET_DRIVER_STANDING, FLEET_SUSPENDED_TEXT } from "@/lib/fleet/views";
import { JoiningLink } from "./joining-link";
import { readFleet } from "./read-fleet";

export const metadata: Metadata = { title: "Your fleet" };

export default async function FleetPage() {
  const read = await readFleet();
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
    </div>
  );
}
