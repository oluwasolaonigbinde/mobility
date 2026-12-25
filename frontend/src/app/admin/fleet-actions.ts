"use server";

import { publicActionError } from "@/lib/api/public-action-error";
import { revalidatePath } from "next/cache";
import { unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { getSessionToken } from "@/lib/auth/session";
import { requireRole } from "@/lib/auth/current-user";
import type { ActionResult } from "@/components/staff/action-dialog";
import { formProblem } from "@/lib/api/form-problem";
import { DISTRICTS } from "@/lib/driver/usual-areas";
import { acceptedCarYear, CAR_YEAR_MESSAGE } from "@/lib/apply/car-year";

const usualAreas = z.array(z.enum(DISTRICTS)).min(1, "Choose at least one area.");

function toState(error: unknown): { error: string } {
  if (error instanceof ApiError)
    return {
      error: publicActionError(error, {
        VEHICLE_APPROVAL_REQUIRED: "The car's documents need approving first.",
      }),
    };
  return { error: "Couldn't reach the server. Try again." };
}

// --- driver profiles ---------------------------------------------------------

const createDriverSchema = z.object({
  user_id: z.string().uuid("Pick the driver"),
  license_number: z
    .string()
    .trim()
    .max(64, "Keep the licence number under 64 characters.")
    .transform((v) => (v === "" ? null : v)),
  usual_areas: usualAreas,
  country_code: z
    .string()
    .trim()
    .toUpperCase()
    .transform((v) => (v === "" ? null : v))
    .pipe(z.string().length(2, "Enter a two-letter country code, e.g. NG for Nigeria.").nullable()),
});

const addDriverSchema = z.object({
  full_name: z.string().trim().min(1, "Enter a full name.").max(255, "Keep the name shorter."),
  email: z.string().trim().toLowerCase().email("Enter a valid email."),
  phone: z
    .string()
    .trim()
    .max(32, "Enter a phone number of up to 32 characters.")
    .transform((v) => (v === "" ? null : v)),
  usual_areas: usualAreas,
});

/**
 * Add driver starts the same application Apply does: the driver is emailed the normal link
 * and finishes their details, documents and car there. Lands on the new driver's page.
 */
export async function addDriverAction(formData: FormData): Promise<ActionResult> {
  const field = (name: string) => formData.get(name) ?? "";
  const parsed = addDriverSchema.safeParse({
    full_name: field("full_name"),
    email: field("email"),
    phone: field("phone"),
    usual_areas: formData.getAll("usual_areas"),
  });
  if (!parsed.success)
    return { error: formProblem(parsed.error, ["full_name", "email", "phone", "usual_areas"]) };
  let driverId: string | undefined;
  try {
    const { data } = await createApiClient(await getSessionToken()).POST("/api/v1/admin/drivers", {
      body: parsed.data,
    });
    driverId = data?.id;
  } catch (error) {
    if (error instanceof ApiError)
      return {
        error: publicActionError(error, {
          DUPLICATE_EMAIL: "That email already has a login.",
          EMAIL_NOT_CONFIGURED: "Email isn't set up, so the application link can't be sent.",
        }),
      };
    return { error: "Couldn't reach the server. Try again." };
  }
  if (!driverId) return { error: "Couldn't reach the server. Try again." };
  revalidatePath("/admin/drivers", "layout");
  return {
    done: `Application link sent to ${parsed.data.email}`,
    next: `/admin/drivers/${driverId}`,
  };
}

// --- vehicles ------------------------------------------------------------------

/** Edit a driver's usual areas, country and licence number. */
export async function editDriverAction(formData: FormData): Promise<ActionResult> {
  await requireRole("admin");
  const parsed = createDriverSchema
    .extend({
      license_number: z
        .string()
        .trim()
        .max(128, "Keep the licence number under 128 characters.")
        .transform((v) => (v === "" ? null : v)),
    })
    .safeParse({
      user_id: formData.get("driver_profile_id"),
      license_number: formData.get("license_number") ?? "",
      usual_areas: formData.getAll("usual_areas"),
      country_code: formData.get("country_code") ?? "",
    });
  if (!parsed.success)
    return {
      error: formProblem(parsed.error, ["license_number", "usual_areas", "country_code"]),
    };
  const { user_id: driver_profile_id, ...body } = parsed.data;
  try {
    await createApiClient(await getSessionToken()).PATCH(
      "/api/v1/admin/drivers/{driver_profile_id}",
      {
        params: { path: { driver_profile_id } },
        body,
      },
    );
  } catch (error) {
    unstable_rethrow(error);
    return toState(error);
  }
  revalidatePath("/admin/drivers", "layout");
  return { done: "Details saved" };
}

const createVehicleSchema = z.object({
  user_id: z.string().uuid("Pick the driver"),
  plate_number: z
    .string()
    .trim()
    .min(2, "Enter the plate number.")
    .max(32, "Keep the plate number under 32 characters."),
  plate_country_code: z
    .string()
    .trim()
    .toUpperCase()
    .pipe(z.string().length(2, "Enter a two-letter country code, e.g. NG for Nigeria.")),
  vehicle_type: z.enum(["car"]),
  make: z
    .string()
    .trim()
    .max(80, "Keep the make under 80 characters.")
    .transform((v) => (v === "" ? null : v)),
  model: z
    .string()
    .trim()
    .max(80, "Keep the model under 80 characters.")
    .transform((v) => (v === "" ? null : v)),
  year: z
    .string()
    .transform(acceptedCarYear)
    .pipe(z.number({ error: CAR_YEAR_MESSAGE })),
  color: z
    .string()
    .trim()
    .max(40, "Keep the colour under 40 characters.")
    .transform((v) => (v === "" ? null : v)),
  status: z.enum(["active", "pending"]),
});

/** Add a car to a driver: in use at once, or waiting for its papers. */
export async function addCarAction(formData: FormData): Promise<ActionResult> {
  const parsed = createVehicleSchema.safeParse({
    user_id: formData.get("user_id"),
    plate_number: formData.get("plate_number"),
    plate_country_code: formData.get("plate_country_code") ?? "NG",
    vehicle_type: formData.get("vehicle_type") ?? "car",
    make: formData.get("make") ?? "",
    model: formData.get("model") ?? "",
    year: formData.get("year") ?? "",
    color: formData.get("color") ?? "",
    status: formData.get("status"),
  });
  if (!parsed.success)
    return {
      error: formProblem(parsed.error, [
        "plate_number",
        "plate_country_code",
        "make",
        "model",
        "year",
        "color",
      ]),
    };
  const { user_id, ...vehicle } = parsed.data;
  try {
    await createApiClient(await getSessionToken()).POST(
      "/api/v1/admin/drivers/{user_id}/vehicles",
      {
        params: { path: { user_id } },
        body: vehicle,
      },
    );
  } catch (error) {
    unstable_rethrow(error);
    return toState(error);
  }
  revalidatePath("/admin/drivers", "layout");
  revalidatePath("/admin/cars");
  return {
    done:
      vehicle.status === "active"
        ? `${vehicle.plate_number} added`
        : `${vehicle.plate_number} added. The driver sends its papers in Profile.`,
  };
}

const vehicleStatusSchema = z.object({
  vehicle_id: z.string().uuid(),
  status: z.enum(["active", "inactive", "suspended"]),
  plate: z.string().max(64),
});

const CAR_DONE = { active: "restored", inactive: "retired", suspended: "suspended" } as const;

/** Suspend, retire or restore a car. A restored car is active again only when its documents
 * are currently approved; otherwise the server returns it waiting for documents (D219). */
export async function carStatusAction(formData: FormData): Promise<ActionResult> {
  const parsed = vehicleStatusSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "This changed since you opened it. Reload the page." };
  let resulting: string | undefined;
  try {
    const { data } = await createApiClient(await getSessionToken()).PATCH(
      "/api/v1/admin/vehicles/{vehicle_id}",
      {
        params: { path: { vehicle_id: parsed.data.vehicle_id } },
        body: { status: parsed.data.status },
      },
    );
    resulting = data?.status;
  } catch (error) {
    unstable_rethrow(error);
    return toState(error);
  }
  revalidatePath("/admin/drivers", "layout");
  revalidatePath("/admin/cars");
  if (parsed.data.status === "active" && resulting === "pending")
    return { done: `${parsed.data.plate} restored. Waiting for documents.` };
  return { done: `${parsed.data.plate} ${CAR_DONE[parsed.data.status]}` };
}
