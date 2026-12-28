import type { components } from "@/lib/api/schema";
import { issuedInvoice } from "@/lib/billing/invoice-balance";
import { formatDayTime } from "@/lib/format";

type Commercial = components["schemas"]["AdminCampaignCommercialRead"];

/**
 * Whether cancelling now gives the advertiser money back, by the server's rule: all of it until
 * the refund window ends or production starts, then none. Said only where this read settles it.
 */
export function refundIfCancelled(
  commercial: Commercial | undefined,
  now: Date = new Date(),
): string {
  const later = "Any refund due shows on the Money tab.";
  if (!commercial) return later;
  if (commercial.printing_from && Date.parse(commercial.printing_from) > now.getTime())
    return `The advertiser gets a full refund if you cancel before ${formatDayTime(commercial.printing_from)}.`;
  // A new design that was paid for and never printed goes back on its own.
  if (commercial.invoices.some((invoice) => invoice.design_change_id)) return later;
  if (commercial.production_start?.fully_funded_at)
    return "Production has started, so no refund is due.";
  // Production could start without an early-start agreement: the wait for a refund is over.
  if (commercial.production_can_start && !commercial.waiver)
    return "The time for a refund has passed, so no refund is due.";
  const invoice = issuedInvoice(commercial);
  if (invoice && Number(invoice.funded_amount) === 0 && !commercial.unapplied_receipts.length)
    return "Nothing has been paid, so no refund is due.";
  return later;
}
