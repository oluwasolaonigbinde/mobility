"use server";

import { publicActionError } from "@/lib/api/public-action-error";
import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect, unstable_rethrow } from "next/navigation";
import { z } from "zod";
import { createRelayedApiClient } from "@/lib/api/client";
import { ApiError } from "@/lib/api/errors";
import { loginClientIpHeader } from "@/lib/auth/client-ip";
import { getSessionToken } from "@/lib/auth/session";
import { formProblem, STALE } from "@/lib/api/form-problem";
import { env } from "@/lib/env";
import { DEPARTMENTS } from "@/lib/staff/workspaces";

const departmentList = z.array(z.enum(DEPARTMENTS)).max(DEPARTMENTS.length);

/** Super Admin already holds every department; it is never combined with others. */
function normalised(departments: readonly (typeof DEPARTMENTS)[number][]) {
  return departments.includes("super_admin") ? ["super_admin" as const] : [...new Set(departments)];
}

/** Password step-ups send the visitor's address, so failed attempts count against them alone. */
async function stepUpClient() {
  const ip = loginClientIpHeader(await headers(), env().LOGIN_RATE_LIMIT_RELAY_CLIENT_IP_HEADER);
  return createRelayedApiClient(await getSessionToken(), ip);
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

/** A staff login; drivers are added through Add driver, which starts their application. */
const createUserSchema = z
  .object({
    email: z.string().trim().toLowerCase().email("Enter a valid email."),
    full_name: z.string().trim().min(1, "Enter a full name.").max(255, "Keep the name shorter."),
    phone: z
      .string()
      .trim()
      .max(32, "Enter a phone number of up to 32 characters.")
      .transform((v) => (v === "" ? null : v)),
    password: z.string().min(12, "Use a password of at least 12 characters."),
    current_password: z.string().optional(),
    staff_departments: departmentList,
  })
  .superRefine((data, ctx) => {
    if (!data.staff_departments.length) {
      ctx.addIssue({
        code: "custom",
        path: ["staff_departments"],
        message: "Choose at least one department.",
      });
    }
    if (!data.current_password) {
      ctx.addIssue({
        code: "custom",
        path: ["current_password"],
        message: "Enter your current password.",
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
    password: formData.get("password"),
    current_password: formData.get("current_password") ?? undefined,
    staff_departments: formData.getAll("staff_departments"),
  });
  if (!parsed.success)
    return {
      error: formProblem(parsed.error, [
        "email",
        "full_name",
        "phone",
        "password",
        "current_password",
        "staff_departments",
      ]),
    };
  const { current_password, staff_departments, ...user } = parsed.data;
  let destination: string;
  try {
    const api = await stepUpClient();
    const { data } = await api.POST("/api/v1/admin/users", {
      body: {
        ...user,
        role: "admin",
        status: "active",
        current_password,
        staff_departments: normalised(staff_departments),
      },
    });
    if (!data) return { error: "Unexpected empty response creating the user." };
    destination = `/admin/administration/staff/${data.id}`;
  } catch (error) {
    unstable_rethrow(error);
    return {
      error:
        error instanceof ApiError
          ? publicActionError(error, staffMessages)
          : "Could not reach the server.",
    };
  }
  revalidatePath("/admin/administration");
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
  if (!parsed.success) return { error: STALE };
  try {
    const api = await stepUpClient();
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
    const api = await stepUpClient();
    await api.PATCH("/api/v1/admin/users/{user_id}", {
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

const temporaryPasswordSchema = z.object({
  userId: z.string().uuid(),
  password: z.string().min(12),
  current_password: z.string().min(1),
});

const temporaryPasswordMessages = {
  ...staffMessages,
  PASSWORD_TOO_SHORT: "Use a password of at least 12 characters.",
  PASSWORD_REUSE: "That is the password they have now. Choose a different one.",
  USER_NOT_ACTIVE: "This login isn't active. Restore it first.",
};

/** Replace another staff member's password: password step-up; their sessions end (server). */
export async function setTemporaryPasswordAction(
  input: z.input<typeof temporaryPasswordSchema>,
): Promise<AdminActionState> {
  const parsed = temporaryPasswordSchema.safeParse(input);
  if (!parsed.success)
    return {
      error:
        (input.password?.length ?? 0) < 12
          ? temporaryPasswordMessages.PASSWORD_TOO_SHORT
          : "Enter your password to confirm.",
    };
  try {
    const api = await stepUpClient();
    await api.POST("/api/v1/admin/users/{user_id}/temporary-password", {
      params: { path: { user_id: parsed.data.userId } },
      body: {
        password: parsed.data.password,
        current_password: parsed.data.current_password,
      },
    });
  } catch (error) {
    unstable_rethrow(error);
    if (error instanceof ApiError)
      return { error: publicActionError(error, temporaryPasswordMessages) };
    return { error: "Could not reach the server." };
  }
  revalidatePath("/admin/administration", "layout");
  return {};
}
