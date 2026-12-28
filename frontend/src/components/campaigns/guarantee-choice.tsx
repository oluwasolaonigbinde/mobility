import type { ComponentProps } from "react";
import { MIN_GUARANTEED_CARS } from "@/lib/campaigns/guarantee";

/** Asking for a guarantee with the campaign's other details (D238). */
export function GuaranteeChoice(props: ComponentProps<"input">) {
  return (
    <label className="flex items-start gap-3 text-sm">
      <input type="checkbox" className="mt-1" {...props} />
      <span>
        Guarantee the number of cars and days. At least {MIN_GUARANTEED_CARS} cars. This doubles the
        price.
      </span>
    </label>
  );
}
