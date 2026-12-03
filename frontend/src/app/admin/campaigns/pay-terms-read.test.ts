import { beforeEach, describe, expect, it, vi } from "vitest";

const { get } = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));

import { readPayTerms } from "./pay-terms-read";

const current = {
  id: "revision",
  payout_rule_id: "rule",
  effective_from: "2026-01-01T00:00:00Z",
  formula_version: "payout_v4",
  daily_rate_naira: "10000.00",
  daily_target_miles: "70.000",
  shortfall_strategy: "proportional",
  minimum_miles: "0",
  outside_area_weight: "0",
  currency: "NGN",
};

type Query = { effective_before?: string; offset?: number };

/** One active rule; `revisions` are newest first, as the server returns them. */
function mock(revisions: Record<string, unknown>[] = [current], rules?: unknown[]) {
  get.mockImplementation(async (path?: string, options?: { params: { query: Query } }) => {
    if (!path || !options) return { data: undefined };
    if (path.endsWith("/payout-rules"))
      return { data: { items: rules ?? [{ id: "rule", status: "active", currency: "NGN" }] } };
    const { effective_before, offset = 0 } = options.params.query;
    const visible = revisions.filter(
      (revision) =>
        !effective_before ||
        Date.parse(String(revision.effective_from)) <= Date.parse(effective_before),
    );
    return { data: { items: visible.slice(offset, offset + 1), total: visible.length } };
  });
}

describe("readPayTerms", () => {
  beforeEach(() => get.mockReset());

  it("reads the terms in force now as one plain line", async () => {
    mock();
    expect(await readPayTerms("campaign-1")).toMatchObject({
      ready: true,
      startsAt: undefined,
      summary: expect.stringMatching(/10,000.*per day for 70 miles\./),
    });
    const query = get.mock.calls.find(
      ([path, options]) => path.endsWith("/revisions") && options.params.query.effective_before,
    )?.[1].params.query;
    expect(query.limit).toBe(1);
  });

  it("never counts future-only terms as ready, but says when they start", async () => {
    mock([{ ...current, effective_from: "2099-01-01T00:00:00Z" }]);
    expect(await readPayTerms("campaign-2")).toMatchObject({
      ready: false,
      startsAt: "2099-01-01T00:00:00Z",
      summary: "No pay terms are effective yet.",
    });
  });

  it("starts from the earliest of several future revisions", async () => {
    mock([
      { ...current, id: "later", effective_from: "2099-06-01T00:00:00Z" },
      { ...current, id: "first", effective_from: "2099-01-01T00:00:00Z" },
    ]);
    expect(await readPayTerms("campaign-3")).toMatchObject({
      ready: false,
      startsAt: "2099-01-01T00:00:00Z",
    });
  });

  it("keeps incomplete or other-currency terms from counting", async () => {
    mock([{ ...current, minimum_miles: null }]);
    expect(await readPayTerms("campaign-4")).toMatchObject({ ready: false, startsAt: undefined });
    mock([{ ...current, currency: "USD" }]);
    expect(await readPayTerms("campaign-5")).toMatchObject({ ready: false });
  });

  it("says when no rule is active", async () => {
    mock([], [{ id: "rule", status: "retired", currency: "NGN" }]);
    expect(await readPayTerms("campaign-6")).toMatchObject({
      ready: false,
      summary: "No current pay terms recorded.",
    });
  });

  it("returns nothing, never empty terms, when a read fails or answers nothing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    get.mockRejectedValue(new Error("offline"));
    expect(await readPayTerms("campaign-7")).toBeUndefined();
    get.mockReset().mockResolvedValue({ data: undefined });
    expect(await readPayTerms("campaign-8")).toBeUndefined();
    get
      .mockReset()
      .mockResolvedValueOnce({
        data: { items: [{ id: "rule", status: "active", currency: "NGN" }] },
      })
      .mockResolvedValueOnce({ data: undefined });
    expect(await readPayTerms("campaign-9")).toBeUndefined();
  });
});
