import { render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  revalidate: vi.fn(),
  role: vi.fn(),
  actions: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({
  createApiClient: () => ({ GET: mocks.get, POST: mocks.post }),
}));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "token") }));
vi.mock("@/lib/auth/current-user", () => ({ requireRole: mocks.role }));
vi.mock("./new-order-form", () => ({ NewOrderForm: () => <div>Named campaign selector</div> }));
vi.mock("./order-actions", () => ({
  OrderActions: (props: unknown) => {
    mocks.actions(props);
    return <div>Existing correction actions</div>;
  },
}));
vi.mock("../../hub-drawer", () => ({
  HubDrawer: ({
    title,
    closeHref,
    children,
  }: {
    title: string;
    closeHref: string;
    children: React.ReactNode;
  }) => (
    <div role="dialog" aria-label={title}>
      <a href={closeHref}>Close</a>
      {children}
    </div>
  ),
}));
import { ApiError } from "@/lib/api/errors";
import Content from "./content";

const LIST = "/api/v1/admin/payouts/correction-orders";
const ONE = "/api/v1/admin/payouts/correction-orders/{order_id}";
const CAMPAIGN = "/api/v1/admin/campaigns/{campaign_id}";
const DRIVERS = "/api/v1/admin/drivers";
const TRIP = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const offline = () => new ApiError(503, { code: "unavailable", message: "down" });
const totals = (over: Record<string, unknown> = {}) => ({
  day_totals: {
    previous_posted_amount: "100.00",
    target_amount: "150.00",
    delta_amount: "50.00",
    trip_count: 1,
    projected_adjustment_count: 1,
    ...over,
  },
  currencies: ["NGN"],
});
const order = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  campaign_id: "campaign",
  created_by_user_id: "creator",
  status: "draft",
  lagos_day: "2026-10-01",
  reason: "Correct distance",
  projected_delta: {},
  ...over,
});
let routes: Record<string, unknown>;

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  mocks.role.mockResolvedValue({ user: { id: "reviewer" } });
  routes = {
    [LIST]: { items: [], total: 0 },
    [CAMPAIGN]: { id: "campaign", name: "Wuse Blitz" },
    [DRIVERS]: { items: [], total: 0 },
  };
  mocks.get.mockImplementation(async (path: string) => {
    const value = routes[path];
    if (value instanceof Error) throw value;
    return { data: value };
  });
});

const show = async (query: Record<string, string>) =>
  render(await Content({ query: { tab: "corrections", ...query } }));

it("filters by status from the first page and shows each order's expected change", async () => {
  routes[LIST] = {
    items: [order("o1", { projected_delta: totals() }), order("o2", { status: "executed" })],
    total: 30,
  };
  await show({ correction_status: "executed", correction_offset: "abc" });
  expect(mocks.get).toHaveBeenCalledWith(LIST, {
    params: { query: { limit: 25, offset: 0, status: "executed" } },
  });
  const links = screen.getAllByRole("link", { name: /Wuse Blitz/ });
  expect(links).toHaveLength(2);
  expect(links[0]!.parentElement).toHaveTextContent("₦50.00");
  expect(links[1]!.parentElement).not.toHaveTextContent("₦");
  expect(screen.getByRole("link", { name: /Next/ })).toHaveAttribute(
    "href",
    expect.stringContaining("correction_offset=25"),
  );
  // The campaign is read once for both orders.
  expect(mocks.get.mock.calls.filter(([path]) => path === CAMPAIGN)).toHaveLength(1);
});

it("says when no correction matches", async () => {
  await show({});
  expect(screen.getByText("No matching pay corrections.")).toBeVisible();
});

it("shows the list as unavailable when it or a campaign name can't be read", async () => {
  routes[LIST] = offline();
  const first = await show({});
  expect(screen.getByRole("alert")).toBeVisible();
  expect(screen.queryByText("No matching pay corrections.")).toBeNull();
  first.unmount();

  routes[LIST] = { items: [order("o1")], total: 1 };
  routes[CAMPAIGN] = offline();
  await show({ correction: "o1" });
  expect(screen.getAllByRole("alert")).toHaveLength(2);
  expect(mocks.actions).not.toHaveBeenCalled();
});

it("shows a selected order's expected change and needs a release time for adjustments", async () => {
  routes[LIST] = {
    items: [
      order("o1", {
        projected_delta: {
          ...totals({ trip_count: 2 }),
          trips: [
            {
              trip_session_id: TRIP,
              driver_profile_id: DRIVER,
              previous_posted_amount: "40.00",
              target_amount: "65.00",
              delta_amount: "25.00",
              currency: "NGN",
            },
          ],
        },
      }),
    ],
    total: 1,
  };
  routes[DRIVERS] = offline();
  await show({ correction: "o1" });
  const drawer = within(screen.getByRole("dialog", { name: "Pay correction" }));
  expect(drawer.getByText("Expected change: ₦50.00 · 2 trips")).toBeVisible();
  expect(drawer.getByRole("link", { name: "Driver name unavailable" })).toHaveAttribute(
    "href",
    `/admin/drivers/${DRIVER}?tab=trips`,
  );
  expect(mocks.actions).toHaveBeenCalledWith(
    expect.objectContaining({ orderId: "o1", status: "draft", requiresReleaseAt: true }),
  );
  // Found on the page: no separate read of the order.
  expect(mocks.get.mock.calls.some(([path]) => path === ONE)).toBe(false);
});

it("says one trip, and needs no release time for an order without adjustments", async () => {
  routes[LIST] = {
    items: [order("o1", { projected_delta: totals({ projected_adjustment_count: 0 }) })],
    total: 1,
  };
  await show({ correction: "o1" });
  expect(screen.getByText("Expected change: ₦50.00 · 1 trip")).toBeVisible();
  expect(mocks.actions).toHaveBeenCalledWith(expect.objectContaining({ requiresReleaseAt: false }));
  expect(mocks.get.mock.calls.some(([path]) => path === DRIVERS)).toBe(false);
});

it("shows the drawer as unavailable when an off-page order can't be read", async () => {
  routes[ONE] = offline();
  await show({ correction: "gone" });
  expect(
    within(screen.getByRole("dialog", { name: "Pay correction" })).getByRole("alert"),
  ).toBeVisible();
  expect(mocks.actions).not.toHaveBeenCalled();
});
