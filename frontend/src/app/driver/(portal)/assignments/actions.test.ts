import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ post: vi.fn(), revalidate: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ POST: mocks.post }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidate }));
import { stopJobAction } from "./actions";

const ID = "00000000-0000-4000-8000-000000000001";
const DAY = "2027-01-31T17:00:00Z";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.post.mockResolvedValue({ data: {} });
});

it.each([DAY, null])("sends the date the driver was shown: %s", async (stopsAt) => {
  expect(await stopJobAction(ID, stopsAt)).toEqual({});
  expect(mocks.post).toHaveBeenCalledWith(
    "/api/v1/driver/campaign-assignments/{assignment_id}/stop",
    { params: { path: { assignment_id: ID } }, body: { stops_at: stopsAt } },
  );
  expect(mocks.revalidate).toHaveBeenCalledWith("/driver", "layout");
});

it("refreshes the page and says so when the date has changed", async () => {
  mocks.post.mockRejectedValue(
    new ApiError(409, { code: "JOB_STOP_CHANGED", message: "internal" }),
  );
  expect(await stopJobAction(ID, DAY)).toEqual({
    error: "The date you can stop on has changed. Check the new date, then try again.",
  });
  expect(mocks.revalidate).toHaveBeenCalled();
});

it("refuses a malformed job or date before calling the API", async () => {
  expect((await stopJobAction("nope", DAY)).error).toBeTruthy();
  expect((await stopJobAction(ID, "tomorrow")).error).toBeTruthy();
  expect(mocks.post).not.toHaveBeenCalled();
});
