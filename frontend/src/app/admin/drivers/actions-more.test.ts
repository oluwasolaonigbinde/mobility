import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ patch: vi.fn(), post: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({ PATCH: mocks.patch, POST: mocks.post }),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));

import { ApiError } from "@/lib/api/errors";
import {
  checkBankAction,
  driverStatusAction,
  paintingDoneAction,
  resendSetupLinkAction,
  revealBankAction,
} from "./actions";

const STALE = "This changed since you opened it. Reload the page.";
const DRIVER = "00000000-0000-4000-8000-000000000001";
const APPLICATION = "00000000-0000-4000-8000-000000000002";
const REQUEST = "00000000-0000-4000-8000-000000000003";
const VERSION = "00000000-0000-4000-8000-0000000000b1";
const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};

beforeEach(() => {
  mocks.patch.mockReset().mockResolvedValue({ data: {} });
  mocks.post.mockReset().mockResolvedValue({ data: {} });
  mocks.revalidatePath.mockReset();
});

it.each([
  ["active", "Ada Obi restored"],
  ["suspended", "Ada Obi suspended"],
  ["rejected", "Ada Obi not approved"],
])("sets a driver %s, says what happened and refreshes the lists", async (status, done) => {
  expect(await driverStatusAction(form({ driver_id: DRIVER, status, name: "Ada Obi" }))).toEqual({
    done,
  });
  expect(mocks.patch).toHaveBeenCalledWith("/api/v1/admin/drivers/{driver_profile_id}", {
    params: { path: { driver_profile_id: DRIVER } },
    body: { onboarding_status: status },
  });
  expect(mocks.revalidatePath.mock.calls).toEqual([
    ["/admin/drivers", "layout"],
    ["/admin/compliance", "layout"],
    ["/admin/operations"],
    // Bank checks and To pay live under Driver payouts.
    ["/admin/finance", "layout"],
  ]);
});

it("says when a restored driver still can't take jobs, and why (D221)", async () => {
  mocks.patch.mockResolvedValueOnce({
    data: { work_blocks: ["licence_expired", "no_approved_car"] },
  });
  expect(
    await driverStatusAction(form({ driver_id: DRIVER, status: "active", name: "Ada Obi" })),
  ).toEqual({
    done: "Ada Obi restored. Can't take jobs yet: Licence expired, No approved car",
  });
});

it("treats a malformed status form as a stale page and an offline server as unreachable", async () => {
  expect(
    await driverStatusAction(form({ driver_id: DRIVER, status: "deleted", name: "A" })),
  ).toEqual({ error: STALE });
  mocks.patch.mockRejectedValueOnce(new TypeError("fetch failed"));
  expect(
    await driverStatusAction(form({ driver_id: DRIVER, status: "active", name: "Ada Obi" })),
  ).toEqual({
    error: "We couldn't confirm this was saved. Refresh the page to check before trying again.",
  });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

const painting = { driver_id: DRIVER, milestone: "12", done_on: "2026-12-01", name: "Ada Obi" };

it("records a painting against the milestone staff were shown", async () => {
  expect(await paintingDoneAction(form(painting))).toEqual({
    done: "Free car painting recorded for Ada Obi",
  });
  expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/drivers/{driver_profile_id}/paintings", {
    params: { path: { driver_profile_id: DRIVER } },
    body: { milestone: 12, done_on: "2026-12-01" },
  });
  expect(mocks.revalidatePath).toHaveBeenCalledTimes(4);
});

it.each([
  ["PAINTING_ALREADY_RECORDED", "This painting is already recorded.", true],
  ["PAINTING_NOT_DUE", STALE, true],
  ["PAINTING_DATE_INVALID", "Choose a date between the day this driver joined and today.", false],
])("explains a refused painting (%s)", async (code, error, ended) => {
  mocks.post.mockRejectedValueOnce(new ApiError(409, { code, message: "internal" }));
  expect(await paintingDoneAction(form(painting))).toEqual({
    error,
    ...(ended ? { final: true, refresh: true } : {}),
  });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

it("treats a malformed painting form as a stale page", async () => {
  expect(await paintingDoneAction(form({ ...painting, done_on: "soon" }))).toEqual({
    error: STALE,
  });
  expect(mocks.post).not.toHaveBeenCalled();
});

it("sends a new setup link with its request id and names who it went to", async () => {
  expect(
    await resendSetupLinkAction(
      form({ application_id: APPLICATION, client_request_id: REQUEST, name: "Ada Obi" }),
    ),
  ).toEqual({ done: "Setup link sent to Ada Obi" });
  expect(mocks.post).toHaveBeenCalledWith(
    "/api/v1/admin/driver-applications/{application_id}/account-setup",
    { params: { path: { application_id: APPLICATION } }, body: { client_request_id: REQUEST } },
  );
  expect(mocks.revalidatePath).toHaveBeenCalledTimes(4);
});

it.each([
  ["EMAIL_NOT_CONFIGURED", "Email isn't available. Try again later."],
  ["DRIVER_ACCOUNT_SETUP_NOT_READY", "The application isn't approved yet."],
  ["INVALID_ONBOARDING_STATUS", STALE],
])("explains a refused setup link (%s)", async (code, error) => {
  mocks.post.mockRejectedValueOnce(new ApiError(409, { code, message: "internal" }));
  expect(
    await resendSetupLinkAction(
      form({ application_id: APPLICATION, client_request_id: REQUEST, name: "Ada Obi" }),
    ),
  ).toEqual({ error });
});

it("treats a setup-link form without a request id as a stale page", async () => {
  expect(await resendSetupLinkAction(form({ application_id: APPLICATION, name: "A" }))).toEqual({
    error: STALE,
  });
  expect(mocks.post).not.toHaveBeenCalled();
});

it("treats an empty reveal as a stale page and explains an unreadable account", async () => {
  mocks.post.mockResolvedValueOnce({ data: undefined });
  expect(await revealBankAction(VERSION)).toEqual({ error: STALE });
  mocks.post.mockRejectedValueOnce(
    new ApiError(409, { code: "BANK_ACCOUNT_DECRYPTION_FAILED", message: "internal" }),
  );
  expect(await revealBankAction(VERSION)).toEqual({
    error: "These details can't be read. Ask for new ones.",
  });
});

it("records the bank check's trimmed reference and says it is done", async () => {
  expect(
    await checkBankAction(
      form({ bank_account_version_id: VERSION, verification_reference: "  TRF-2026-11  " }),
    ),
  ).toEqual({ done: "Bank details checked" });
  expect(mocks.post).toHaveBeenCalledWith(
    "/api/v1/admin/payees/bank-account-versions/{version_id}/payout-verification",
    {
      params: { path: { version_id: VERSION } },
      body: { verification_reference: "TRF-2026-11" },
    },
  );
  expect(mocks.revalidatePath).toHaveBeenCalledTimes(4);
});

it.each([
  ["an empty reference", { verification_reference: "   " }, "Enter the test-transfer reference."],
  ["a control character", { verification_reference: "TRF\u0007" }, "Use the bank's reference."],
  [
    "an overlong reference",
    { verification_reference: "x".repeat(513) },
    "Use the bank's reference.",
  ],
  ["a bad version id", { bank_account_version_id: "nope", verification_reference: "TRF" }, STALE],
  ["a missing reference field", { verification_reference: undefined }, STALE],
])("answers a bank check with %s in plain words", async (_name, over, error) => {
  const values: Record<string, string> = { bank_account_version_id: VERSION };
  for (const [key, value] of Object.entries(over)) if (value !== undefined) values[key] = value;
  expect(await checkBankAction(form(values))).toEqual({ error });
  expect(mocks.post).not.toHaveBeenCalled();
});

it("explains a stale bank version on the check", async () => {
  mocks.post.mockRejectedValueOnce(
    new ApiError(409, { code: "BANK_ACCOUNT_VERSION_STALE", message: "internal" }),
  );
  expect(
    await checkBankAction(form({ bank_account_version_id: VERSION, verification_reference: "T" })),
  ).toEqual({ error: STALE });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});
