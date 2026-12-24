import { expect, it, vi } from "vitest";

const get = vi.hoisted(() => vi.fn());
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "token") }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: get }) }));

import { readPayoutRules } from "./pay-terms-read";

it("reads the pay rules of the campaign asked for", async () => {
  get.mockResolvedValue({ data: { items: [] } });
  expect(await readPayoutRules("c1")).toEqual({ data: { items: [] } });
  expect(get).toHaveBeenCalledWith("/api/v1/admin/campaigns/{campaign_id}/payout-rules", {
    params: { path: { campaign_id: "c1" }, query: { limit: 100 } },
  });
});
