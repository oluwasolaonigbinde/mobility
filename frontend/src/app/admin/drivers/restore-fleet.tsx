import { ActionDialog, DialogField } from "@/components/staff/action-dialog";
import type { components } from "@/lib/api/schema";
import { fleetStatusAction } from "./fleet-owner-actions";

/** Restore a suspended fleet, or finish a restore that stopped part way. */
export function RestoreFleet({
  fleet: { id, name, status },
}: {
  fleet: Pick<components["schemas"]["AdminFleetRead"], "id" | "name" | "status">;
}) {
  const suspended = status === "suspended";
  return (
    <ActionDialog
      label={suspended ? "Restore fleet" : "Finish restoring"}
      variant="secondary"
      title={suspended ? `Restore ${name}?` : `Finish restoring ${name}?`}
      description={
        suspended
          ? "Its drivers can take jobs again. Drivers whose checks were finished meanwhile become Active."
          : "Some of its drivers have passed their checks and are still waiting. This makes them Active."
      }
      confirmLabel={suspended ? "Restore fleet" : "Finish restoring"}
      action={fleetStatusAction}
      hidden={{ fleet_id: id, intent: "restore", name }}
    >
      <DialogField label="Reason">
        <textarea name="reason" required minLength={3} maxLength={500} />
      </DialogField>
    </ActionDialog>
  );
}
