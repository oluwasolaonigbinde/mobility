import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Reports } from "./report-list";

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const fetchMock = vi.fn();
const campaigns = [
  { id: "campaign", name: "Lagos launch", start: "2026-09-01", end: "2026-12-01" },
];
const defaults = {
  title: "Reports",
  campaigns,
  noCampaigns: "You can create a report once a campaign has started.",
  today: "2026-10-21",
  offset: 0,
  sessionScope: "owner:company",
};
const empty = { items: [], total: 0, offset: 0, limit: 25 };
let client: QueryClient;

function show(props: Partial<ComponentProps<typeof Reports>> = {}) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Reports {...defaults} {...props} />
    </QueryClientProvider>,
  );
}
const report = {
  id: "issued",
  kind: "issued",
  status: "ready",
  start_date: "2026-10-01",
  end_date: "2026-10-07",
  timezone: "Africa/Lagos",
  campaigns: [{ id: "campaign", name: "Lagos launch" }],
  version: 1,
  legacy: true,
  created_at: "2026-10-08T00:00:00Z",
  ready_at: "2026-10-08T00:00:00Z",
  error: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  sessionStorage.clear();
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockResolvedValue(new Response(JSON.stringify(empty)));
});
it("offers the last seven finished days, since today's figures aren't ready", async () => {
  show();
  await screen.findByText("No reports yet.");
  expect(screen.getByLabelText("To")).toHaveAttribute("max", "2026-10-20");
  expect(screen.getByLabelText("From")).toHaveAttribute("max", "2026-10-20");
  expect(screen.getByLabelText("To")).toHaveValue("2026-10-20");
  expect(screen.getByLabelText("To")).toHaveAccessibleDescription("Up to yesterday");
  expect(screen.getByLabelText("From")).toHaveValue("2026-10-14");
});
it.each([
  ["just started", "2026-10-18", "2026-12-01", "2026-10-18", "2026-10-20"],
  ["finished", "2026-09-01", "2026-10-05", "2026-09-29", "2026-10-05"],
])("keeps the dates inside a campaign that has %s", async (_what, start, end, from, to) => {
  show({ campaignId: "campaign", campaigns: [{ id: "campaign", name: "Lagos", start, end }] });
  await screen.findByText("No reports yet.");
  expect(screen.getByLabelText("From")).toHaveValue(from);
  expect(screen.getByLabelText("To")).toHaveValue(to);
  // Its own tab needs no choice of campaign.
  expect(screen.queryByLabelText("Campaign")).toBeNull();
});
afterEach(() => {
  cleanup();
  client?.clear();
  vi.unstubAllGlobals();
});

it("shows the empty state and clearly explains charts, estimates and withheld results", async () => {
  fetchMock.mockImplementation(async () => Response.json(empty));
  show();
  expect(await screen.findByText("No reports yet.")).toBeInTheDocument();
  const privacy = screen.getByText(
    "Views are estimates. To protect drivers' privacy, we only show a result when at least three cars drove, and only for finished days. A hidden result is not zero.",
  );
  // Outside the form, which most people never open.
  expect(privacy.closest("form")).toBeNull();
  expect(screen.queryByText(/ROI|CTR|budget figures|money figures/)).not.toBeInTheDocument();
});

it("shows the reports first, with the form behind its button", async () => {
  fetchMock.mockImplementation(async () =>
    Response.json({ ...empty, total: 1, items: [{ ...report, version: 2 }] }),
  );
  show();
  expect(await screen.findByRole("heading", { name: "Lagos launch" })).toBeInTheDocument();
  expect(screen.getByText("Updated")).toBeInTheDocument();
  expect(screen.queryByLabelText("From")).toBeNull();
  expect(screen.queryByRole("navigation", { name: "Pagination" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Create a report" }));
  expect(screen.getByLabelText("From")).toBeEnabled();
});

it("keeps the page of a long list in the address", async () => {
  fetchMock.mockImplementation(async () =>
    Response.json({ items: [report], total: 60, offset: 25, limit: 25 }),
  );
  show({ offset: 25 });
  expect(await screen.findByRole("link", { name: "Previous" })).toHaveAttribute(
    "href",
    "/advertiser/reports",
  );
  expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
    "href",
    "/advertiser/reports?offset=50",
  );
  expect(String(fetchMock.mock.calls[0]![0])).toContain("offset=25");
});

it("says why no report can be made yet instead of a dead button", async () => {
  show({ campaigns: [] });
  expect(
    await screen.findByText("You can create a report once a campaign has started."),
  ).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /report/i })).toBeNull();
});

it("shows the reason a report was refused, and lets the dates be changed", async () => {
  const reason = "Choose fewer campaigns or a shorter reporting period.";
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
    init?.method === "POST"
      ? Response.json({ error: { message: reason } }, { status: 422 })
      : Response.json(empty),
  );
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Create report" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(reason);
  expect(screen.getByRole("button", { name: "Create report" })).toBeEnabled();
  expect(screen.getByLabelText("From")).toBeEnabled();
});

it("keeps the form locked in server HTML so dates typed before the page is ready aren't lost", () => {
  const client = new QueryClient();
  client.setQueryData(["campaign-reports", "owner:company", undefined, 0], empty);
  const html = renderToString(
    <QueryClientProvider client={client}>
      <Reports {...defaults} />
    </QueryClientProvider>,
  );
  const form = document.createElement("div");
  form.innerHTML = html;
  const controls = form.querySelectorAll("select, input, button");
  expect(controls).toHaveLength(4);
  for (const control of controls) expect(control).toBeDisabled();
});

it("sends the selected Nigeria dates and one campaign", async () => {
  const sent: Record<string, unknown>[] = [];
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      sent.push(JSON.parse(String(init.body)));
      return Response.json({ id: "report" }, { status: 202 });
    }
    return Response.json(empty);
  });
  show();
  await screen.findByText("No reports yet.");
  fireEvent.change(screen.getByLabelText("Campaign"), { target: { value: "campaign" } });
  fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-10-19" } });
  fireEvent.click(screen.getByRole("button", { name: "Create report" }));
  await screen.findByText(/Report requested/);
  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    start_date: "2026-10-19",
    end_date: "2026-10-20",
    campaign_id: "campaign",
  });
  expect(sent[0]?.client_request_id).toMatch(/^[\da-f-]{36}$/);
});

it("checks an uncertain response with the identical request instead of making a second report", async () => {
  const sent: unknown[] = [];
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") {
      sent.push(JSON.parse(String(init.body)));
      if (sent.length === 1) throw new Error("Connection lost; check the request");
      return Response.json({ id: "report" }, { status: 202 });
    }
    return Response.json(empty);
  });
  show();
  await screen.findByText("No reports yet.");
  fireEvent.click(screen.getByRole("button", { name: "Create report" }));
  await screen.findByRole("button", { name: "Check if it went through" });
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Your last request may not have gone through.",
  );
  expect(screen.getByLabelText("From")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Check if it went through" }));
  await screen.findByText(/Report requested/);
  expect(sent).toHaveLength(2);
  expect(sent[1]).toEqual(sent[0]);
});

it("offers both immutable downloads when ready and retains the old-issued identity", async () => {
  fetchMock.mockImplementation(async () => Response.json({ ...empty, total: 1, items: [report] }));
  show();
  // Each download says which report it belongs to.
  const named = "Lagos launch, 1 Oct 2026 to 7 Oct 2026";
  expect(await screen.findByRole("link", { name: `Spreadsheet (CSV), ${named}` })).toHaveAttribute(
    "href",
    "/api/advertiser/reports/issued/download?format=csv&legacy=true",
  );
  expect(screen.getByRole("link", { name: `PDF, ${named}` })).toHaveAttribute(
    "href",
    "/api/advertiser/reports/issued/download?format=pdf&legacy=true",
  );
  expect(screen.getByText("Issued report")).toBeInTheDocument();
  expect(screen.getByText("1 Oct 2026 to 7 Oct 2026")).toBeInTheDocument();
});

it("has a retry state when the report list is unavailable", async () => {
  fetchMock.mockImplementation(async () => new Response("Unavailable", { status: 503 }));
  show();
  await screen.findByText("Reports couldn't be loaded.");
  fetchMock.mockImplementation(async () => Response.json(empty));
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await waitFor(() => expect(screen.getByText("No reports yet.")).toBeInTheDocument());
});

it("restores only this login and company's uncertain request after a reload", async () => {
  const pending = {
    client_request_id: "8a9c3e00-6c6e-4000-9000-8b5793500001",
    start_date: "2026-10-12",
    end_date: "2026-10-18",
    campaign_id: "campaign",
  };
  sessionStorage.setItem("campaign-report-request:owner:company:all", JSON.stringify(pending));
  sessionStorage.setItem(
    "campaign-report-request:other:company:all",
    JSON.stringify({
      ...pending,
      client_request_id: "another-user-request",
    }),
  );
  fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") return Response.json({ id: "report" }, { status: 202 });
    return Response.json(empty);
  });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Check if it went through" }));
  await screen.findByText(/Report requested/);
  const post = fetchMock.mock.calls.find((call) => call[1]?.method === "POST");
  expect(JSON.parse(String(post?.[1]?.body))).toEqual(pending);
  expect(sessionStorage.getItem("campaign-report-request:owner:company:all")).toBeNull();
  expect(sessionStorage.getItem("campaign-report-request:other:company:all")).toContain(
    "another-user-request",
  );
});
