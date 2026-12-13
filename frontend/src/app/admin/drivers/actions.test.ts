import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ patch: vi.fn(), post: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({ PATCH: mocks.patch, POST: mocks.post }),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));

import { ApiError } from "@/lib/api/errors";
import { driverStatusAction, revealBankAction } from "./actions";

beforeEach(() => {
  mocks.patch.mockReset();
  mocks.post.mockReset();
});

it.each([
  ["suspended", "DRIVER_SUSPEND_NOT_ALLOWED", "Only an approved driver can be suspended."],
  ["active", "DRIVER_RESTORE_NOT_ALLOWED", "Only a suspended driver can be restored."],
  [
    "active",
    "DRIVER_WORK_ELIGIBILITY_INCOMPLETE",
    "Can't restore yet: their documents or car are missing or not approved.",
  ],
  [
    "rejected",
    "DRIVER_REJECT_NOT_ALLOWED",
    "Only a driver who is still applying can be turned down.",
  ],
])("refuses %s with %s in plain words", async (status, code, error) => {
  mocks.patch.mockRejectedValueOnce(new ApiError(409, { code, message: "Internal detail" }));
  const form = new FormData();
  form.set("driver_id", "00000000-0000-4000-8000-000000000001");
  form.set("status", status);
  form.set("name", "Ada Obi");
  expect(await driverStatusAction(form)).toEqual({ error });
});

const VERSION = "00000000-0000-4000-8000-0000000000b1";

it("shows Finance the account through one logged reveal of that version", async () => {
  mocks.post.mockResolvedValueOnce({
    data: { account_name: "Ada Obi", account_number: "0123456789", bank_code: "058" },
  });
  const shown = await revealBankAction(VERSION);
  expect(mocks.post).toHaveBeenCalledTimes(1);
  expect(mocks.post).toHaveBeenCalledWith(
    "/api/v1/admin/payees/bank-account-versions/{version_id}/reveal",
    { params: { path: { version_id: VERSION } }, body: { purpose: "bank_check" } },
  );
  expect(shown).toMatchObject({ name: "Ada Obi", number: "0123456789" });
  expect("bank" in shown && shown.bank).toBeTruthy();
});

it("says plainly when the account can't be shown, and never calls with a bad id", async () => {
  mocks.post.mockRejectedValueOnce(
    new ApiError(409, { code: "BANK_ACCOUNT_VERSION_STALE", message: "Internal detail" }),
  );
  expect(await revealBankAction(VERSION)).toEqual({
    error: "This changed since you opened it. Reload the page.",
  });
  expect(await revealBankAction("not-an-id")).toHaveProperty("error");
  expect(mocks.post).toHaveBeenCalledTimes(1);
});
