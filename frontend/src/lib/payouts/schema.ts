import { lagosLocalToApi } from "@/lib/campaigns/schema";
import { z } from "zod";

/** Staff enter the weekly amount, its start and an audited reason (D43, D230). */
export const payTermsFormSchema = z.object({
  campaign_id: z.string().uuid("Missing campaign"),
  weekly_amount_naira: z
    .string()
    .trim()
    .min(1, "Weekly amount is required")
    .regex(/^\d{1,12}(\.\d{1,2})?$/, "Enter the weekly amount in naira, digits only")
    .refine((v) => Number(v) > 0, "The weekly amount must be more than 0"),
  effective_from: z
    .string()
    .trim()
    .transform((value, ctx) => {
      if (value === "") return "now";
      const instant = lagosLocalToApi(value);
      if (instant) return instant;
      ctx.addIssue({ code: "custom", message: "Enter a valid date and time" });
      return z.NEVER;
    })
    .refine(
      (v) => v === "now" || new Date(v).getTime() > Date.now(),
      "The start must be in the future — past weeks change only through a correction",
    ),
  reason: z.string().trim().min(1, "A reason is required"),
});
