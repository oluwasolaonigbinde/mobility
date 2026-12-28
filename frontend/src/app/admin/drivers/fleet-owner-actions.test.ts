import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ post: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ POST: mocks.post }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));

import {
  addBankAction,
  changeFleetAction,
  confirmFleetBankAction,
  fleetStatusAction,
  refuseFleetBankAction,
} from "./fleet-owner-actions";

const DRIVER = "00000000-0000-4000-8000-000000000001";
const FLEET = "00000000-0000-4000-8000-000000000002";
const VERSION = "00000000-0000-4000-8000-000000000003";
const PAYEE = "00000000-0000-4000-8000-000000000004";
const STALE = "This changed since you opened it. Reload the page.";
const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
};
const move = { driver_id: DRIVER, fleet_id: FLEET, reason: "Joined Eko Cabs", name: "Ada Obi" };
const bank = {
  payee_id: PAYEE,
  bank_code: "058",
  account_number: "0123456789",
  account_name: "ADA OBI",
  verification_reference: "TRF 1",
  name: "Ada Obi",
};

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  mocks.revalidatePath.mockReset();
  mocks.post.mockReset().mockResolvedValue({ data: {} });
});

it.each([
  [FLEET, FLEET],
  ["none", null],
])("moves a driver to %s", async (choice, fleet_id) => {
  expect(await changeFleetAction(form({ ...move, fleet_id: choice }))).toEqual({
    done: "Fleet changed for Ada Obi",
  });
  expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/drivers/{driver_profile_id}/fleet", {
    params: { path: { driver_profile_id: DRIVER } },
    body: { fleet_id, reason: "Joined Eko Cabs" },
  });
  expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/drivers", "layout");
});

it.each([
  [{ fleet_id: "" }, "Choose a fleet."],
  [{ reason: " a " }, "Give a reason of at least 3 characters."],
  [{ driver_id: "x" }, STALE],
])("asks again for %o before writing", async (extra, error) => {
  expect(await changeFleetAction(form({ ...move, ...extra }))).toEqual({ error });
  expect(mocks.post).not.toHaveBeenCalled();
});

it.each([
  ["DRIVER_HAS_OPEN_JOB", "This driver has a job offer or a job. End it or wait first."],
  ["DRIVER_HAS_OPEN_TRIP", "This driver is on a trip. Wait until it ends."],
  ["DRIVER_DETAILS_IN_REVIEW", "This driver's papers are in review. Decide them first."],
  ["DRIVER_CAR_IN_REVIEW", "This driver's car papers are in review. Decide them first."],
  ["DRIVER_FLEET_UNCHANGED", STALE],
])("says why a driver can't be moved: %s", async (code, error) => {
  mocks.post.mockRejectedValueOnce(new ApiError(409, { code, message: "raw" }));
  expect(await changeFleetAction(form(move))).toEqual({ error });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});

it.each([
  ["suspend", "Eko Cabs suspended"],
  ["restore", "Eko Cabs restored"],
])("%ss a fleet with a reason", async (intent, done) => {
  const values = { fleet_id: FLEET, intent, reason: "Asked by the owner", name: "Eko Cabs" };
  expect(await fleetStatusAction(form(values))).toEqual({ done });
  expect(mocks.post).toHaveBeenCalledWith(`/api/v1/admin/fleets/{fleet_id}/${intent}`, {
    params: { path: { fleet_id: FLEET } },
    body: { reason: "Asked by the owner" },
  });
});

it("adds the checked account of a driver who is still owed their own pay", async () => {
  expect(await addBankAction(form(bank))).toEqual({ done: "Bank details added for Ada Obi" });
  expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/payees/{payee_id}/bank-account-versions", {
    params: { path: { payee_id: PAYEE } },
    body: {
      bank_code: "058",
      account_number: "0123456789",
      account_name: "ADA OBI",
      verification_reference: "TRF 1",
    },
  });
});

it.each([
  [{ bank_code: "" }, "Choose the bank."],
  [{ account_number: "12" }, "Enter the 10-digit account number."],
  [{ account_name: " " }, "Enter the account name."],
  [{ verification_reference: "" }, "Enter the test-transfer reference."],
])("asks for complete bank details (%o)", async (extra, error) => {
  expect(await addBankAction(form({ ...bank, ...extra }))).toEqual({ error });
  expect(mocks.post).not.toHaveBeenCalled();
});

const account = { fleet_id: FLEET, bank_account_version_id: VERSION, name: "Eko Cabs" };

it("confirms exactly the account Finance checked", async () => {
  const values = form({ ...account, verification_reference: " TRF 9 " });
  expect(await confirmFleetBankAction(values)).toEqual({
    done: "Bank details checked for Eko Cabs",
  });
  expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/fleets/{fleet_id}/bank-account/confirm", {
    params: { path: { fleet_id: FLEET } },
    body: { bank_account_version_id: VERSION, verification_reference: "TRF 9" },
  });
});

it("needs the reference, which appears only after Show", async () => {
  expect(await confirmFleetBankAction(form(account))).toEqual({
    error: "Enter the test-transfer reference.",
  });
  expect(mocks.post).not.toHaveBeenCalled();
});

it("asks the fleet for other details, unless it has sent some already", async () => {
  expect(await refuseFleetBankAction(form(account))).toEqual({
    done: "Eko Cabs asked for other bank details",
  });
  expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/fleets/{fleet_id}/bank-account/refuse", {
    params: { path: { fleet_id: FLEET } },
    body: { bank_account_version_id: VERSION },
  });
  mocks.post.mockRejectedValueOnce(
    new ApiError(409, { code: "BANK_ACCOUNT_VERSION_STALE", message: "raw" }),
  );
  expect(await refuseFleetBankAction(form(account))).toEqual({
    error: "The fleet sent new bank details. Reload the page.",
  });
  mocks.post.mockRejectedValueOnce(new Error("offline"));
  expect(await refuseFleetBankAction(form(account))).toEqual({
    error: "We couldn't confirm this was saved. Refresh the page to check before trying again.",
  });
});
