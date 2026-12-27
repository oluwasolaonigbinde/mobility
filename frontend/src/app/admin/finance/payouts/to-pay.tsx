import { TableToolbar } from "@/components/staff/data-table";
import { Unavailable } from "@/components/staff/states";
import { Pagination } from "@/components/ui/pagination";
import { adminValueFailure } from "@/lib/api/admin-read";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { offsetOf, searchOf } from "@/lib/staff/query";
import { payoutsHref, type PayoutQuery } from "./query";
import { ToPayTable } from "./to-pay-table";

const PAGE = 25;

/** One row per driver: what the automatic run will not pay by default, or all. */
export async function ToPay({ query, canPay }: { query: PayoutQuery; canPay: boolean }) {
  const all = query.show === "all";
  const q = searchOf(query.q);
  const offset = offsetOf(query.offset);
  const page = await createApiClient(await getSessionToken())
    .GET("/api/v1/admin/payout-batches/eligible", {
      params: { query: { manual: !all, q, limit: PAGE, offset } },
    })
    .then(({ data }) => data)
    .catch(adminValueFailure);
  const href = (next: number) => payoutsHref({ show: all ? "all" : undefined, q, offset: next });
  return (
    <>
      <TableToolbar
        label="Find pay"
        q={q ?? ""}
        searchLabel="Driver"
        placeholder="Driver name"
        autoApply
        filters={[
          {
            name: "show",
            label: "Show",
            value: all ? "all" : "",
            options: [
              { value: "", label: "By hand" },
              { value: "all", label: "By hand and automatic" },
            ],
          },
        ]}
        clearHref={q || all ? payoutsHref({}) : undefined}
      />
      <section className="staff-surface" aria-label="To pay">
        {!page ? (
          <Unavailable what="drivers to pay" retryHref={href(offset)} />
        ) : (
          <ToPayTable
            rows={page.items}
            canPay={canPay}
            empty={q ? `No match for "${q}".` : all ? "No pay is waiting." : "Nothing to pay."}
          />
        )}
      </section>
      {page ? <Pagination total={page.total} limit={PAGE} offset={offset} hrefFor={href} /> : null}
    </>
  );
}
