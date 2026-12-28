import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import type { components } from "@/lib/api/schema";
import { fleetStatusAction } from "./fleet-owner-actions";

type Fleet = Pick<components["schemas"]["AdminFleetRead"], "id" | "name" | "status">;

const reason = (
  <DialogField label="Reason">
    <textarea name="reason" required minLength={3} maxLength={500} />
  </DialogField>
);

/** From the Fleets list only: on one driver's record it would stop every other driver too. */
export function SuspendFleet({ fleet: { id, name } }: { fleet: Fleet }) {
  return (
    <ActionDialog
      label="Suspend fleet"
      variant="link"
      tone="danger"
      title={`Suspend ${name}?`}
      description="This is for the whole fleet: none of its drivers can take jobs or start trips. A running trip can finish, and earned pay is still sent. We email the owner."
      confirmLabel="Suspend fleet"
      action={fleetStatusAction}
      hidden={{ fleet_id: id, intent: "suspend", name }}
    >
      {reason}
    </ActionDialog>
  );
}

/** Restore a suspended fleet, or finish a restore that stopped part way. */
export function RestoreFleet({
  fleet: { id, name, status },
  variant,
}: {
  fleet: Fleet;
  variant: "link" | "secondary";
}) {
  const suspended = status === "suspended";
  return (
    <ActionDialog
      label={suspended ? "Restore fleet" : "Finish restoring"}
      variant={variant}
      title={suspended ? `Restore ${name}?` : `Finish restoring ${name}?`}
      description={
        suspended
          ? "Its drivers can take jobs again. Drivers whose checks were finished meanwhile become Active. We email the owner."
          : "Some of its drivers have passed their checks and are still waiting. This makes them Active."
      }
      confirmLabel={suspended ? "Restore fleet" : "Finish restoring"}
      action={fleetStatusAction}
      hidden={{ fleet_id: id, intent: "restore", name }}
    >
      {reason}
    </ActionDialog>
  );
}
