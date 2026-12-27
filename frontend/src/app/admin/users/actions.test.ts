import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
  patch: vi.fn(),
  get: vi.fn(),
  client: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "token") }));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-client-ip": "203.0.113.9" }),
}));
vi.mock("@/lib/env", () => ({
  env: () => ({ LOGIN_RATE_LIMIT_RELAY_CLIENT_IP_HEADER: true }),
}));
vi.mock("@/lib/api/client", () => ({ createRelayedApiClient: mocks.client }));
import { ApiError } from "@/lib/api/errors";
import { UNCONFIRMED } from "@/lib/api/form-problem";
import {
  createUserAction,
  setTemporaryPasswordAction,
  updateStaffDepartmentsAction,
  updateUserStatusAction,
} from "./actions";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.client.mockReturnValue({ POST: mocks.post, PATCH: mocks.patch, GET: mocks.get });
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

// Each password step-up sends the visitor's address, so failures count against them alone.
it.each([
  ["creating a staff login", () => createUserAction(form("admin", "proof"))],
  [
    "changing a login's status",
    () =>
      updateUserStatusAction({
        userId: "00000000-0000-4000-8000-00000000000a",
        status: "active",
        current_password: "proof",
      }),
  ],
  [
    "changing departments",
    () =>
      updateStaffDepartmentsAction({
        userId: "00000000-0000-4000-8000-00000000000a",
        departments: ["finance"],
        current_password: "proof",
      }),
  ],
  [
    "setting a temporary password",
    () =>
      setTemporaryPasswordAction({
        userId: "00000000-0000-4000-8000-00000000000a",
        password: "temporary-pass-1",
        current_password: "proof",
      }),
  ],
])("sends the visitor's address when %s", async (_name, act) => {
  await act();
  expect(mocks.client).toHaveBeenCalledWith("token", "203.0.113.9");
});

it("requires the acting administrator's password before creating an administrator", async () => {
  expect(await createUserAction(form())).toEqual({
    error: "Enter your password.",
  });
  expect(mocks.post).not.toHaveBeenCalled();
});

it("forwards the exact proof only for administrator creation", async () => {
  await createUserAction(form("admin", " proof with spaces "));
  expect(mocks.post).toHaveBeenLastCalledWith("/api/v1/admin/users", {
    body: expect.objectContaining({ role: "admin", current_password: " proof with spaces " }),
  });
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

it("makes only staff logins, whatever role a form sends", async () => {
  // Drivers are added through Add driver, which starts their application.
  await createUserAction(form("driver", "proof"));
  expect(mocks.post.mock.calls.at(-1)?.[1].body).toMatchObject({ role: "admin" });
  expect(mocks.post.mock.calls.at(-1)?.[1].body).not.toHaveProperty("license_number");
});

it("requires a department for staff and sends Super Admin on its own", async () => {
  expect(await createUserAction(form("admin", "proof", []))).toEqual({
    error: "Choose at least one department.",
  });
  expect(mocks.post).not.toHaveBeenCalled();
  const added = await createUserAction(form("admin", "proof", ["finance", "super_admin"]));
  expect(mocks.post.mock.calls.at(-1)?.[1].body.staff_departments).toEqual(["super_admin"]);
  expect(added).toEqual({
    done: "New User added",
    next: "/admin/administration/staff/new-user",
  });
});

it("says to look for the new login when the answer was lost, never to try again", async () => {
  const lost = {
    error: "We couldn't confirm the login was added. Look for them in Staff before trying again.",
  };
  mocks.post.mockRejectedValueOnce(new Error("offline"));
  expect(await createUserAction(form("admin", "proof"))).toEqual(lost);
  mocks.post.mockResolvedValueOnce({ data: undefined });
  expect(await createUserAction(form("admin", "proof"))).toEqual(lost);
});

it("names a refused staff change in plain words", async () => {
  mocks.post.mockRejectedValueOnce(
    new ApiError(409, { code: "DUPLICATE_EMAIL", message: "duplicate" }),
  );
  expect(await createUserAction(form("admin", "proof"))).toEqual({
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
    ).toEqual({ error: "Enter your password." });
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

  it("never says a change was refused when its answer was lost", async () => {
    mocks.patch.mockRejectedValueOnce(new Error("offline"));
    expect(
      await updateStaffDepartmentsAction({
        userId,
        departments: ["operations"],
        current_password: "pw",
      }),
    ).toEqual({ error: UNCONFIRMED });
  });
});

describe("setTemporaryPasswordAction", () => {
  const userId = "00000000-0000-4000-8000-00000000000b";
  const input = { userId, password: "temporary-pass-1", current_password: "proof" };

  it("sends the temporary password with the acting password", async () => {
    expect(await setTemporaryPasswordAction(input)).toEqual({});
    expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/users/{user_id}/temporary-password", {
      params: { path: { user_id: userId } },
      body: { password: "temporary-pass-1", current_password: "proof" },
    });
  });

  it("refuses a short password or a missing proof without calling the server", async () => {
    expect(await setTemporaryPasswordAction({ ...input, password: "short" })).toEqual({
      error: "Use a password of at least 12 characters.",
    });
    expect(await setTemporaryPasswordAction({ ...input, current_password: "" })).toEqual({
      error: "Enter your password.",
    });
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("puts the server's refusals in plain words", async () => {
    for (const [code, status, message] of [
      ["INVALID_CREDENTIALS", 401, "That password isn't right."],
      ["PASSWORD_REUSE", 400, "That is the password they have now. Choose a different one."],
      ["USER_NOT_ACTIVE", 409, "This login isn't active. Restore it first."],
    ] as const) {
      mocks.post.mockRejectedValueOnce(new ApiError(status, { code, message: "server words" }));
      expect(await setTemporaryPasswordAction(input)).toEqual({ error: message });
    }
    mocks.post.mockRejectedValueOnce(new Error("offline"));
    expect(await setTemporaryPasswordAction(input)).toEqual({ error: UNCONFIRMED });
  });
});
