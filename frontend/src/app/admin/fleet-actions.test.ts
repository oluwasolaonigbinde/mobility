import { expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
const patch = vi.hoisted(() => vi.fn());
const post = vi.hoisted(() => vi.fn());
const redirect = vi.hoisted(() =>
  vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
);
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  redirect,
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ PATCH: patch, POST: post }) }));
import { addDriverAction, carStatusAction } from "./fleet-actions";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}
it("refuses a car restore that needs document approval in plain words", async () => {
  patch.mockRejectedValue(
    new ApiError(409, { code: "VEHICLE_APPROVAL_REQUIRED", message: "raw internal detail" }),
  );
  expect(
    await carStatusAction(
      form({ vehicle_id: "10000000-0000-4000-8000-000000000001", status: "active", plate: "ABC" }),
    ),
  ).toEqual({ error: "The car's documents need approving first." });
});

it("suspends a car and names it in the toast", async () => {
  patch.mockResolvedValue({ data: {} });
  expect(
    await carStatusAction(
      form({
        vehicle_id: "10000000-0000-4000-8000-000000000001",
        status: "suspended",
        plate: "ABC",
      }),
    ),
  ).toEqual({ done: "ABC suspended" });
  expect(patch).toHaveBeenCalledWith("/api/v1/admin/vehicles/{vehicle_id}", {
    params: { path: { vehicle_id: "10000000-0000-4000-8000-000000000001" } },
    body: { status: "suspended" },
  });
});

it("says when a restored car waits for documents (D219)", async () => {
  const restore = form({
    vehicle_id: "10000000-0000-4000-8000-000000000001",
    status: "active",
    plate: "ABC",
  });
  patch.mockResolvedValue({ data: { status: "pending" } });
  expect(await carStatusAction(restore)).toEqual({
    done: "ABC restored. Waiting for documents.",
  });
  patch.mockResolvedValue({ data: { status: "active" } });
  expect(await carStatusAction(restore)).toEqual({ done: "ABC restored" });
});

it("refuses a status the page never offers", async () => {
  patch.mockClear();
  expect(
    await carStatusAction(
      form({ vehicle_id: "10000000-0000-4000-8000-000000000001", status: "pending", plate: "ABC" }),
    ),
  ).toHaveProperty("error");
  expect(patch).not.toHaveBeenCalled();
});

const newDriver = (values: Record<string, string> = {}) =>
  form({
    full_name: "Nneka Addtest",
    email: "Nneka@Example.com",
    phone: "",
    usual_areas: "wuse_ii",
    ...values,
  });

it("adds a driver by starting their application, in one call, landing on the driver", async () => {
  post.mockReset().mockResolvedValueOnce({ data: { id: "d9" } });
  expect(await addDriverAction(newDriver())).toEqual({
    done: "Application link sent to nneka@example.com",
    next: "/admin/drivers/d9",
  });
  expect(post).toHaveBeenCalledOnce();
  // No password and no driving details: the driver finishes through Apply.
  expect(post).toHaveBeenCalledWith("/api/v1/admin/drivers", {
    body: {
      full_name: "Nneka Addtest",
      email: "nneka@example.com",
      phone: null,
      usual_areas: ["wuse_ii"],
    },
  });
});

it("asks for at least one area before calling the server", async () => {
  post.mockReset();
  const none = newDriver();
  none.delete("usual_areas");
  expect(await addDriverAction(none)).toEqual({ error: "Choose at least one area." });
  expect(post).not.toHaveBeenCalled();
});

it.each([
  ["DUPLICATE_EMAIL", 409, "That email already has a login."],
  ["EMAIL_NOT_CONFIGURED", 503, "Email isn't set up, so the application link can't be sent."],
])("says %s plainly", async (code, status, message) => {
  post.mockReset().mockRejectedValueOnce(new ApiError(status, { code, message: "raw" }));
  expect(await addDriverAction(newDriver())).toEqual({ error: message });
});
