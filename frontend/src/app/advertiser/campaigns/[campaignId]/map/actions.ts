"use server";

import { unstable_rethrow } from "next/navigation";

import { publicActionError } from "@/lib/api/public-action-error";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { getSessionToken } from "@/lib/auth/session";
import { validateZoneGeometry, type ZoneGeometry } from "@/lib/zones/geometry";
import type { components } from "@/lib/api/schema";

const ZONE_TYPES = ["target", "exclusion"] as const;

const baseFields = {
  campaignId: z.string().uuid(),
  name: z.string().trim().min(1, "Give the area a name.").max(255),
  zoneType: z.enum(ZONE_TYPES),
};

const createZoneSchema = z.object({
  ...baseFields,
  geometry: z.custom<ZoneGeometry>((g) => validateZoneGeometry(g).ok, {
    message: "Draw the area again.",
  }),
});

const updateZoneSchema = z.object({
  ...baseFields,
  zoneId: z.string().uuid(),
});

const deleteZoneSchema = z.object({
  campaignId: z.string().uuid(),
  zoneId: z.string().uuid(),
});

export interface ZoneActionState {
  error?: string;
  zone?: components["schemas"]["CampaignZoneRead"];
  unknownOutcome?: boolean;
}

const NOT_SAVED = "This area couldn't be saved. Try again.";
const NOT_REMOVED = "This area couldn't be removed. Try again.";

/** `refused` is for an answer that says no; without an answer the result is unknown. */
function toState(error: unknown, refused: string): ZoneActionState {
  if (error instanceof ApiError && error.status < 500)
    return { error: publicActionError(error, undefined, refused) };
  return {
    error:
      "The area change couldn't be confirmed. Reload to check your areas before making another change.",
    unknownOutcome: true,
  };
}

export async function createZoneAction(
  input: z.input<typeof createZoneSchema>,
): Promise<ZoneActionState> {
  const parsed = createZoneSchema.safeParse(input);
  if (!parsed.success) {
    // Give the precise geometry reason when that's what failed.
    const geomCheck = validateZoneGeometry(input.geometry);
    return {
      error: !geomCheck.ok ? geomCheck.reason : (parsed.error.issues[0]?.message ?? NOT_SAVED),
    };
  }
  try {
    const api = createApiClient(await getSessionToken());
    const { data } = await api.POST("/api/v1/advertiser/campaigns/{campaign_id}/zones", {
      params: { path: { campaign_id: parsed.data.campaignId } },
      body: {
        name: parsed.data.name,
        zone_type: parsed.data.zoneType,
        // The OpenAPI schema types geometry as an opaque object; ours is
        // structurally a valid GeoJSON Polygon/MultiPolygon (validated above).
        geometry: parsed.data.geometry as unknown as Record<string, unknown>,
      },
    });
    if (
      !data ||
      data.campaign_id !== parsed.data.campaignId ||
      !z.uuid().safeParse(data.id).success
    )
      return toState(new Error("unconfirmed"), NOT_SAVED);
    revalidatePath(`/advertiser/campaigns/${parsed.data.campaignId}/map`);
    revalidatePath("/advertiser/campaigns/new");
    return { zone: data };
  } catch (error) {
    unstable_rethrow(error);
    return toState(error, NOT_SAVED);
  }
}

export async function updateZoneAction(
  input: z.input<typeof updateZoneSchema>,
): Promise<ZoneActionState> {
  const parsed = updateZoneSchema.safeParse(input);
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? NOT_SAVED };
  try {
    const api = createApiClient(await getSessionToken());
    const { data } = await api.PATCH("/api/v1/advertiser/campaigns/{campaign_id}/zones/{zone_id}", {
      params: {
        path: { campaign_id: parsed.data.campaignId, zone_id: parsed.data.zoneId },
      },
      body: { name: parsed.data.name, zone_type: parsed.data.zoneType },
    });
    if (!data || data.id !== parsed.data.zoneId || data.campaign_id !== parsed.data.campaignId)
      return toState(new Error("unconfirmed"), NOT_SAVED);
    revalidatePath(`/advertiser/campaigns/${parsed.data.campaignId}/map`);
    revalidatePath("/advertiser/campaigns/new");
    return { zone: data };
  } catch (error) {
    unstable_rethrow(error);
    return toState(error, NOT_SAVED);
  }
}

export async function deleteZoneAction(
  input: z.input<typeof deleteZoneSchema>,
): Promise<ZoneActionState> {
  const parsed = deleteZoneSchema.safeParse(input);
  if (!parsed.success) return { error: "Something went wrong. Refresh and try again." };
  try {
    const api = createApiClient(await getSessionToken());
    await api.DELETE("/api/v1/advertiser/campaigns/{campaign_id}/zones/{zone_id}", {
      params: {
        path: { campaign_id: parsed.data.campaignId, zone_id: parsed.data.zoneId },
      },
    });
  } catch (error) {
    unstable_rethrow(error);
    return toState(error, NOT_REMOVED);
  }
  revalidatePath(`/advertiser/campaigns/${parsed.data.campaignId}/map`);
  revalidatePath("/advertiser/campaigns/new");
  return {};
}
