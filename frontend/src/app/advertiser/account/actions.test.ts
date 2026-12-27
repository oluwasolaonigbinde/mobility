import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({
  patch: vi.fn(),
  revalidatePath: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "session" }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ PATCH: mocks.patch }) }));

import { updateCompanyAction } from "./actions";

function form(): FormData {
  const data = new FormData();
  data.set("name", " Demo Advertiser Ltd ");
  data.set("billing_email", "");
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.patch.mockResolvedValue({ data: {} });
});

it("saves the advertiser's own company", async () => {
  expect(await updateCompanyAction({}, form())).toEqual({ saved: true });
  expect(mocks.patch).toHaveBeenCalledWith("/api/v1/advertiser/company", {
    body: expect.objectContaining({ name: "Demo Advertiser Ltd", billing_email: null }),
  });
  expect(mocks.revalidatePath).toHaveBeenCalledWith("/advertiser/account");
});

it.each([
  [
    new ApiError(403, { code: "FORBIDDEN", message: "private contact private@example.com" }),
    "Your changes weren't saved. Try again.",
  ],
  [
    new ApiError(503, { code: "TRY_AGAIN_SOON", message: "busy" }),
    "This page is busy. Try again in a moment.",
  ],
  [new Error("network"), "We couldn't confirm your changes. Refresh to check them."],
  [
    new ApiError(400, { code: "INVALID_COMPANY_PROFILE", message: "billing_email is invalid" }),
    "Check the email addresses.",
  ],
])("says what to do when the details weren't saved (%#)", async (refusal, error) => {
  mocks.patch.mockRejectedValue(refusal);
  expect(await updateCompanyAction({}, form())).toEqual({ error });
  expect(mocks.revalidatePath).not.toHaveBeenCalled();
});
