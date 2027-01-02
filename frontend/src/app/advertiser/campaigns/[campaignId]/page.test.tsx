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
vi.mock("./status-actions", () => ({
  StatusActions: ({ ready }: { ready: boolean }) =>
    ready ? <button>Submit for review</button> : null,
}));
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
  cars_wanted: 5,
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
    "/advertiser/campaigns/new?campaignId=one&step=artwork",
  );
  expect(screen.queryByRole("link", { name: "View your quotation" })).toBeNull();
});

it.each([
  ["budget", "Your campaign is paused for a budget check."],
  ["operational", "Terrax Media has paused your campaign while it checks an operational issue."],
  ["unknown", undefined],
])("shows fixed advertiser wording for a %s pause", async (kind, text) => {
  mocks.get.mockImplementation(async (path: string) =>
    path === "/api/v1/advertiser/campaigns/{campaign_id}"
      ? { data: { ...campaign, status: "paused", pause_kind: kind } }
      : ready(path),
  );
  render(await Page(input));
  if (text) expect(nextStep().getByText(text)).toBeVisible();
  expect(nextStep().getByRole("link", { name: "Contact Terrax Media" })).toHaveAttribute(
    "href",
    "/advertiser/help",
  );
  expect(document.body).not.toHaveTextContent(/about the next steps|automatically resume/i);
});
it("shows a running campaign with nothing to do, keeping quotation and changes closed", async () => {
  const { container } = render(await Page(input));
  expect(screen.getByRole("heading", { name: campaign.name })).toBeInTheDocument();
  expect(nextStep().getByText("Running")).toBeInTheDocument();
  expect(nextStep().queryByRole("link")).toBeNull();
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
  expect(screen.getByText("Artwork and QR code")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "On the road now" })).toBeInTheDocument();
  expect(screen.getByText("Change or cancel")).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent("Sensitive detail");
});
it("shows the remaining budget without an as-at line", async () => {
  render(await Page(input));
  expect(screen.getByRole("heading", { name: "Budget" })).toBeInTheDocument();
  expect(screen.queryByText(/^As at/)).toBeNull();
});
it("opens Change or cancel to a cancellation request, never permanent cancellation", async () => {
  const user = userEvent.setup();
  render(await Page(input));
  await user.click(screen.getByText("Change or cancel"));
  await user.click(screen.getByRole("button", { name: "Ask to cancel this campaign" }));
  expect(screen.getByRole("button", { name: "Ask Terrax Media to cancel" })).toBeEnabled();
  expect(screen.getByRole("textbox", { name: "Reason" })).toBeVisible();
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
    await user.click(screen.getByText("Change or cancel"));
    expect(
      screen.getByText(
        "Cancellation requested. Your campaign continues until Terrax Media confirms.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View cancellation request" })).toHaveAttribute(
      "href",
      "/advertiser/help/thread",
    );
    expect(screen.queryByRole("button", { name: "Ask to cancel this campaign" })).toBeNull();
  },
);
it("offers the form again once earlier requests are closed", async () => {
  mocks.get.mockImplementation(async (path: string) =>
    path.endsWith("/complaints")
      ? { data: { items: [{ id: "done", category: "campaign_cancellation", status: "resolved" }] } }
      : ready(path),
  );
  render(await Page(input));
  expect(screen.getByRole("button", { name: "Ask to cancel this campaign" })).toBeInTheDocument();
});
it("never offers a possibly duplicate request when the request list fails", async () => {
  mocks.get.mockImplementation(async (path: string) => {
    if (path.endsWith("/complaints"))
      throw new ApiError(503, { code: "DOWN", message: "Private failure" });
    return ready(path);
  });
  render(await Page(input));
  expect(screen.getByText(/^Your cancellation request couldn't be loaded\./)).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Ask to cancel this campaign" })).toBeNull();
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
    expect(screen.queryByRole("button", { name: "Ask to cancel this campaign" })).toBeNull();
  },
);
it.each(["draft", "pending_review", "approved", "cancelled"])(
  "keeps map, refresh and performance off a %s campaign, and doesn't load them",
  async (status) => {
    mocks.get.mockImplementation(async (path: string) =>
      path === "/api/v1/advertiser/campaigns/{campaign_id}"
        ? { data: { ...campaign, status } }
        : ready(path),
    );
    render(await Page(input));
    expect(screen.queryByRole("heading", { name: "On the road now" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Refresh" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Campaign performance" })).toBeNull();
    for (const [path] of mocks.get.mock.calls)
      expect(path).not.toMatch(/live-positions$|daily-metrics$/);
  },
);
it.each(["finished"])(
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
  [[{ longitude: 7.49, latitude: 9.06 }], "As of about 15 minutes ago"],
])("says how old the dots on the map are, and names the areas", async (positions, text) => {
  mocks.get.mockImplementation(async (path: string) =>
    path.endsWith("/live-positions")
      ? { data: { campaign_id: "one", delay_minutes: 15, positions } }
      : path.endsWith("/zones")
        ? {
            data: {
              items: ["Wuse", "Garki"].map((name) => ({ id: name, name, campaign_id: "one" })),
              total: 2,
            },
          }
        : ready(path),
  );
  render(await Page(input));
  const map = within(screen.getByText("Wuse, Garki").parentElement!);
  expect(map.getByText(text)).toBeInTheDocument();
});
it("says car positions couldn't be loaded when the live read fails", async () => {
  mocks.get.mockImplementation(async (path: string) => {
    if (path.endsWith("/live-positions"))
      throw new ApiError(503, { code: "DOWN", message: "Private live failure" });
    return ready(path);
  });
  render(await Page(input));
  const line = screen.getByText(/^Car positions couldn't be loaded\./);
  expect(within(line).getByRole("link", { name: "Try again" })).toHaveAttribute(
    "href",
    "/advertiser/campaigns/one",
  );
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
          ? {
              data: {
                items: [{ id: "area", name: "Wuse", campaign_id: "one", zone_type: "target" }],
                total: 1,
              },
            }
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
    expect(nextStep().queryByRole("link")).toBeNull();
    expect(screen.getByRole("button", { name: "Submit for review" })).toBeVisible();
  },
);
it("says the quotation is being prepared when the campaign has no artwork yet", async () => {
  readyCampaign("approved", { quote_request: { id: "q", request_details: { cars: 5 } } });
  const answer = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string) =>
    path.endsWith("/creatives") ? { data: { items: [] } } : answer(path),
  );
  render(await Page(input));
  expect(nextStep().getByText(/^Terrax Media is preparing your quotation\./)).toBeVisible();
  expect(nextStep().getByRole("link", { name: "Add your artwork" })).toBeVisible();
});
it.each([
  [
    "being prepared",
    {},
    "Terrax Media is preparing your quotation. Replace your artwork while you wait.",
    "Replace your artwork",
  ],
  [
    "agreed outside Cardvert",
    { source: "external_recorded" },
    "Terrax Media is recording the price you agreed with them. Replace your artwork while you wait.",
    "Replace your artwork",
  ],
  [
    "ready",
    undefined,
    "Review your quotation to continue. Replace your artwork too.",
    "Review your quotation",
  ],
])("says artwork was sent back while the price is %s", async (_state, request, words, link) => {
  readyCampaign("approved", {
    quote_request: { id: "q", request_details: { cars: 5 }, ...request },
    ...(request ? {} : { revisions: [{ id: "quote" }] }),
  });
  const answer = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string) =>
    path.endsWith("/creatives")
      ? { data: { items: [{ id: "a", status: "rejected", name: "Art", stored_file_id: null }] } }
      : answer(path),
  );
  render(await Page(input));
  expect(nextStep().getByText(words)).toBeVisible();
  expect(nextStep().getByRole("link", { name: link })).toBeVisible();
});
it("leaves a price agreed outside Cardvert to staff", async () => {
  readyCampaign("approved", {
    quote_request: { id: "q", source: "external_recorded", request_details: { cars: 5 } },
  });
  render(await Page(input));
  expect(
    nextStep().getByText("Terrax Media is recording the price you agreed with them."),
  ).toBeVisible();
  expect(nextStep().queryByRole("link")).toBeNull();
});
it("asks for a budget above zero before review", async () => {
  readyCampaign("draft", {});
  const answer = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string) => {
    const reply = await answer(path);
    return path.endsWith("/campaigns/{campaign_id}")
      ? { data: { ...reply.data, budget_amount: "0.00" } }
      : reply;
  });
  render(await Page(input));
  expect(nextStep().getByRole("link", { name: "Add campaign details" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Submit for review" })).toBeNull();
});
it("asks for a main area before review, not only one to avoid", async () => {
  readyCampaign("draft", {});
  const answer = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string) =>
    path.endsWith("/zones")
      ? {
          data: {
            items: [{ id: "x", name: "Garki", campaign_id: "one", zone_type: "exclusion" }],
            total: 1,
          },
        }
      : answer(path),
  );
  render(await Page(input));
  expect(nextStep().getByRole("link", { name: "Choose your area" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Submit for review" })).toBeNull();
});
it("says an approved campaign's quotation is being prepared, with nothing to ask for", async () => {
  readyCampaign("approved", { quote_request: { id: "q", request_details: { cars: 5 } } });
  render(await Page(input));
  expect(nextStep().getByText("Terrax Media is preparing your quotation.")).toBeVisible();
  expect(nextStep().queryByRole("link")).toBeNull();
  // Right under the hero, not inside a closed section.
  expect(document.querySelector("#quotation")!.closest("details")).toBeNull();
});
it("moves the quotation in with the other details once it is paid", async () => {
  readyCampaign("approved", { ...accepted, amount_owed: "0.00" });
  render(await Page(input));
  expect(document.querySelector("#quotation")!.closest("details")).toHaveAttribute("id", "details");
});
it("offers no quotation step while the campaign is in review", async () => {
  readyCampaign("pending_review", { quote_request: null });
  render(await Page(input));
  expect(
    nextStep().getByText(
      "Terrax Media is checking your campaign. You can’t change its details until they finish. You’ll get a notification.",
    ),
  ).toBeVisible();
  expect(nextStep().queryByRole("link")).toBeNull();
  // Nothing can be changed or cancelled during the review.
  expect(screen.queryByText("Change or cancel")).toBeNull();
  expect(screen.queryByRole("link", { name: /Pay invoice/ })).toBeNull();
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
    "₦600.00 is still to pay. Your campaign can’t start until it is paid in full.",
  ],
  ["active", true, "₦600.00 is still to pay. Cars can’t start new trips until it is paid."],
  ["finished", false, "₦600.00 is still to pay."],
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
  expect(nextStep().getByText("Terrax Media is arranging the next steps.")).toBeVisible();
  expect(nextStep().queryByRole("link")).toBeNull();
});

it("shows until when a refund is given, with the way to an earlier start", async () => {
  readyCampaign("approved", {
    ...accepted,
    amount_owed: "0.00",
    printing_from: "2026-12-28T07:44:00Z",
  });
  render(await Page(input));
  expect(
    nextStep().getByText(
      "Printing can start after 28 Dec 2026, 08:44. You can cancel for a refund until then.",
    ),
  ).toBeVisible();
  expect(nextStep().getByRole("link", { name: "Start production early" })).toHaveAttribute(
    "href",
    "/advertiser/campaigns/one?details=quotation#earlier-start",
  );
});

it("gives the reason a campaign was sent back", async () => {
  readyCampaign("rejected", {});
  const answer = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string) =>
    path === "/api/v1/advertiser/campaigns/{campaign_id}/review-history"
      ? {
          data: {
            items: [
              {
                id: "event",
                new_status: "rejected",
                rejection_reason: "Choose a smaller area.",
                created_at: "2026-12-20T00:00:00Z",
              },
            ],
          },
        }
      : answer(path),
  );
  render(await Page(input));
  expect(
    nextStep().getByText("Terrax Media asked for a change: Choose a smaller area."),
  ).toBeVisible();
  expect(nextStep().queryByText(/artwork needs a change/)).toBeNull();
});

it("says when both the campaign and its artwork were sent back", async () => {
  readyCampaign("rejected", {});
  const answer = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string) =>
    path === "/api/v1/advertiser/campaigns/{campaign_id}/review-history"
      ? {
          data: {
            items: [
              {
                id: "event",
                new_status: "rejected",
                rejection_reason: "Choose a smaller area.",
                created_at: "2026-12-20T00:00:00Z",
              },
            ],
          },
        }
      : path.endsWith("/creatives")
        ? { data: { items: [{ id: "a", status: "rejected", name: "Art", stored_file_id: null }] } }
        : answer(path),
  );
  render(await Page(input));
  expect(
    nextStep().getByText(
      "Terrax Media asked for a change: Choose a smaller area. Your artwork needs a change too.",
    ),
  ).toBeVisible();
  expect(nextStep().getByRole("link", { name: "Replace your artwork" })).toBeVisible();
});

it.each([
  ["draft", "draft", undefined],
  ["rejected", "draft", undefined],
  ["rejected", "rejected", "Replace your artwork"],
  ["approved", "draft", "Send your artwork"],
])("on a %s campaign with %s artwork, points to %s", async (status, art, label) => {
  readyCampaign(status, status === "approved" ? accepted : {});
  const answer = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string) =>
    path.endsWith("/creatives")
      ? { data: { items: [{ id: "art", status: art, name: "Art", stored_file_id: null }] } }
      : answer(path),
  );
  render(await Page(input));
  // Submitting an editable campaign sends its draft artwork too.
  if (label)
    expect(nextStep().getByRole("link", { name: label })).toHaveAttribute(
      "href",
      "#campaign-assets",
    );
  else expect(nextStep().queryByRole("link")).toBeNull();
});

it.each([
  [{ step: "priced" }, [], "See the price for your new design", "#change-design"],
  [
    { step: "awaiting_payment" },
    ["design"],
    "Pay for the new design",
    "/advertiser/billing/one/invoices/design",
  ],
  // The campaign's own invoice comes first.
  [
    { step: "awaiting_payment" },
    ["design", "own"],
    "Pay invoice",
    "/advertiser/billing/one/invoices/own",
  ],
])("says what a new design waits for on a running campaign", async (design, ids, label, href) => {
  readyCampaign("active", {
    ...accepted,
    invoices: ids.map((id) => ({
      ...owedInvoice,
      id,
      currency: "NGN",
      design_change_id: id === "design" ? "change" : null,
    })),
  });
  const answer = mocks.get.getMockImplementation()!;
  mocks.get.mockImplementation(async (path: string) =>
    path.endsWith("/design-changes")
      ? {
          data: {
            items: [{ id: "change", creative_id: "new", quotation: null, ...design }],
            replaceable_creative_ids: [],
          },
        }
      : answer(path),
  );
  render(await Page(input));
  expect(nextStep().getByRole("link", { name: label })).toHaveAttribute("href", href);
});

it.each([
  ["approved", "Your new design was sent back."],
  ["active", "Your new design was sent back."],
  ["paused", "Contact Terrax Media about the next steps. Your new design was sent back."],
])("asks for another design on a %s campaign when the last was sent back", async (status, line) => {
  const sentBack = (replaceable: string[], commercial: object) => {
    readyCampaign(status, { ...accepted, amount_owed: "0.00", ...commercial });
    const answer = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation(async (path: string) =>
      path.endsWith("/design-changes")
        ? {
            data: {
              items: [
                {
                  id: "change",
                  creative_id: "new",
                  quotation: null,
                  step: "closed",
                  closed_as: "sent_back",
                },
              ],
              replaceable_creative_ids: replaceable,
            },
          }
        : answer(path),
    );
  };
  sentBack(["old"], {});
  const first = render(await Page(input));
  expect(nextStep().getByText(line)).toBeVisible();
  expect(nextStep().getByRole("link")).toHaveTextContent("Send another design");
  expect(nextStep().getByRole("link")).toHaveAttribute("href", "#change-design");
  first.unmount();
  // The campaign's own invoice comes first, and nothing is asked that can't be done.
  sentBack(["old"], { invoices: [owedInvoice], amount_owed: "600.00" });
  const owing = render(await Page(input));
  expect(nextStep().getByRole("link")).toHaveTextContent("Pay invoice");
  expect(nextStep().queryByText(/sent back/)).toBeNull();
  owing.unmount();
  sentBack([], {});
  render(await Page(input));
  expect(nextStep().queryByText(/sent back/)).toBeNull();
  expect(nextStep().queryByRole("link", { name: "Send another design" })).toBeNull();
});

it("warns about extra charges only while a paid campaign can still have them", async () => {
  const line = "We'll email you if extra charges take you past your agreed price.";
  readyCampaign("active", { ...accepted, amount_owed: "0.00" });
  const running = render(await Page(input));
  expect(screen.getByText(line)).toBeInTheDocument();
  running.unmount();
  readyCampaign("cancelled", { ...accepted, amount_owed: "0.00" });
  render(await Page(input));
  expect(screen.queryByText(line)).toBeNull();
});

it("links to the campaign's invoices only when it has one", async () => {
  readyCampaign("active", { ...accepted, invoices: [owedInvoice] });
  const paid = render(await Page(input));
  expect(screen.getByRole("link", { name: "Invoices" })).toHaveAttribute(
    "href",
    "/advertiser/billing#campaign-one",
  );
  paid.unmount();
  readyCampaign("draft", {});
  render(await Page(input));
  expect(screen.queryByRole("link", { name: "Invoices" })).toBeNull();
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
  expect(nextStep().getByText("Cancelled")).toBeVisible();
  if (line) expect(nextStep().getByText(line)).toBeVisible();
});

it("doesn't pass a running campaign off as paid when its money can't be read", async () => {
  mocks.get.mockImplementation(async (path: string) => {
    if (path.endsWith("/commercial"))
      throw new ApiError(503, { code: "DOWN", message: "Unavailable" });
    return ready(path);
  });
  render(await Page(input));
  expect(nextStep().getByText(/^We couldn’t check whether anything is left/)).toBeVisible();
});
