import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  patch: vi.fn(),
  get: vi.fn(),
  redirect: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: mocks.redirect,
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "token") }));
vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({ POST: mocks.post, PATCH: mocks.patch, GET: mocks.get }),
}));
import { ApiError } from "@/lib/api/errors";
import { createUserAction, updateStaffDepartmentsAction, updateUserStatusAction } from "./actions";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.post.mockResolvedValue({ data: { id: "new-user" } });
  mocks.patch.mockResolvedValue({});
});

function form(role = "admin", proof?: string, departments = ["finance"]) {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    email: "new@example.com",
    full_name: "New User",
    role,
    password: "new-user-password",
  }))
    data.set(key, value);
  if (proof !== undefined) data.set("current_password", proof);
  for (const department of departments) data.append("staff_departments", department);
  return data;
}

it("requires the acting administrator's password before creating an administrator", async () => {
  expect(await createUserAction({}, form())).toEqual({
    error: "Your current password is required",
  });
  expect(mocks.post).not.toHaveBeenCalled();
});

it("forwards the exact proof only for administrator creation", async () => {
  await createUserAction({}, form("admin", " proof with spaces "));
  expect(mocks.post).toHaveBeenLastCalledWith("/api/v1/admin/users", {
    body: expect.objectContaining({ role: "admin", current_password: " proof with spaces " }),
  });
  await createUserAction({}, form("driver", "unneeded-secret"));
  expect(mocks.post.mock.calls.at(-1)?.[1].body).not.toHaveProperty("current_password");
});

it("forwards reactivation proof without putting it in returned state", async () => {
  const result = await updateUserStatusAction({
    userId: "00000000-0000-4000-8000-00000000000a",
    status: "active",
    current_password: " proof with spaces ",
  });
  expect(mocks.patch).toHaveBeenCalledWith("/api/v1/admin/users/{user_id}", {
    params: { path: { user_id: "00000000-0000-4000-8000-00000000000a" } },
    body: { status: "active", current_password: " proof with spaces " },
  });
  expect(result).toEqual({});
});

it("refuses advertiser temporary-password creation before calling the server", async () => {
  expect((await createUserAction({}, form("advertiser"))).error).toBeTruthy();
  expect(mocks.post).not.toHaveBeenCalled();
});

it("requires a department for staff and sends Super Admin on its own", async () => {
  expect(await createUserAction({}, form("admin", "proof", []))).toEqual({
    error: "Choose at least one department",
  });
  expect(mocks.post).not.toHaveBeenCalled();
  await createUserAction({}, form("admin", "proof", ["finance", "super_admin"]));
  expect(mocks.post.mock.calls.at(-1)?.[1].body.staff_departments).toEqual(["super_admin"]);
  expect(mocks.redirect).toHaveBeenLastCalledWith("/admin/administration/staff/new-user");
  await createUserAction({}, form("driver", undefined, ["finance"]));
  expect(mocks.post.mock.calls.at(-1)?.[1].body).not.toHaveProperty("staff_departments");
});

it("names a refused staff change in plain words", async () => {
  mocks.post.mockRejectedValueOnce(
    new ApiError(409, { code: "DUPLICATE_EMAIL", message: "duplicate" }),
  );
  expect(await createUserAction({}, form("admin", "proof"))).toEqual({
    error: "That email already has a login.",
  });
  mocks.patch.mockRejectedValueOnce(
    new ApiError(409, { code: "LAST_SUPER_ADMIN", message: "last" }),
  );
  expect(
    await updateUserStatusAction({
      userId: "00000000-0000-4000-8000-00000000000a",
      status: "suspended",
    }),
  ).toEqual({ error: "Someone else must stay Super Admin first." });
});

describe("changing a staff login's departments", () => {
  const userId = "00000000-0000-4000-8000-00000000000b";

  it("requires a department and the acting password before calling the server", async () => {
    expect(
      await updateStaffDepartmentsAction({ userId, departments: [], current_password: "pw" }),
    ).toEqual({ error: "Choose at least one department." });
    expect(
      await updateStaffDepartmentsAction({
        userId,
        departments: ["finance"],
        current_password: "",
      }),
    ).toEqual({ error: "Enter your password to confirm." });
    expect(mocks.patch).not.toHaveBeenCalled();
  });

  it("sends the new departments with the password", async () => {
    expect(
      await updateStaffDepartmentsAction({
        userId,
        departments: ["finance", "compliance"],
        current_password: " my password ",
      }),
    ).toEqual({});
    expect(mocks.patch).toHaveBeenCalledWith("/api/v1/admin/users/{user_id}", {
      params: { path: { user_id: userId } },
      body: { staff_departments: ["finance", "compliance"], current_password: " my password " },
    });
  });

  it.each([
    ["INVALID_CREDENTIALS", 401, "That password isn't right."],
    ["SELF_LOGIN_CHANGE_FORBIDDEN", 403, "You can't change your own login."],
    ["RATE_LIMITED", 429, "Too many password attempts. Try again in a few minutes."],
  ])("maps %s to a plain message", async (code, status, message) => {
    mocks.patch.mockRejectedValueOnce(new ApiError(status, { code, message: "x" }));
    expect(
      await updateStaffDepartmentsAction({
        userId,
        departments: ["operations"],
        current_password: "pw",
      }),
    ).toEqual({ error: message });
  });

  it("reports an unreachable server", async () => {
    mocks.patch.mockRejectedValueOnce(new Error("offline"));
    expect(
      await updateStaffDepartmentsAction({
        userId,
        departments: ["operations"],
        current_password: "pw",
      }),
    ).toEqual({ error: "Could not reach the server." });
  });
});
