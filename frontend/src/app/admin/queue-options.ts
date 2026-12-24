"use server";

import { unstable_rethrow } from "next/navigation";
import { createApiClient } from "@/lib/api/client";
import { getSessionToken } from "@/lib/auth/session";
import { z } from "zod";
import { adminStatus } from "@/lib/status/admin";
import { DRIVER_STAGE_WORDS } from "@/lib/staff/driver-stages";
import { areaNames } from "@/lib/driver/usual-areas";

/** `campaign` is the pay correction picker: only campaigns with calculated trip pay. */
export type SelectionKind = "campaign" | "driver" | "driver_any" | "vehicle";
export type SelectionOption = {
  id: string;
  label: string;
  detail: string;
  unavailable?: string;
};
export async function searchOperatorOptions(input: {
  kind: SelectionKind;
  q: string;
  offset: number;
  parentId?: string;
}): Promise<{ items: SelectionOption[]; total: number; error?: string }> {
  const parsed = z
    .object({
      kind: z.enum(["campaign", "driver", "driver_any", "vehicle"]),
      q: z.string().max(120),
      offset: z.number().int().nonnegative(),
      parentId: z.string().uuid().optional(),
    })
    .safeParse(input);
  if (!parsed.success) return { items: [], total: 0, error: "Select a valid search." };
  const { kind, q, offset, parentId } = parsed.data;
  const api = createApiClient(await getSessionToken());
  try {
    if (kind === "campaign") {
      // The server lists only campaigns a correction can apply to (REQ-358).
      const { data } = await api.GET("/api/v1/admin/campaigns", {
        params: { query: { q, limit: 25, offset, correctable: true } },
      });
      if (!data) throw new Error();
      return {
        total: data.total,
        items: data.items.map((c) => ({
          id: c.id,
          label: c.name,
          detail: adminStatus(c.status, "campaign"),
        })),
      };
    }
    if (kind === "driver" || kind === "driver_any") {
      const { data } = await api.GET("/api/v1/admin/drivers", {
        params: { query: { q, limit: 25, offset } },
      });
      if (!data) throw new Error();
      return {
        total: data.total,
        items: data.items.map((d) => ({
          id: d.id,
          label: d.full_name,
          detail: `${d.email} · ${areaNames(d.usual_areas) || "No usual areas"}`,
          unavailable:
            kind === "driver_any"
              ? undefined
              : d.onboarding_status !== "active"
                ? `Driver: ${adminStatus(d.onboarding_status, "driver")}`
                : d.stage === "needs_renewal"
                  ? `Driver: ${DRIVER_STAGE_WORDS.needs_renewal}`
                  : undefined,
        })),
      };
    }
    // A vehicle: one of the chosen driver's cars.
    if (!parentId) return { items: [], total: 0, error: "Select a driver first." };
    const { data } = await api.GET("/api/v1/admin/vehicles", {
      params: { query: { q, limit: 25, offset, driver_profile_id: parentId } },
    });
    if (!data) throw new Error();
    return {
      total: data.total,
      items: data.items.map((v) => ({
        id: v.id,
        label: v.plate_number,
        detail: [v.make, v.model, adminStatus(v.status, "vehicle")].filter(Boolean).join(" · "),
        // D221: the server's one rule for a car that can be used for work now.
        unavailable: v.work_ready ? undefined : "An active approved car is required",
      })),
    };
  } catch (caught) {
    unstable_rethrow(caught);
    return { items: [], total: 0, error: "Selection list is unavailable. Try again." };
  }
}
