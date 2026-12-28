import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ patch: vi.fn(), guard: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ PATCH: mocks.patch }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({ requireRole: mocks.guard }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  redirect: vi.fn(),
}));
import { editDriverAction } from "../fleet-actions";
import { ApiError } from "@/lib/api/errors";
const id = "00000000-0000-4000-8000-000000000001";
function form() {
  const data = new FormData();
  data.set("driver_profile_id", id);
  data.append("usual_areas", "jabi");
  data.append("usual_areas", "wuse_ii");
  data.set("country_code", "ng");
  return data;
}
beforeEach(() => vi.clearAllMocks());
it("edits profile details through the existing PATCH without status or account changes", async () => {
  expect(await editDriverAction(form())).toEqual({ done: "Details saved" });
  expect(mocks.guard).toHaveBeenCalledWith("admin");
  expect(mocks.patch).toHaveBeenCalledExactlyOnceWith("/api/v1/admin/drivers/{driver_profile_id}", {
    params: { path: { driver_profile_id: id } },
    body: { usual_areas: ["jabi", "wuse_ii"], country_code: "NG", license_number: null },
  });
  expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/drivers", "layout");
});
it("rejects invalid selection before attempting a write", async () => {
  const data = form();
  data.set("driver_profile_id", "wrong");
  expect(await editDriverAction(data)).toHaveProperty("error");
  expect(mocks.patch).not.toHaveBeenCalled();
});
it("allows an existing 128-character licence number without truncation", async () => {
  const data = form();
  data.set("license_number", "L".repeat(128));
  expect(await editDriverAction(data)).toEqual({ done: "Details saved" });
  expect(mocks.patch).toHaveBeenCalledWith(
    expect.any(String),
    expect.objectContaining({
      body: expect.objectContaining({
        license_number: "L".repeat(128),
      }),
    }),
  );
});
it("does not write if staff authorization is denied", async () => {
  mocks.guard.mockRejectedValueOnce(new Error("denied"));
  await expect(editDriverAction(form())).rejects.toThrow("denied");
  expect(mocks.patch).not.toHaveBeenCalled();
});
it.each([
  new ApiError(409, { code: "CONFLICT", message: "private driver licence detail" }),
  new Error("offline"),
])("reports refused or failed writes without claiming success", async (error) => {
  mocks.patch.mockRejectedValueOnce(error);
  expect(await editDriverAction(form())).toEqual({
    error:
      error instanceof ApiError
        ? "That didn't work. Try again."
        : "We couldn't confirm this was saved. Refresh the page to check before trying again.",
  });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});
