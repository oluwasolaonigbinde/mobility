import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import { Chip } from "@/components/staff/chips";
import { Facts, Panel } from "@/components/staff/review-layout";
import { Unavailable } from "@/components/staff/states";
import { BankPicker } from "@/components/driver/bank-picker";
import { adminValueFailure } from "@/lib/api/admin-read";
import type { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { completePages } from "@/lib/complete-pages";
import { FLEET_STATUS } from "@/lib/staff/fleets";
import { addBankAction, changeFleetAction, fleetStatusAction } from "../fleet-owner-actions";

type Driver = components["schemas"]["AdminDriverProfileRead"];

const reason = (
  <DialogField label="Reason">
    <textarea name="reason" required minLength={3} maxLength={500} />
  </DialogField>
);

/** Who is paid for a driver's jobs, and what staff can change about it. */
export async function FleetPanel({
  driver,
  api,
  canMove,
  canSuspend,
  canAddBank,
}: {
  driver: Driver;
  api: ReturnType<typeof createApiClient>;
  canMove: boolean;
  canSuspend: boolean;
  canAddBank: boolean;
}) {
  const { fleet, own_account: account, full_name: name } = driver;
  if (!fleet && !canMove) return null;
  const others = canMove
    ? await completePages((offset) =>
        api.GET("/api/v1/admin/fleets", {
          params: { query: { status: "active", limit: 100, offset } },
        }),
      ).then((items) => items.filter((item) => item.id !== fleet?.id), adminValueFailure)
    : undefined;
  const suspended = fleet?.status === "suspended";
  return (
    <Panel
      title="Fleet"
      action={
        fleet ? (
          <Chip tone={FLEET_STATUS[fleet.status].tone}>{FLEET_STATUS[fleet.status].label}</Chip>
        ) : undefined
      }
    >
      {fleet ? (
        <Facts
          items={[
            { label: "Company", value: fleet.name },
            { label: "Contact", value: fleet.contact_name },
            { label: "Phone", value: fleet.contact_phone },
            { label: "Email", value: <span className="break-all">{fleet.contact_email}</span> },
          ]}
        />
      ) : (
        <p className="staff-section-pad text-sm">Not in a fleet. {name} is paid for their jobs.</p>
      )}
      <div className="staff-section-actions p-4">
        {canMove && (fleet || !others || others.length) ? (
          <ActionDialog
            label="Change fleet"
            variant="secondary"
            title={`Change ${name}'s fleet`}
            description="Pay from jobs already accepted still goes to whoever was agreed then. Their cars are retired: add them again here, and the driver sends new papers. We email the driver."
            confirmLabel="Change fleet"
            action={changeFleetAction}
            hidden={{ driver_id: driver.id, name }}
          >
            {others ? (
              <>
                <DialogField label="New fleet">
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
              <Unavailable />
            )}
          </ActionDialog>
        ) : null}
        {fleet && canSuspend && fleet.status === "active" ? (
          <ActionDialog
            label="Suspend fleet"
            variant="danger"
            tone="danger"
            title={`Suspend ${fleet.name}?`}
            description="This is for the whole fleet: none of its drivers can take jobs or start trips. A running trip can finish, and earned pay is still sent."
            confirmLabel="Suspend fleet"
            action={fleetStatusAction}
            hidden={{ fleet_id: fleet.id, intent: "suspend", name: fleet.name }}
          >
            {reason}
          </ActionDialog>
        ) : null}
        {fleet && canSuspend && (suspended || fleet.restore_unfinished) ? (
          <ActionDialog
            label={suspended ? "Restore fleet" : "Finish restoring"}
            variant="secondary"
            title={suspended ? `Restore ${fleet.name}?` : `Finish restoring ${fleet.name}?`}
            description={
              suspended
                ? "Its drivers can take jobs again. Drivers whose checks were finished meanwhile become Active."
                : "Some of its drivers have passed their checks and are still waiting. This makes them Active."
            }
            confirmLabel={suspended ? "Restore fleet" : "Finish restoring"}
            action={fleetStatusAction}
            hidden={{ fleet_id: fleet.id, intent: "restore", name: fleet.name }}
          >
            {reason}
          </ActionDialog>
        ) : null}
        {account && canAddBank ? (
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
        ) : null}
      </div>
    </Panel>
  );
}
