import Link from "next/link";
import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { Chip } from "@/components/staff/chips";
import { MailLink, PhoneLink } from "@/components/staff/contact-links";
import { Facts, Panel } from "@/components/staff/review-layout";
import { Unavailable } from "@/components/staff/states";
import { BankPicker } from "@/components/driver/bank-picker";
import { adminValueFailure } from "@/lib/api/admin-read";
import type { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { completePages } from "@/lib/complete-pages";
import { FLEET_STATUS } from "@/lib/staff/fleets";
import { addBankAction, changeFleetAction } from "../fleet-owner-actions";
import { RestoreFleet } from "../fleet-status-dialogs";

type Driver = components["schemas"]["AdminDriverProfileRead"];

const reason = (
  <DialogField label="Reason">
    <textarea name="reason" required minLength={3} maxLength={500} />
  </DialogField>
);

type Api = ReturnType<typeof createApiClient>;
type Fleets = components["schemas"]["AdminFleetRead"][] | undefined;

/** The active fleets a driver could move to; undefined when they couldn't be read. */
export const readOtherFleets = (api: Api, driver: Driver): Promise<Fleets> =>
  completePages((offset) =>
    api.GET("/api/v1/admin/fleets", {
      params: { query: { status: "active", limit: 100, offset } },
    }),
  ).then((items) => items.filter((item) => item.id !== driver.fleet?.id), adminValueFailure);

/**
 * Moving a driver between fleets, or into their first: "Change fleet" on the Fleet panel,
 * "Add to a fleet" among the record's actions.
 */
export function changeFleetDialog(driver: Driver, others: Fleets) {
  const { fleet, full_name: name } = driver;
  return {
    label: fleet ? "Change fleet" : "Add to a fleet",
    title: fleet ? `Change ${name}'s fleet` : `Add ${name} to a fleet`,
    description:
      driver.stage === "applied"
        ? "If they already sent a car, they send it again from their application link. We email the driver."
        : "Pay from jobs already accepted still goes to whoever was agreed then. Their cars are retired: add them again here, and the driver sends new papers. We email the driver.",
    confirmLabel: fleet ? "Change fleet" : "Add to fleet",
    action: changeFleetAction,
    hidden: { driver_id: driver.id, name },
    children: others ? (
      <>
        <DialogField label={fleet ? "New fleet" : "Fleet"}>
          <select name="fleet_id" required defaultValue="">
            <option value="" disabled>
              Choose
            </option>
            {fleet ? <option value="none">No fleet: the driver is paid</option> : null}
            {others.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
        </DialogField>
        {reason}
      </>
    ) : (
      <Unavailable what="the fleets" />
    ),
  };
}

/**
 * The fleet paid for a driver's jobs, and what staff can change about it. A driver outside a
 * fleet has no panel, unless their own account is still owed pay and needs its bank details.
 */
export function FleetPanel({
  driver,
  others,
  canMove,
  canRestore,
  canAddBank,
}: {
  driver: Driver;
  /** The other fleets; undefined when they couldn't be read. */
  others: Fleets;
  canMove: boolean;
  canRestore: boolean;
  canAddBank: boolean;
}) {
  const { fleet, own_account: account, full_name: name } = driver;
  const addBank =
    account && canAddBank ? (
      <ActionDialog
        label="Add bank details"
        variant="secondary"
        title={`Add ${name}'s own bank details`}
        description="For pay this driver is still owed from before they joined the fleet. Make a small test transfer to the account first. It counts as checked, and we email the driver."
        confirmLabel="Add bank details"
        action={addBankAction}
        hidden={{ payee_id: account.payee_id, name }}
      >
        <BankPicker />
        <DialogField label="Account number">
          <input
            name="account_number"
            required
            inputMode="numeric"
            pattern="[0-9]{10}"
            maxLength={10}
            autoComplete="off"
          />
        </DialogField>
        <DialogField label="Account name">
          <input name="account_name" required maxLength={255} autoComplete="off" />
        </DialogField>
        <DialogField label="Test-transfer reference">
          <input name="verification_reference" required maxLength={512} autoComplete="off" />
        </DialogField>
      </ActionDialog>
    ) : null;
  if (!fleet)
    return addBank ? (
      <Panel title="Bank details">
        <div className="staff-section-actions">{addBank}</div>
      </Panel>
    ) : null;
  const restorable = canRestore && (fleet.status === "suspended" || fleet.restore_unfinished);
  return (
    <Panel
      title="Fleet"
      action={
        fleet.status === "active" ? undefined : (
          <Chip tone={FLEET_STATUS[fleet.status].tone}>{FLEET_STATUS[fleet.status].label}</Chip>
        )
      }
    >
      <Facts
        items={[
          {
            label: "Company",
            // Suspending a fleet stops every one of its drivers: that is done from the list.
            value: (
              <Link href="/admin/drivers?tab=fleets" className="staff-link">
                {fleet.name}
              </Link>
            ),
          },
          { label: "Contact", value: fleet.contact_name },
          {
            label: "Phone",
            value: fleet.contact_phone ? <PhoneLink number={fleet.contact_phone} /> : undefined,
          },
          { label: "Email", value: <MailLink address={fleet.contact_email} /> },
        ]}
      />
      {canMove || restorable || addBank ? (
        <div className="staff-section-actions">
          {canMove ? (
            <ActionDialog {...changeFleetDialog(driver, others)} variant="secondary" />
          ) : null}
          {restorable ? <RestoreFleet fleet={fleet} variant="secondary" /> : null}
          {addBank}
        </div>
      ) : null}
    </Panel>
  );
}
