import Link from "next/link";
import { DataTable } from "@/components/staff/data-table";
import { Empty, Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import type { components } from "@/lib/api/schema";
import { getSessionToken } from "@/lib/auth/session";
import { shortDay, waitingFor } from "@/lib/staff/format";
import { NONE } from "@/lib/staff/none";
import { offsetOf } from "@/lib/staff/query";
import { BankCheckButton } from "./bank-check-button";
import { payoutsHref, type PayoutQuery } from "./query";

type Driver = components["schemas"]["AdminDriverProfileRead"];
const PAGE = 25;

/** Applicants whose bank account waits for Finance's test transfer, oldest first. */
export async function BankChecks({ query, canCheck }: { query: PayoutQuery; canCheck: boolean }) {
  const offset = offsetOf(query.offset);
  const page = await createApiClient(await getSessionToken())
    .GET("/api/v1/admin/drivers", {
      params: { query: { review: "bank_check", limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const now = new Date();
  const href = (next: number) => payoutsHref({ tab: "bank-checks", offset: next });
  return (
    <>
      <section className="staff-surface" aria-label="Bank checks">
        {!page ? (
          <Unavailable retryHref={href(offset)} />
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
                // When the bank details were sent, the same moment Waiting counts from: a
                // phone row shows only how long it has waited.
                key: "since",
                header: "Since",
                cell: (driver) => (
                  <span className="staff-num max-sm:hidden">
                    {shortDay(driver.waiting_since) ?? "—"}
                  </span>
                ),
              },
              {
                key: "waiting",
                header: "Waiting",
                cell: (driver) => {
                  const waiting = waitingFor(driver.waiting_since, now);
                  return waiting ? (
                    <span className="staff-num">
                      <span className="sm:hidden">Waiting </span>
                      {waiting}
                    </span>
                  ) : (
                    NONE
                  );
                },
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
