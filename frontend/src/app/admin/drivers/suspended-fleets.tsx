import { DataTable } from "@/components/staff/data-table";
import { Panel } from "@/components/staff/review-layout";
import { Unavailable } from "@/components/staff/states";
import type { components } from "@/lib/api/schema";
import { NONE } from "@/lib/staff/none";
import { RestoreFleet } from "./restore-fleet";

/** Every suspended fleet, so one with no drivers left can still be restored. */
export function SuspendedFleets({
  fleets,
  retryHref,
}: {
  /** Undefined when they couldn't be read. */
  fleets: components["schemas"]["AdminFleetRead"][] | undefined;
  retryHref: string;
}) {
  if (!fleets)
    return (
      <Panel title="Suspended fleets">
        <Unavailable retryHref={retryHref} />
      </Panel>
    );
  if (!fleets.length) return null;
  return (
    <Panel title="Suspended fleets">
      <DataTable
        caption="Suspended fleets"
        columns={[
          { key: "fleet", header: "Fleet", cell: (row) => row.name },
          { key: "contact", header: "Contact", cell: (row) => row.contact_name },
          { key: "phone", header: "Phone", cell: (row) => row.contact_phone ?? NONE },
          {
            key: "action",
            header: "Action",
            align: "end",
            cell: (row) => <RestoreFleet fleet={row} />,
          },
        ]}
        rows={fleets}
        rowKey={(row) => row.id}
        stack="rows"
        empty={null}
      />
    </Panel>
  );
}
