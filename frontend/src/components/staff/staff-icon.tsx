import { PortalIcon, type PortalIconName } from "@/components/brand/portal-icon";
import type { StaffIconName } from "@/lib/staff/workspaces";

const names: Record<StaffIconName, PortalIconName> = {
  overview: "grid",
  operations: "wheel",
  compliance: "shield",
  finance: "wallet",
  customer_service: "chat",
  administration: "sliders",
  inbox: "inbox",
  drivers: "people",
  campaigns: "megaphone",
  trips: "flag",
  bill: "bill",
  wallet: "wallet",
  companies: "building",
  today: "home",
  cars: "car",
  jobs: "calendar",
  tracking: "pin",
  reviews: "inbox",
};

/** Staff menu and workspace icons, drawn from the one portal icon set. */
export function StaffIcon({ name, className }: { name: StaffIconName; className?: string }) {
  return <PortalIcon name={names[name]} className={className} />;
}
