import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { getCurrentUser } from "./current-user";

const apiGet = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: apiGet }) }));
vi.mock("./session", () => ({ getSessionToken: async () => "existing-session" }));

describe("getCurrentUser", () => {
  it.each([
    [401, "SESSION_REVOKED"],
    [403, "USER_NOT_ACTIVE"],
  ])("returns signed out for %i %s", async (status, code) => {
    apiGet.mockRejectedValueOnce(new ApiError(status, { code, message: "Invalid session" }));

    await expect(getCurrentUser()).resolves.toBeNull();
  });

  it("propagates other API failures", async () => {
    const error = new ApiError(403, { code: "FORBIDDEN", message: "Access forbidden" });
    apiGet.mockRejectedValueOnce(error);

    await expect(getCurrentUser()).rejects.toBe(error);
  });
});
