import type { components } from "@/lib/api/schema";

type DesignChange = components["schemas"]["DesignChangeRead"];

/** Where a new design has got to, in the words staff and the advertiser both see. */
export const DESIGN_STEPS: Record<
  DesignChange["step"],
  { label: string; tone?: "gold" | "green" | "red" }
> = {
  in_review: { label: "In review", tone: "gold" },
  to_price: { label: "To price", tone: "gold" },
  priced: { label: "Priced", tone: "gold" },
  awaiting_payment: { label: "Awaiting payment", tone: "gold" },
  paid: { label: "Paid", tone: "green" },
  changing_cars: { label: "Cars are being changed", tone: "gold" },
  finished: { label: "Finished", tone: "green" },
  closed: { label: "Closed" },
};

/** Asked for, and neither finished nor closed. */
export const isOpenDesignChange = (change: DesignChange) =>
  change.step !== "finished" && change.step !== "closed";
