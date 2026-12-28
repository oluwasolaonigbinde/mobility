import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ GET: vi.fn(), token: vi.fn() }));
vi.mock("@/lib/api/client", () => ({
  createApiClient: (token: string) => {
    mocks.token(token);
    return { GET: mocks.GET };
  },
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "operator-token" }));

import { UNREACHABLE } from "@/lib/api/form-problem";
import { findCorrectableDrivers } from "./queue-options";

const FAILED = { items: [], total: 0, error: UNREACHABLE };

describe("findCorrectableDrivers", () => {
  beforeEach(() => vi.resetAllMocks());

  it("rejects malformed searches before reading any list", async () => {
    expect(await findCorrectableDrivers({ q: "x".repeat(121), offset: 0 })).toEqual(FAILED);
    expect(await findCorrectableDrivers({ q: "", offset: -25 })).toEqual(FAILED);
    expect(mocks.GET).not.toHaveBeenCalled();
  });

  it("lists only the drivers the server says a correction can apply to", async () => {
    mocks.GET.mockResolvedValue({
      data: {
        total: 60,
        items: [
          {
            id: "d1",
            full_name: "Ada",
            email: "ada@example.test",
            usual_areas: ["kubwa"],
            onboarding_status: "suspended",
          },
        ],
      },
    });
    expect(await findCorrectableDrivers({ q: "a", offset: 25 })).toEqual({
      total: 60,
      items: [{ id: "d1", name: "Ada", email: "ada@example.test" }],
    });
    expect(mocks.token).toHaveBeenCalledWith("operator-token");
    expect(mocks.GET).toHaveBeenCalledExactlyOnceWith("/api/v1/admin/drivers", {
      params: { query: { q: "a", limit: 25, offset: 25, correctable: true } },
    });
  });

  it("reports a list without a response body as a failed read, never as no drivers", async () => {
    mocks.GET.mockResolvedValue({ data: undefined });
    expect(await findCorrectableDrivers({ q: "", offset: 0 })).toEqual(FAILED);
  });

  it("does not expose upstream failure details", async () => {
    mocks.GET.mockRejectedValue(new Error("internal host db-01 refused"));
    const result = await findCorrectableDrivers({ q: "", offset: 0 });
    expect(result).toEqual(FAILED);
    expect(JSON.stringify(result)).not.toMatch(/db-01/);
  });
});
