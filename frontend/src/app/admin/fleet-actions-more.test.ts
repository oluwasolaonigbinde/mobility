import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ patch: vi.fn(), post: vi.fn(), revalidatePath: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/auth/current-user", () => ({ requireRole: vi.fn() }));
vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({ PATCH: mocks.patch, POST: mocks.post }),
}));

import { addCarAction, addDriverAction, carStatusAction, editDriverAction } from "./fleet-actions";

const USER = "10000000-0000-4000-8000-000000000001";
const UNCONFIRMED =
  "We couldn't confirm this was saved. Refresh the page to check before trying again.";

function form(values: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

const car = (extra: Record<string, string> = {}) =>
  form({
    user_id: USER,
    plate_number: " kja-123 ",
    plate_country_code: "ng",
    year: "2018",
    status: "active",
    ...extra,
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.post.mockResolvedValue({ data: {} });
  mocks.patch.mockResolvedValue({ data: {} });
});

it("adds an active car with empty details left out, and names it", async () => {
  expect(await addCarAction(car({ year: " 2019 ", make: "Toyota" }))).toEqual({
    done: "kja-123 added",
  });
  expect(mocks.post).toHaveBeenCalledWith("/api/v1/admin/drivers/{user_id}/vehicles", {
    params: { path: { user_id: USER } },
    body: {
      plate_number: "kja-123",
      plate_country_code: "NG",
      vehicle_type: "car",
      make: "Toyota",
      model: null,
      year: 2019,
      color: null,
      status: "active",
    },
  });
  expect(mocks.revalidatePath).toHaveBeenCalledWith("/admin/cars");
});

it.each([
  [{ year: "" }, "Cardvert accepts cars from 2010 or newer."],
  [{ year: "2009" }, "Cardvert accepts cars from 2010 or newer."],
  [{ year: "twenty" }, "Cardvert accepts cars from 2010 or newer."],
  [{ plate_number: "K" }, "Enter the plate number."],
  [{ make: "x".repeat(81) }, "Keep the make under 80 characters."],
  [{ plate_country_code: "NGA" }, "Enter a two-letter country code, e.g. NG for Nigeria."],
  // A hidden id that no longer fits is a stale page, never the validator's words.
  [{ user_id: "nope" }, "This changed since you opened it. Reload the page."],
])("asks for a usable car detail before writing (%o)", async (extra, error) => {
  expect(await addCarAction(car(extra))).toEqual({ error });
  expect(mocks.post).not.toHaveBeenCalled();
});

it("adds a car that waits for its papers, for a driver who applied", async () => {
  expect(await addCarAction(car({ status: "pending" }))).toEqual({
    done: "kja-123 added. The driver sends its papers in Profile.",
  });
  expect(mocks.post.mock.calls[0]![1].body.status).toBe("pending");
});

it("adds a 2010 car", async () => {
  expect(await addCarAction(car({ year: "2010" }))).toEqual({ done: "kja-123 added" });
  expect(mocks.post.mock.calls[0]![1].body.year).toBe(2010);
});

it("words a server refusal and a failed request when adding a car", async () => {
  mocks.post.mockRejectedValueOnce(
    new ApiError(409, { code: "VEHICLE_APPROVAL_REQUIRED", message: "raw" }),
  );
  expect(await addCarAction(car())).toEqual({
    error: "The car's documents need approving first.",
  });
  mocks.post.mockRejectedValueOnce(new Error("offline"));
  expect(await addCarAction(car())).toEqual({ error: UNCONFIRMED });
});

it("saves a driver's details with the country in capitals and blanks as none", async () => {
  expect(
    await editDriverAction(
      form({
        driver_profile_id: USER,
        usual_areas: "wuse_ii",
        country_code: "ng",
        license_number: "",
      }),
    ),
  ).toEqual({ done: "Details saved" });
  expect(mocks.patch).toHaveBeenCalledWith("/api/v1/admin/drivers/{driver_profile_id}", {
    params: { path: { driver_profile_id: USER } },
    body: { usual_areas: ["wuse_ii"], country_code: "NG", license_number: null },
  });
  mocks.patch.mockClear();
  await editDriverAction(form({ driver_profile_id: USER, usual_areas: "wuse_ii" }));
  expect(mocks.patch.mock.calls[0]![1].body).toEqual({
    usual_areas: ["wuse_ii"],
    country_code: null,
    license_number: null,
  });
});

it.each([
  [{}, "Choose at least one area."],
  [
    { usual_areas: "wuse_ii", country_code: "N" },
    "Enter a two-letter country code, e.g. NG for Nigeria.",
  ],
])("asks for a usable driver detail before writing (%o)", async (extra, error) => {
  expect(await editDriverAction(form({ driver_profile_id: USER, ...extra }))).toEqual({ error });
  expect(mocks.patch).not.toHaveBeenCalled();
});

it("says a driver edit could not be confirmed", async () => {
  mocks.patch.mockRejectedValueOnce(new Error("offline"));
  expect(await editDriverAction(form({ driver_profile_id: USER, usual_areas: "wuse_ii" }))).toEqual(
    {
      error: UNCONFIRMED,
    },
  );
});

it.each([
  ["inactive", "KJA-1 retired"],
  ["active", "KJA-1 restored"],
])("names the car and what happened to it (%s)", async (status, done) => {
  expect(await carStatusAction(form({ vehicle_id: USER, status, plate: "KJA-1" }))).toEqual({
    done,
  });
});

it("says a car change could not be confirmed", async () => {
  mocks.patch.mockRejectedValueOnce(new Error("offline"));
  expect(
    await carStatusAction(form({ vehicle_id: USER, status: "suspended", plate: "KJA-1" })),
  ).toEqual({ error: UNCONFIRMED });
});

const driver = (extra: Record<string, string> = {}) =>
  form({ full_name: "Chidi Okeke", email: "chidi@example.com", usual_areas: "wuse_ii", ...extra });

it("asks for a valid email before adding a driver", async () => {
  expect(await addDriverAction(driver({ email: "chidi" }))).toEqual({
    error: "Enter a valid email.",
  });
  expect(mocks.post).not.toHaveBeenCalled();
});

it("treats an answer without the new driver, or a failed request, as unreachable", async () => {
  expect(await addDriverAction(driver())).toEqual({ error: UNCONFIRMED });
  mocks.post.mockRejectedValueOnce(new Error("offline"));
  expect(await addDriverAction(driver())).toEqual({ error: UNCONFIRMED });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});
