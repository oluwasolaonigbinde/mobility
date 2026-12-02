"use server";

import { publicActionError } from "@/lib/api/public-action-error";
import { revalidatePath } from "next/cache";
import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { createApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { getSessionToken } from "@/lib/auth/session";
import { DEPARTMENTS } from "@/lib/staff/workspaces";

const departmentList = z.array(z.enum(DEPARTMENTS)).max(DEPARTMENTS.length);

/** Super Admin already holds every department; it is never combined with others. */
function normalised(departments: readonly (typeof DEPARTMENTS)[number][]) {
  return departments.includes("super_admin") ? ["super_admin" as const] : [...new Set(departments)];
}

const staffMessages = {
  INVALID_CREDENTIALS: "That password isn't right.",
  SELF_LOGIN_CHANGE_FORBIDDEN: "You can't change your own login.",
  LAST_SUPER_ADMIN: "Someone else must stay Super Admin first.",
  DUPLICATE_EMAIL: "That email already has a login.",
  RATE_LIMITED: "Too many password attempts. Try again in a few minutes.",
};

export interface AdminActionState {
  error?: string;
}

const createUserSchema = z
  .object({
    email: z.string().trim().toLowerCase().email("Enter a valid email"),
    full_name: z.string().trim().min(1, "Full name is required").max(255),
    phone: z
      .string()
      .trim()
      .max(32)
      .transform((v) => (v === "" ? null : v)),
    role: z.enum(["admin", "driver"]),
    password: z.string().min(12, "Password must be at least 12 characters"),
    current_password: z.string().optional(),
    staff_departments: departmentList,
  })
  .superRefine((data, ctx) => {
    if (data.role === "admin" && !data.staff_departments.length) {
      ctx.addIssue({
        code: "custom",
        path: ["staff_departments"],
        message: "Choose at least one department",
      });
    }
    if (data.role === "admin" && !data.current_password) {
      ctx.addIssue({
        code: "custom",
        path: ["current_password"],
        message: "Your current password is required",
      });
    }
  });

export async function createUserAction(
  _prev: AdminActionState,
  formData: FormData,
): Promise<AdminActionState> {
  const parsed = createUserSchema.safeParse({
    email: formData.get("email"),
    full_name: formData.get("full_name"),
    phone: formData.get("phone") ?? "",
    role: formData.get("role"),
    password: formData.get("password"),
    current_password: formData.get("current_password") ?? undefined,
    staff_departments: formData.getAll("staff_departments"),
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Invalid input" };
  const { current_password, staff_departments, ...user } = parsed.data;
  let destination = "/admin/drivers";
  try {
    const { data } = await createApiClient(await getSessionToken()).POST("/api/v1/admin/users", {
      body: {
        ...user,
        status: "active",
        ...(user.role === "admin"
          ? { current_password, staff_departments: normalised(staff_departments) }
          : {}),
      },
    });
    if (!data) return { error: "Unexpected empty response creating the user." };
    if (user.role === "admin") destination = `/admin/administration/staff/${data.id}`;
  } catch (error) {
    unstable_rethrow(error);
    return {
      error:
        error instanceof ApiError
          ? publicActionError(error, staffMessages)
          : "Could not reach the server.",
    };
  }
  revalidatePath(user.role === "admin" ? "/admin/administration" : destination);
  redirect(destination);
}
const userStatusSchema = z.object({
  userId: z.string().uuid(),
  status: z.enum(["active", "invited", "suspended", "disabled"]),
  current_password: z.string().min(1).optional(),
});

export async function updateUserStatusAction(
  input: z.input<typeof userStatusSchema>,
): Promise<AdminActionState> {
  const parsed = userStatusSchema.safeParse(input);
  if (!parsed.success) return { error: "Invalid request" };
  try {
    const api = createApiClient(await getSessionToken());
    await api.PATCH("/api/v1/admin/users/{user_id}", {
      params: { path: { user_id: parsed.data.userId } },
      body: {
        status: parsed.data.status,
        ...(parsed.data.current_password !== undefined
          ? { current_password: parsed.data.current_password }
          : {}),
      },
    });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) return { error: publicActionError(error, staffMessages) };
    return { error: "Could not reach the server." };
  }
  revalidatePath("/admin/administration", "layout");
  return {};
}

const departmentsSchema = z.object({
  userId: z.string().uuid(),
  departments: departmentList.min(1),
  current_password: z.string().min(1),
});

/** Change a staff login's departments: password step-up; their sessions end (server). */
export async function updateStaffDepartmentsAction(
  input: z.input<typeof departmentsSchema>,
): Promise<AdminActionState> {
  const parsed = departmentsSchema.safeParse(input);
  if (!parsed.success)
    return {
      error: input.departments?.length
        ? "Enter your password to confirm."
        : "Choose at least one department.",
    };
  try {
    await createApiClient(await getSessionToken()).PATCH("/api/v1/admin/users/{user_id}", {
      params: { path: { user_id: parsed.data.userId } },
      body: {
        staff_departments: normalised(parsed.data.departments),
        current_password: parsed.data.current_password,
      },
    });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError) return { error: publicActionError(error, staffMessages) };
    return { error: "Could not reach the server." };
  }
  revalidatePath("/admin/administration", "layout");
  return {};
}
