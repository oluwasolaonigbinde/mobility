import Link from "next/link";
import { ActionDialog } from "@/components/staff/action-dialog";
import { DataTable } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { shortDay } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { offsetOf } from "@/lib/staff/query";
import { confirmFleetBankAction, refuseFleetBankAction } from "../../drivers/fleet-owner-actions";
import { BankCheckFields } from "../../drivers/[driverId]/bank-check-fields";
import { BankCheckButton } from "./bank-check-button";
import { payoutsHref, type PayoutQuery } from "./query";

type Driver = components["schemas"]["AdminDriverProfileRead"];
type Fleet = components["schemas"]["AdminFleetRead"];
const PAGE = 25;

/** When the bank details were sent in: oldest first, the order both lists keep. */
function SentIn({ at }: { at?: string | null }) {
  const sent = shortDay(at);
  return sent ? (
    <span className="staff-num">
      {/* A phone row has no column names: the day says what it is. */}
      <span className="sm:hidden">Sent in </span>
      {sent}
    </span>
  ) : (
    NONE
  );
}

/** Drivers and fleets whose bank account waits for Finance's test transfer, oldest first. */
export async function BankChecks({ query, canCheck }: { query: PayoutQuery; canCheck: boolean }) {
  const offset = offsetOf(query.offset);
  const fleetsOffset = offsetOf(query.fleets_offset);
  const api = createApiClient(await getSessionToken());
  const [page, fleets] = await Promise.all([
    api
      .GET("/api/v1/admin/drivers", {
        params: { query: { review: "bank_check", limit: PAGE, offset } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
    api
      .GET("/api/v1/admin/fleets", {
        params: { query: { bank_check: true, limit: PAGE, offset: fleetsOffset } },
      })
      .then(({ data }) => data)
      .catch(adminValueFailure),
  ]);
  const at = (next: { offset?: number; fleets_offset?: number }) =>
    payoutsHref({
      tab: "bank-checks",
      offset: (next.offset ?? offset) || undefined,
      fleets_offset: (next.fleets_offset ?? fleetsOffset) || undefined,
    });
  const href = (next: number) => at({ offset: next });
  const fleetsHref = (next: number) => at({ fleets_offset: next });
  return (
    <>
      {!fleets || fleets.total ? (
        <section className="staff-surface mb-6" aria-labelledby="fleet-bank-checks">
          <div className="staff-panel-head">
            <h2 id="fleet-bank-checks">Fleets</h2>
          </div>
          {!fleets ? (
            <Unavailable what="fleet bank checks" retryHref={fleetsHref(fleetsOffset)} />
          ) : (
            <DataTable<Fleet>
              caption="Fleet bank details waiting for a check"
              rows={fleets.items}
              rowKey={(fleet) => fleet.id}
              stack="rows"
              empty={<Empty>No fleets on this page.</Empty>}
              columns={[
                {
                  key: "fleet",
                  header: "Company",
                  cell: (fleet) => (
                    <>
                      <span className="font-medium">{fleet.name}</span>
                      <span className="staff-sub">
                        {[fleet.contact_name, fleet.contact_phone].filter(Boolean).join(", ")}
                      </span>
                      <span className="staff-sub break-all">{fleet.contact_email}</span>
                    </>
                  ),
                },
                {
                  key: "sent",
                  header: "Sent in",
                  cell: (fleet) => <SentIn at={fleet.bank_account_sent_at} />,
                },
                ...(canCheck
                  ? [
                      {
                        key: "check",
                        header: "Action",
                        align: "end" as const,
                        phone: "action" as const,
                        cell: (fleet: Fleet) => <FleetBankCheck fleet={fleet} />,
                      },
                    ]
                  : []),
              ]}
            />
          )}
          {fleets ? (
            <Pagination
              total={fleets.total}
              limit={PAGE}
              offset={fleetsOffset}
              hrefFor={fleetsHref}
            />
          ) : null}
        </section>
      ) : null}
      <section className="staff-surface" aria-label="Bank checks">
        {!page ? (
          <Unavailable what="driver bank checks" retryHref={href(offset)} />
        ) : (
          <DataTable<Driver>
            caption="Bank details waiting for a check"
            rows={page.items}
            rowKey={(driver) => driver.id}
            stack="rows"
            empty={<Empty>No bank checks waiting.</Empty>}
            columns={[
              {
                key: "driver",
                header: "Driver",
                cell: (driver) => (
                  <Link href={`/admin/drivers/${driver.id}`} className="staff-row-link font-medium">
                    {driver.full_name}
                  </Link>
                ),
              },
              {
                key: "sent",
                header: "Sent in",
                cell: (driver) => <SentIn at={driver.waiting_since} />,
              },
              ...(canCheck
                ? [
                    {
                      key: "check",
                      header: "Action",
                      align: "end" as const,
                      phone: "action" as const,
                      cell: (driver: Driver) => (
                        <BankCheckButton driverId={driver.id} name={driver.full_name} />
                      ),
                    },
                  ]
                : []),
            ]}
          />
        )}
      </section>
      {page ? <Pagination total={page.total} limit={PAGE} offset={offset} hrefFor={href} /> : null}
    </>
  );
}

/** Check a fleet's account: the test transfer proves it, or the fleet is asked for another. */
function FleetBankCheck({ fleet }: { fleet: Fleet }) {
  const versionId = fleet.bank_account_version_id;
  if (!versionId) return NONE;
  const hidden = { fleet_id: fleet.id, bank_account_version_id: versionId, name: fleet.name };
  return (
    <div className="staff-section-actions justify-end">
      <ActionDialog
        label="Check bank details"
        title={`Check bank details for ${fleet.name}`}
        confirmLabel="Mark as checked"
        className="staff-btn staff-btn-secondary staff-btn-small"
        action={confirmFleetBankAction}
        hidden={hidden}
      >
        <BankCheckFields versionId={versionId} />
      </ActionDialog>
      <ActionDialog
        label="Couldn't confirm"
        title={`Couldn't confirm ${fleet.name}'s account?`}
        description="We email the fleet and ask for other bank details."
        confirmLabel="Ask for other details"
        className="staff-btn staff-btn-secondary staff-btn-small"
        action={refuseFleetBankAction}
        hidden={hidden}
      />
    </div>
  );
}
