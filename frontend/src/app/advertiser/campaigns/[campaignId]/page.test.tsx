import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
const mocks = vi.hoisted(() => ({ get: vi.fn(), role: vi.fn() }));
vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: async () => "token" }));
vi.mock("@/components/campaigns/campaign-map", () => ({
  CampaignMap: () => <div>Campaign map</div>,
}));
vi.mock("@/lib/auth/current-user", () => ({
  requireRole: mocks.role,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("notFound");
  },
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("./commercial-panel", () => ({
  CommercialPanel: ({ guarantee }: { guarantee?: { delivered_car_days: number } }) => (
    <section>
      <h2>Quotation</h2>
      {guarantee ? <p>{guarantee.delivered_car_days} delivered</p> : null}
    </section>
  ),
}));
vi.mock("./campaign-change-panel", () => ({
  CampaignChangePanel: ({ guarantee }: { guarantee?: { days: number } }) => (
    <button>Request campaign change{guarantee ? ` from ${guarantee.days} days` : ""}</button>
  ),
}));
vi.mock("./status-actions", () => ({ StatusActions: () => <button>Submit for review</button> }));
vi.mock("./creative-status-actions", () => ({
  CreativeStatusActions: () => <button>Submit artwork</button>,
}));
import Page from "./page";
const campaign = {
  id: "one",
  name: "Wuse lunch rush",
  status: "active",
  currency: "NGN",
  budget_amount: "1000",
  start_at: null,
  end_at: null,
  description: "Lunch for the city",
};
const input = { params: Promise.resolve({ campaignId: "one" }), searchParams: Promise.resolve({}) };
function ready(path: string) {
  if (path.endsWith("/commercial"))
    return {
      data: {
        invoices: [],
        terms: { production_scope: {} },
        budget_check: null,
        production_start: null,
      },
    };
  if (
    ["/creatives", "/zones", "/review-history", "/change-requests", "/complaints"].some((suffix) =>
      path.endsWith(suffix),
    )
  )
    return { data: { items: [], total: 0 } };
  if (path.endsWith("/design-changes"))
    return { data: { items: [], replaceable_creative_ids: [] } };
  return { data: campaign };
}
beforeEach(() => {
  mocks.get.mockReset().mockImplementation(async (path: string) => ready(path));
  mocks.role.mockResolvedValue({});
});
it("asks a submitted campaign to add artwork before a quotation exists", async () => {
  mocks.get.mockImplementation(async (path: string) => {
    if (path === "/api/v1/advertiser/campaigns/{campaign_id}")
      return { data: { ...campaign, status: "pending_review" } };
    if (path.endsWith("/commercial"))
      return { data: { invoices: [], terms: null, revisions: [], quote_request: {} } };
    return ready(path);
  });
  render(await Page(input));
  expect(screen.getByRole("link", { name: "Add your artwork" })).toHaveAttribute(
    "href",
    "/advertiser/campaigns/new?campaignId=one",
  );
  expect(screen.queryByRole("link", { name: "View your quotation" })).toBeNull();
});

it.each([
  ["budget", /paused for a budget check/],
  ["operational", /checks an operational issue/],
  ["unknown", /Your campaign is paused. Contact Terrax Media/],
])("shows fixed advertiser wording for a %s pause", async (kind, text) => {
  mocks.get.mockImplementation(async (path: string) =>
    path === "/api/v1/advertiser/campaigns/{campaign_id}"
      ? { data: { ...campaign, status: "paused", pause_kind: kind } }
      : ready(path),
  );
  render(await Page(input));
  expect(screen.getByText(text)).toBeVisible();
  expect(document.body).not.toHaveTextContent(/extra charges|automatically resume/i);
});
it("leads with status and one next action, keeping quotation and changes closed", async () => {
  const { container } = render(await Page(input));
  expect(screen.getByRole("heading", { name: campaign.name })).toBeInTheDocument();
  expect(screen.getByText("Your campaign is running.")).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /See results/ })).toHaveAttribute(
    "href",
    "/advertiser/campaigns/one/report",
  );
  expect(container.querySelector("#details")).not.toHaveAttribute("open");
  expect(container.querySelector("#manage")).not.toHaveAttribute("open");
  expect(document.body).not.toHaveTextContent(
    /driver pay|GPS signal quality|fraud flags|cancel permanently/i,
  );
});
it("keeps campaign visuals and safe controls when performance is unavailable", async () => {
  mocks.get.mockImplementation(async (path: string) => {
    if (path.endsWith("/daily-metrics"))
      throw new ApiError(409, { code: "DISCLOSURE_SUPPRESSED", message: "Sensitive detail" });
    if (path === "/api/v1/advertiser/campaigns/{campaign_id}")
      return { data: { ...campaign, start_at: "2026-01-01T00:00Z", end_at: "2027-01-01T00:00Z" } };
    return ready(path);
  });
  render(await Page(input));
  expect(screen.getByRole("heading", { name: "Artwork" })).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "On the road now" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: /See results/ })).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent("Sensitive detail");
});
it("shows the remaining budget without an as-at line", async () => {
  render(await Page(input));
  expect(screen.getByRole("heading", { name: "Budget remaining" })).toBeInTheDocument();
  expect(screen.queryByText(/^As at/)).toBeNull();
});
it("opens Manage to a cancellation request, never permanent cancellation", async () => {
  const user = userEvent.setup();
  render(await Page(input));
  await user.click(screen.getByText("Manage"));
  expect(screen.getByRole("button", { name: "Ask Terrax Media to cancel" })).toBeEnabled();
  expect(screen.getByRole("textbox", { name: "Why would you like to cancel?" })).toBeVisible();
  expect(mocks.get).toHaveBeenCalledWith("/api/v1/advertiser/complaints", {
    params: { query: { campaign_id: "one" } },
  });
});
it.each(["open", "answered"])(
  "shows a %s cancellation request instead of a second form",
  async (status) => {
    mocks.get.mockImplementation(async (path: string) =>
      path.endsWith("/complaints")
        ? {
            data: {
              items: [
                { id: "other", category: "campaign_or_job", status: "open" },
                { id: "done", category: "campaign_cancellation", status: "resolved" },
                { id: "thread", category: "campaign_cancellation", status },
              ],
            },
          }
        : ready(path),
    );
    const user = userEvent.setup();
    render(await Page(input));
    await user.click(screen.getByText("Manage"));
    expect(
      screen.getByText(
        "Cancellation requested. Your campaign continues until Terrax Media confirms.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View cancellation request" })).toHaveAttribute(
      "href",
      "/advertiser/help/thread",
    );
    expect(screen.queryByRole("button", { name: "Ask Terrax Media to cancel" })).toBeNull();
  },
);
it("offers the form again once earlier requests are closed", async () => {
  mocks.get.mockImplementation(async (path: string) =>
    path.endsWith("/complaints")
      ? { data: { items: [{ id: "done", category: "campaign_cancellation", status: "resolved" }] } }
      : ready(path),
  );
  render(await Page(input));
  expect(screen.getByRole("button", { name: "Ask Terrax Media to cancel" })).toBeInTheDocument();
});
it("never offers a possibly duplicate request when the request list fails", async () => {
  mocks.get.mockImplementation(async (path: string) => {
    if (path.endsWith("/complaints"))
      throw new ApiError(503, { code: "DOWN", message: "Private failure" });
    return ready(path);
  });
  render(await Page(input));
  expect(
    screen.getByRole("heading", { name: "Cancellation request unavailable" }),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Ask Terrax Media to cancel" })).toBeNull();
  expect(document.body).not.toHaveTextContent("Private failure");
});
it.each(["draft", "finished", "cancelled"])(
  "does not read cancellation requests for a %s campaign",
  async (status) => {
    mocks.get.mockImplementation(async (path: string) =>
      path === "/api/v1/advertiser/campaigns/{campaign_id}"
        ? { data: { ...campaign, status } }
        : ready(path),
    );
    render(await Page(input));
    expect(mocks.get).not.toHaveBeenCalledWith("/api/v1/advertiser/complaints", expect.anything());
    expect(screen.queryByRole("button", { name: "Ask Terrax Media to cancel" })).toBeNull();
  },
);
it("keeps map, refresh and performance off a draft campaign", async () => {
  mocks.get.mockImplementation(async (path: string) =>
    path === "/api/v1/advertiser/campaigns/{campaign_id}"
      ? { data: { ...campaign, status: "draft" } }
      : ready(path),
  );
  render(await Page(input));
  expect(screen.queryByRole("heading", { name: "On the road now" })).toBeNull();
  expect(screen.queryByRole("link", { name: "Refresh" })).toBeNull();
  expect(screen.queryByRole("link", { name: "See your campaign areas" })).toBeNull();
});
it.each(["finished", "cancelled"])(
  "keeps a %s campaign's results but shows no live on-the-road view",
  async (status) => {
    mocks.get.mockImplementation(async (path: string) =>
      path === "/api/v1/advertiser/campaigns/{campaign_id}"
        ? { data: { ...campaign, status } }
        : ready(path),
    );
    render(await Page(input));
    expect(screen.getByRole("region", { name: "Campaign performance" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "On the road now" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Refresh" })).toBeNull();
    expect(screen.queryByText("No cars on the road right now")).toBeNull();
    expect(screen.queryByText("Cars on the road")).toBeNull();
    expect(mocks.get).not.toHaveBeenCalledWith(
      expect.stringMatching(/live-positions$/),
      expect.anything(),
    );
  },
);
it("shows the live on-the-road view while a campaign runs", async () => {
  render(await Page(input));
  expect(screen.getByRole("heading", { name: "On the road now" })).toBeInTheDocument();
  expect(screen.getByText("Cars on the road")).toBeInTheDocument();
});

it.each([
  [[], "No cars on the road right now"],
  [[{ longitude: 7.49, latitude: 9.06 }], "1 car on the road · as of about 15 minutes ago"],
  [
    [
      { longitude: 7.49, latitude: 9.06 },
      { longitude: 7.5, latitude: 9.07 },
    ],
    "2 cars on the road · as of about 15 minutes ago",
  ],
])("counts the cars on the road from delayed live positions", async (positions, text) => {
  mocks.get.mockImplementation(async (path: string) =>
    path.endsWith("/live-positions")
      ? { data: { campaign_id: "one", delay_minutes: 15, positions } }
      : ready(path),
  );
  render(await Page(input));
  expect(screen.getByText(text)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "See your campaign areas" })).toHaveAttribute(
    "href",
    "/advertiser/campaigns/one/map",
  );
});
it("says car positions couldn't be loaded when the live read fails", async () => {
  mocks.get.mockImplementation(async (path: string) => {
    if (path.endsWith("/live-positions"))
      throw new ApiError(503, { code: "DOWN", message: "Private live failure" });
    return ready(path);
  });
  render(await Page(input));
  expect(
    screen.getByText("Car positions couldn't be loaded. Refresh to try again."),
  ).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent("Private live failure");
});
it("offers a retry in the map panel when a running campaign's areas can't be read", async () => {
  mocks.get.mockImplementation(async (path: string) => {
    if (path.endsWith("/zones"))
      throw new ApiError(503, { code: "DOWN", message: "Private area failure" });
    if (path.endsWith("/live-positions"))
      return { data: { campaign_id: "one", delay_minutes: 15, positions: [] } };
    return ready(path);
  });
  render(await Page(input));
  expect(screen.getByText(/The campaign area couldn.t be loaded\./)).toBeInTheDocument();
  expect(screen.queryByText("Campaign map")).toBeNull();
  expect(document.body).not.toHaveTextContent("Private area failure");
});

it("uses an available invoice as the next step before launch", async () => {
  mocks.get.mockImplementation(async (path: string) =>
    path.endsWith("/commercial")
      ? {
          data: {
            terms: { production_scope: {} },
            invoices: ["design", "invoice"].map((id) => ({
              id,
              design_change_id: id === "design" ? "change" : null,
              status: "issued",
              payment_status: "unpaid",
              effective_obligation_amount: "100.00",
              funded_amount: "0.00",
            })),
            budget_check: null,
          },
        }
      : path.endsWith("/creatives")
        ? {
            data: { items: [{ id: "art", status: "approved", name: "Art", stored_file_id: null }] },
          }
        : path.endsWith("/campaigns/{campaign_id}")
          ? { data: { ...campaign, status: "approved" } }
          : ready(path),
  );
  render(await Page(input));
  expect(screen.getByRole("link", { name: /Pay invoice/ })).toHaveAttribute(
    "href",
    "/advertiser/billing/one/invoices/invoice",
  );
});
it("keeps Pay invoice next when a new design was sent back after production started", async () => {
  mocks.get.mockImplementation(async (path: string) =>
    path.endsWith("/commercial")
      ? {
          data: {
            terms: { production_scope: {} },
            invoices: [
              {
                id: "invoice",
                design_change_id: null,
                status: "issued",
                payment_status: "unpaid",
                effective_obligation_amount: "100.00",
                funded_amount: "0.00",
              },
            ],
            budget_check: null,
            production_start: { started_at: "2026-12-01T09:00:00Z" },
          },
        }
      : path.endsWith("/creatives")
        ? {
            data: {
              items: [
                { id: "new", status: "rejected", name: "New", stored_file_id: null },
                { id: "art", status: "approved", name: "Art", stored_file_id: null },
              ],
            },
          }
        : path.endsWith("/campaigns/{campaign_id}")
          ? { data: { ...campaign, status: "approved" } }
          : ready(path),
  );
  render(await Page(input));
  const next = within(screen.getByRole("region", { name: "Next step" }));
  expect(next.getByRole("link", { name: /Pay invoice/ })).toHaveAttribute(
    "href",
    "/advertiser/billing/one/invoices/invoice",
  );
  expect(next.queryByRole("link", { name: /artwork/ })).toBeNull();
});
function readyCampaign(status: string, commercial: Record<string, unknown>) {
  mocks.get.mockImplementation(async (path: string) =>
    path.endsWith("/commercial")
      ? { data: { invoices: [], terms: null, revisions: [], budget_check: null, ...commercial } }
      : path.endsWith("/creatives")
        ? {
            data: { items: [{ id: "art", status: "approved", name: "Art", stored_file_id: null }] },
          }
        : path.endsWith("/zones")
          ? { data: { items: [{ id: "area", name: "Wuse", campaign_id: "one" }], total: 1 } }
          : path.endsWith("/campaigns/{campaign_id}")
            ? {
                data: {
                  ...campaign,
                  status,
                  start_at: "2026-12-20T00:00:00Z",
                  end_at: "2027-01-20T00:00:00Z",
                },
              }
            : ready(path),
  );
}
it.each(["draft", "rejected"])(
  "sends a complete %s campaign for review before any quotation (D220)",
  async (status) => {
    readyCampaign(status, { quote_request: null });
    render(await Page(input));
    const next = within(screen.getByRole("region", { name: "Next step" }));
    expect(next.getByRole("link", { name: /Review and submit/ })).toHaveAttribute(
      "href",
      "/advertiser/campaigns/one?manage=review#manage",
    );
    expect(screen.queryByRole("link", { name: /Request a quotation/ })).toBeNull();
  },
);
it("points an approved campaign with no request to its quotation", async () => {
  readyCampaign("approved", { quote_request: null });
  render(await Page(input));
  const next = within(screen.getByRole("region", { name: "Next step" }));
  expect(
    next.getByText("Your campaign is approved. Request your quotation to continue."),
  ).toBeVisible();
  expect(next.getByRole("link", { name: /Request a quotation/ })).toHaveAttribute(
    "href",
    "/advertiser/campaigns/one?details=quotation#quotation",
  );
});
it("offers no quotation step while the campaign is in review", async () => {
  readyCampaign("pending_review", { quote_request: null });
  render(await Page(input));
  const next = within(screen.getByRole("region", { name: "Next step" }));
  expect(next.getByRole("link", { name: /View campaign details/ })).toBeVisible();
  expect(screen.queryByRole("link", { name: /Request a quotation|Pay invoice/ })).toBeNull();
});
it("keeps quotation errors visible by opening Details", async () => {
  const { container } = render(
    await Page({ ...input, searchParams: Promise.resolve({ commercial_error: "failed" }) }),
  );
  expect(container.querySelector("#details")).toHaveAttribute("open");
});
it("returns not found for an unowned campaign", async () => {
  mocks.get.mockRejectedValue(new ApiError(404, { code: "MISSING", message: "Missing" }));
  await expect(Page(input)).rejects.toThrow("notFound");
});
it.each(["draft", "rejected"])(
  "never implies %s readiness when the area read failed",
  async (status) => {
    mocks.get.mockImplementation(async (path: string) => {
      if (path.endsWith("/campaigns/{campaign_id}"))
        return {
          data: {
            ...campaign,
            status,
            start_at: "2026-10-01T00:00:00Z",
            end_at: "2026-11-01T00:00:00Z",
          },
        };
      if (path.endsWith("/zones"))
        throw new ApiError(503, { code: "DOWN", message: "Private area failure" });
      if (path.endsWith("/creatives"))
        return {
          data: { items: [{ id: "art", name: "Art", status: "approved", stored_file_id: null }] },
        };
      return ready(path);
    });
    render(await Page(input));
    expect(
      within(screen.getByRole("region", { name: "Next step" })).getByRole("link", {
        name: "Try again",
      }),
    ).toHaveAttribute("href", "/advertiser/campaigns/one");
    expect(screen.queryByRole("link", { name: "Review and submit" })).toBeNull();
    expect(document.body).not.toHaveTextContent("Private area failure");
  },
);

it("reads the guarantee only when the accepted quotation has one", async () => {
  const path = "/api/v1/advertiser/campaigns/{campaign_id}/guarantee";
  const { unmount } = render(await Page(input));
  expect(mocks.get).not.toHaveBeenCalledWith(path, expect.anything());
  unmount();
  const terms = { production_scope: { guarantee: { cars: 3, days: 20 } } };
  let count: unknown = { cars: 3, days: 5, delivered_car_days: 9 };
  mocks.get.mockImplementation(async (asked: string) => {
    if (asked.endsWith("/commercial")) return { data: { invoices: [], terms, budget_check: null } };
    if (asked !== path) return ready(asked);
    if (!count) throw new ApiError(503, { code: "DOWN", message: "Private failure" });
    return { data: count };
  });
  const shown = render(await Page(input));
  expect(screen.getByText("9 delivered")).toBeInTheDocument();
  // New dates are weighed against what is still promised, not the first promise.
  expect(screen.getByText("Request campaign change from 5 days")).toBeInTheDocument();
  shown.unmount();
  count = undefined;
  render(await Page(input));
  expect(screen.queryByText(/delivered/)).toBeNull();
  expect(screen.getByText("Request campaign change from 20 days")).toBeInTheDocument();
});

const owedInvoice = {
  id: "invoice",
  design_change_id: null,
  status: "issued",
  payment_status: "partially_paid",
  effective_obligation_amount: "1000.00",
  funded_amount: "400.00",
};
const accepted = { terms: { production_scope: {} }, quote_request: {}, trips_stopped: false };
const nextStep = () => within(screen.getByRole("region", { name: "Next step" }));

it.each([
  [
    "approved",
    false,
    "Your campaign is approved. ₦600.00 is still to pay. Your campaign can’t start until it is paid in full.",
  ],
  ["active", true, "₦600.00 is still to pay. Cars can’t start new trips until it is paid."],
  ["finished", false, "Your campaign has finished. ₦600.00 is still to pay."],
])("says what is owed on a %s campaign, with the way to pay", async (status, stopped, line) => {
  readyCampaign(status, {
    ...accepted,
    invoices: [owedInvoice],
    amount_owed: "600.00",
    trips_stopped: stopped,
  });
  render(await Page(input));
  expect(nextStep().getByText(line)).toBeVisible();
  expect(nextStep().getByRole("link", { name: /Pay invoice/ })).toHaveAttribute(
    "href",
    "/advertiser/billing/one/invoices/invoice",
  );
  expect(document.body).not.toHaveTextContent(/arranging the next steps|campaign is running/);
});

it("asks nothing of a paid advertiser whose cars wait for Terrax Media", async () => {
  readyCampaign("active", { ...accepted, amount_owed: "0.00", trips_stopped: true });
  render(await Page(input));
  expect(
    nextStep().getByText(
      "Your campaign is running, but cars can’t start new trips until Terrax Media finishes its checks. There is nothing you need to do.",
    ),
  ).toBeVisible();
  expect(document.body).not.toHaveTextContent(/still to pay|driver pay|funding/i);
});

it("says Terrax Media is arranging the next steps only once nothing is owed", async () => {
  readyCampaign("approved", { ...accepted, amount_owed: "0.00" });
  render(await Page(input));
  expect(
    nextStep().getByText("Your campaign is approved. Terrax Media is arranging the next steps."),
  ).toBeVisible();
});

it("says the invoice is on its way while the price is owed without one", async () => {
  readyCampaign("approved", { ...accepted, amount_owed: "1000.00" });
  render(await Page(input));
  expect(
    nextStep().getByText(/preparing your invoice\. ₦1,000\.00 is still to pay\./),
  ).toBeVisible();
});

it.each([
  [{ still_due: "500.00", returned: "0.00" }, "Terrax Media will return ₦500.00 to you."],
  [{ still_due: "0.00", returned: "500.00" }, "Terrax Media has returned ₦500.00 to you."],
  [
    { still_due: "100.00", returned: "400.00" },
    "Terrax Media has returned ₦400.00 to you. Terrax Media will return the other ₦100.00.",
  ],
  [null, ""],
])("says what goes back to the advertiser of a cancelled campaign (%j)", async (refund, line) => {
  readyCampaign("cancelled", { ...accepted, amount_owed: "0.00", refund });
  render(await Page(input));
  expect(
    nextStep().getByText(`This campaign has been cancelled.${line ? ` ${line}` : ""}`),
  ).toBeVisible();
});

it("doesn't pass a running campaign off as paid when its money can't be read", async () => {
  mocks.get.mockImplementation(async (path: string) => {
    if (path.endsWith("/commercial"))
      throw new ApiError(503, { code: "DOWN", message: "Unavailable" });
    return ready(path);
  });
  render(await Page(input));
  expect(
    nextStep().getByText(/running\. We couldn’t check whether anything is left/),
  ).toBeVisible();
});
