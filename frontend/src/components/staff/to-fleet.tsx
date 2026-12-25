/** Under a driver's name: the fleet their pay goes to. Nothing when it goes to the driver. */
export function ToFleet({ name }: { name: string | null }) {
  return name ? <span className="staff-sub">to {name}</span> : null;
}
