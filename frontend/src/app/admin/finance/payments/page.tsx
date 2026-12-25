import type { Metadata } from "next";
import { workspaceAccess } from "@/components/staff/workspace-access";
import { ViewTabs } from "@/components/ui/tabs";
import { readSourceCounts, sourceCount } from "@/lib/staff/counts";
import { sumSources, WORK_SOURCES } from "@/lib/staff/workspaces";
import { Funding } from "./funding";
import { Invoices } from "./invoices";
import { PAYMENT_TABS, type PaymentQuery, type PaymentTab } from "./query";
import { Quotations } from "./quotations";
import { Received } from "./received";
import { Refunds } from "./refunds";

export const metadata: Metadata = { title: "Advertiser payments" };

/**
 * Money from advertisers. Every action belongs to a campaign and happens on its Money
 * tab; this page lists what waits and what was paid. The one exception is the rare
 * invoice the server could not issue at acceptance, issued from the To issue list.
 */
export default async function AdvertiserPaymentsPage({
  searchParams,
}: {
  searchParams: Promise<PaymentQuery>;
}) {
  const { access, refusal } = await workspaceAccess("finance");
  if (refusal) return refusal;
  const query = await searchParams;
  const tab = PAYMENT_TABS.find((item) => item.id === query.tab)?.id ?? "quotations";
  const counts = await readSourceCounts();
  const href = (id: PaymentTab) =>
    `/admin/finance/payments${id === "quotations" ? "" : `?tab=${id}`}`;
  // Invoices with work waiting opens the view that lists it: To issue first.
  const tabHref = ({ id, sources }: (typeof PAYMENT_TABS)[number]) => {
    const waiting = id === "invoices" && sources.find((source) => sourceCount(counts, source));
    return waiting ? WORK_SOURCES[waiting]!.href : href(id);
  };
  const tabCount = (sources: readonly string[]) =>
    !sources.length
      ? undefined
      : sources.length === 1
        ? sourceCount(counts, sources[0]!)
        : sumSources(counts, sources);
  return (
    <>
      <header className="staff-head">
        <h1>Advertiser payments</h1>
      </header>
      <ViewTabs
        fit
        label="Advertiser payments"
        items={PAYMENT_TABS.map((item) => ({
          href: tabHref(item),
          label: item.label,
          active: item.id === tab,
          count: tabCount(item.sources),
        }))}
      />
      {tab === "quotations" ? (
        <Quotations query={query} />
      ) : tab === "invoices" ? (
        <Invoices
          query={query}
          canIssue={access.can("invoices.manage")}
          toIssueCount={sourceCount(counts, "to_invoice")}
        />
      ) : tab === "funding" ? (
        <Funding query={query} counts={counts} />
      ) : tab === "received" ? (
        <Received query={query} />
      ) : (
        <Refunds query={query} />
      )}
    </>
  );
}
