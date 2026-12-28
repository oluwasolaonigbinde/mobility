import { expect, it } from "vitest";
import { refundIfCancelled } from "./cancellation-refund";

type Commercial = NonNullable<Parameters<typeof refundIfCancelled>[0]>;
const now = new Date("2026-12-27T12:00:00Z");
const paid = { status: "issued", funded_amount: "500000.00" };
const campaign = (over: object = {}) =>
  ({
    invoices: [paid],
    production_start: null,
    production_can_start: false,
    printing_from: null,
    waiver: null,
    unapplied_receipts: [],
    ...over,
  }) as unknown as Commercial;
const started = { production_start: { fully_funded_at: "2026-12-20T09:00:00Z" } };
const later = "Any refund due shows on the Money tab.";

it.each([
  [
    campaign({ printing_from: "2026-12-28T13:05:00Z" }),
    "The advertiser gets a full refund if you cancel before Mon 28 Dec, 14:05.",
  ],
  [campaign(started), "Production has started, so no refund is due."],
  [
    campaign({ production_can_start: true }),
    "The time for a refund has passed, so no refund is due.",
  ],
  [
    campaign({ invoices: [{ ...paid, funded_amount: "0.00" }] }),
    "Nothing has been paid, so no refund is due.",
  ],
  // An early start was agreed but not made: the refund may still be open.
  [campaign({ production_can_start: true, waiver: { id: "w" } }), later],
  // A new design paid for on its own may still go back.
  [campaign({ ...started, invoices: [paid, { ...paid, design_change_id: "d" }] }), later],
  // Partly paid, or money on no invoice.
  [campaign(), later],
  [campaign({ invoices: [{ ...paid, funded_amount: "0.00" }], unapplied_receipts: [{}] }), later],
  // Started without a full payment on record: the server's own rule decides.
  [campaign({ production_start: { fully_funded_at: null } }), later],
  [undefined, later],
])("says what cancelling now means for a refund (%#)", (commercial, words) => {
  expect(refundIfCancelled(commercial, now)).toBe(words);
});
