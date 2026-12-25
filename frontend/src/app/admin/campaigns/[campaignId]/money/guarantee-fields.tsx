"use client";

import { useEffect, useRef, useState } from "react";
import { DialogField } from "@/components/staff/action-dialog";
import { MIN_GUARANTEED_CARS, type Guarantee } from "@/lib/campaigns/guarantee";
import { formatMoney } from "@/lib/format";

/** The typed prices with their guarantee and VAT, in naira; nothing until they can be read. */
function guaranteedTotal(form: FormData): string | undefined {
  const amounts = form.getAll("unit_amount").map((value) => String(value).trim() || "0");
  const vat = String(form.get("tax_percentage") ?? "").trim();
  if (![...amounts, vat].every((value) => /^\d+(\.\d+)?$/.test(value))) return undefined;
  const quantities = form.getAll("quantity").map(Number);
  const net = amounts.reduce(
    (total, amount, index) => total + Math.round(Number(amount) * 100) * quantities[index]!,
    0,
  );
  if (!(net > 0)) return undefined;
  const doubled = net * 2;
  return ((doubled + Math.round((doubled * Number(vat)) / 100)) / 100).toFixed(2);
}

/** The guarantee's tick, its cars and days, and the total the advertiser would pay. */
export function GuaranteeFields({ asked, guarantee }: { asked: boolean; guarantee?: Guarantee }) {
  const [on, setOn] = useState(asked);
  const [total, setTotal] = useState<string>();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const form = box.current?.closest("form");
    if (!form) return;
    const update = () => setTotal(guaranteedTotal(new FormData(form)));
    update();
    form.addEventListener("input", update);
    return () => form.removeEventListener("input", update);
  }, []);
  return (
    <div ref={box} className="grid gap-4">
      <label className="staff-check">
        <input
          type="checkbox"
          name="guarantee"
          checked={on}
          onChange={(event) => setOn(event.target.checked)}
        />
        Guarantee cars and days (doubles the price)
      </label>
      {on ? (
        <>
          <DialogField label="Guaranteed cars" hint={`At least ${MIN_GUARANTEED_CARS}.`}>
            <input
              name="guarantee_cars"
              type="number"
              min={MIN_GUARANTEED_CARS}
              required
              defaultValue={guarantee?.cars}
            />
          </DialogField>
          <DialogField
            label="Guaranteed days"
            hint="Count only days cars will really drive. Full weekly pay takes 40 hours, often five days."
          >
            <input
              name="guarantee_days"
              type="number"
              min={1}
              required
              defaultValue={guarantee?.days}
            />
          </DialogField>
          <p className="staff-note" aria-live="polite">
            {total
              ? `Total with the guarantee and VAT: ${formatMoney(total, "NGN")}`
              : "Enter the prices to see the total with the guarantee."}
          </p>
        </>
      ) : null}
    </div>
  );
}
