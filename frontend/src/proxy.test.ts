import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import proxy from "./proxy";

vi.mock("@/lib/auth/token", () => ({ tokenNeedsRefresh: vi.fn(() => true) }));

function request(path: string, withCookie = true) {
  return new NextRequest(`http://localhost${path}`, {
    headers: withCookie ? { cookie: "mobility_session=expired-token" } : undefined,
  });
}

describe("driver proxy session transitions", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the public manifest reachable without a cookie", async () => {
    const response = await proxy(request("/driver/manifest.webmanifest", false));
    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
  });

  it("sends a signed-out visitor of the fleet pages to sign in", async () => {
    const response = await proxy(request("/fleet/bank-account", false));
    expect(response.headers.get("location")).toMatch(/\/login/);
  });

  it("takes the page and its filters along to sign in", async () => {
    const response = await proxy(request("/admin/drivers?status=active&q=ada%20obi", false));
    const to = new URL(response.headers.get("location")!);
    expect(to.pathname).toBe("/login");
    expect(to.searchParams.get("from")).toBe("/admin/drivers?status=active&q=ada%20obi");
  });

  it("clears a cookie when refresh proves the session revoked", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 401 }));
    const response = await proxy(request("/driver/track"));
    expect(response.headers.get("set-cookie")).toMatch(/mobility_session=;/);
  });

  it("retains the still-valid cookie when the refresh provider is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const response = await proxy(request("/driver/track"));
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});
