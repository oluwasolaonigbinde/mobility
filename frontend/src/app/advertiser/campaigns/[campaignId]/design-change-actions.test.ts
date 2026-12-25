import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ post: vi.fn(), refresh: vi.fn() }));
vi.mock("next/cache", () => ({ refresh: mocks.refresh }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ POST: mocks.post }) }));
import { requestDesignChangeAction, withdrawDesignChangeAction } from "./design-change-actions";

const id = (digit: number) => `00000000-0000-4000-8000-00000000000${digit}`;
const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(values)) data.set(name, value);
  return data;
};
const request = {
  campaign_id: id(1),
  client_request_id: id(2),
  stored_file_id: id(2),
  replaces_creative_id: id(3),
  name: "Rainy season.png",
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.post.mockResolvedValue({ data: {} });
});

it("sends the new design with the one it replaces, then refreshes", async () => {
  expect(await requestDesignChangeAction({}, form(request))).toEqual({});
  const { campaign_id, ...body } = request;
  expect(mocks.post).toHaveBeenCalledWith(
    "/api/v1/advertiser/campaigns/{campaign_id}/design-changes",
    { params: { path: { campaign_id } }, body },
  );
  expect(mocks.refresh).toHaveBeenCalledOnce();
});

it("sends nothing without a file or the design it replaces", async () => {
  for (const missing of ["stored_file_id", "replaces_creative_id"])
    expect(await requestDesignChangeAction({}, form({ ...request, [missing]: "" }))).toEqual({
      error: "Choose your new design and which one it replaces.",
    });
  expect(mocks.post).not.toHaveBeenCalled();
});

it.each([
  ["DESIGN_CHANGE_NOT_FINISHED", "Your current design change isn't finished yet."],
  [
    "DESIGN_NOT_IN_USE",
    "Cars are no longer getting that design. Refresh the page and choose again.",
  ],
  ["SOMETHING_ELSE", "Your design wasn't sent. Try again."],
])("says why a request was refused: %s", async (code, error) => {
  mocks.post.mockRejectedValue(new ApiError(409, { code, message: "Private detail" }));
  expect(await requestDesignChangeAction({}, form(request))).toEqual({ error });
  expect(mocks.refresh).not.toHaveBeenCalled();
});

it("withdraws a request, and says why it can't once the price is accepted", async () => {
  expect(await withdrawDesignChangeAction({}, form({ change_id: id(4) }))).toEqual({});
  expect(mocks.post).toHaveBeenCalledWith(
    "/api/v1/advertiser/design-changes/{change_id}/withdraw",
    {
      params: { path: { change_id: id(4) } },
    },
  );
  expect(mocks.refresh).toHaveBeenCalledOnce();
  mocks.post.mockRejectedValue(
    new ApiError(409, { code: "DESIGN_CHANGE_ACCEPTED", message: "Private detail" }),
  );
  expect(await withdrawDesignChangeAction({}, form({ change_id: id(4) }))).toEqual({
    error: "You accepted this price, so the request can't be withdrawn.",
  });
});
