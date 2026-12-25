import type { ChipTone } from "@/components/staff/chips";
import type { components } from "@/lib/api/schema";

/** A fleet's standing in staff words. */
export const FLEET_STATUS: Record<
  components["schemas"]["FleetStatus"],
  { label: string; tone: ChipTone }
> = {
  pending: { label: "Waiting for bank check", tone: "gold" },
  active: { label: "Active", tone: "green" },
  suspended: { label: "Suspended", tone: "red" },
};
