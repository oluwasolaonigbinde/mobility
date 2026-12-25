import { Chip } from "@/components/staff/chips";
import { DataTable } from "@/components/staff/data-table";
import { Panel } from "@/components/staff/review-layout";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import type { components } from "@/lib/api/schema";
import { FLEET_STATUS } from "@/lib/staff/fleets";
import { NONE } from "@/lib/staff/none";
import { RestoreFleet, SuspendFleet } from "./fleet-status-dialogs";

type Fleet = components["schemas"]["AdminFleetRead"];

/** Every fleet, so one with no drivers can still be found, suspended or restored. */
export function Fleets({
  page,
  limit,
  offset,
  hrefFor,
  canChange,
}: {
  /** Undefined when they couldn't be read. */
  page: components["schemas"]["AdminFleetListResponse"] | undefined;
  limit: number;
  offset: number;
  hrefFor: (offset: number) => string;
  canChange: boolean;
}) {
  if (!page)
    return (
      <Panel title="Fleets">
        <Unavailable retryHref={hrefFor(offset)} />
      </Panel>
    );
  if (!page.total) return null;
  return (
    <Panel title="Fleets">
      <DataTable<Fleet>
        caption="Fleets"
        columns={[
          {
            key: "fleet",
            header: "Fleet",
            cell: (row) => <span className="font-medium">{row.name}</span>,
          },
          {
            key: "contact",
            header: "Contact",
            cell: (row) => (
              <>
                {row.contact_name}
                <span className="staff-sub break-all">{row.contact_email}</span>
              </>
            ),
          },
          { key: "phone", header: "Phone", cell: (row) => row.contact_phone ?? NONE },
          {
            key: "status",
            header: "Status",
            phone: "amount",
            cell: (row) => (
              <Chip tone={FLEET_STATUS[row.status].tone}>{FLEET_STATUS[row.status].label}</Chip>
            ),
          },
          ...(canChange
            ? [
                {
                  key: "action",
                  header: "Action",
                  align: "end" as const,
                  cell: (row: Fleet) =>
                    row.status === "active" ? (
                      <SuspendFleet fleet={row} />
                    ) : row.status === "suspended" ? (
                      <RestoreFleet fleet={row} />
                    ) : null,
                },
              ]
            : []),
        ]}
        rows={page.items}
        rowKey={(row) => row.id}
        stack="rows"
        empty={<Empty>No fleets on this page.</Empty>}
      />
      <div className="px-4 pb-4 sm:px-6">
        <Pagination total={page.total} limit={limit} offset={offset} hrefFor={hrefFor} />
      </div>
    </Panel>
  );
}
