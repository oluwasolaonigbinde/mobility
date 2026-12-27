import { render, screen, within } from "@testing-library/react";
import Link from "next/link";
import { isValidElement, type ReactElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({ get: vi.fn(), loadJourney: vi.fn() }));

vi.mock("@/lib/api/client", () => ({ createApiClient: () => ({ GET: mocks.get }) }));
vi.mock("@/lib/auth/session", () => ({ getSessionToken: vi.fn(async () => "token") }));
vi.mock("@/lib/driver/load-campaign-journey", () => ({
  loadDriverCampaignJourney: mocks.loadJourney,
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));

import { VanPreview } from "@/components/brand/van-preview";
import { CampaignMap } from "@/components/campaigns/campaign-map";
import { FreshDriverAuthority } from "@/components/driver/fresh-authority";
import { JobExtension } from "@/components/driver/job-extension";
import { AssignmentActions } from "./assignment-actions";
import { InstallationEvidenceActions } from "./installation-evidence-actions";
import DriverAssignmentsPage from "./page";

const CLIENT = new Set<unknown>([
  AssignmentActions,
  CampaignMap,
  FreshDriverAuthority,
  InstallationEvidenceActions,
  JobExtension,
  Link,
  VanPreview,
]);

/** The props each client component on the page is sent, which end up in the page source. */
function clientProps(node: ReactNode): [unknown, object][] {
  if (Array.isArray(node)) return node.flatMap(clientProps);
  if (!isValidElement(node)) return [];
  const { type, props } = node as ReactElement<{ children?: ReactNode }>;
  if (typeof type === "function" && !CLIENT.has(type))
    return clientProps((type as (props: object) => ReactNode)(props));
  const { children, ...own } = props;
  return [
    ...(CLIENT.has(type) ? [[type, own] as [unknown, object]] : []),
    ...clientProps(children),
  ];
}

describe("DriverAssignmentsPage history availability", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadJourney.mockResolvedValue({
      journey: { status: "not_ready", steps: [], canStart: false, hasCurrentTrip: false },
    });
  });

  it("shows unavailable rather than a successful empty history on provider failure", async () => {
    mocks.get.mockRejectedValue(
      new ApiError(503, { code: "PROVIDER_UNAVAILABLE", message: "provider unavailable" }),
    );

    render(await DriverAssignmentsPage({}));

    expect(screen.getByRole("alert")).toHaveTextContent(
      /^Your jobs couldn't be loaded\s*Try again shortly\./,
    );
    expect(screen.queryByText(/No jobs yet/)).not.toBeInTheDocument();
  });

  function mockJobs(items: unknown[], work_blocks: string[] | Error = []) {
    mocks.get.mockImplementation(async (path?: string) => {
      if (path === "/api/v1/driver/profile") {
        if (work_blocks instanceof Error) throw work_blocks;
        return { data: { work_blocks } };
      }
      if (path === "/api/v1/driver/campaign-assignments/active")
        return { data: { assignment: null, photo_status: "ready" } };
      if (path === "/api/v1/driver/campaign-assignments") return { data: { items } };
      if (path === "/api/v1/driver/installation-evidence/policy") {
        return {
          data: {
            required_views: ["front", "back", "left", "right", "close_up"],
            evidence_validity_hours: 168,
          },
        };
      }
      if (path === "/api/v1/driver/campaign-assignments/{assignment_id}/installation-evidence")
        return { data: { items: [] } };
      throw new Error(`Unexpected request: ${path}`);
    });
  }

  it("explains two live jobs instead of reporting unavailable photo status", async () => {
    mockJobs([]);
    const normal = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation(async (path, options) => {
      if (path === "/api/v1/driver/campaign-assignments/active")
        throw new ApiError(409, {
          code: "MULTIPLE_ACTIVE_ASSIGNMENTS",
          message: "Internal detail",
        });
      return normal(path, options);
    });
    render(await DriverAssignmentsPage({}));
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Two jobs are live on your account. Please contact support so we can fix it.",
    );
    expect(screen.queryByText("Your jobs couldn't be loaded")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Contact Terrax Media" })).toHaveAttribute(
      "href",
      "/driver/help",
    );
  });

  it("explains who assigns offers when there are no jobs", async () => {
    mockJobs([]);

    render(await DriverAssignmentsPage({}));

    expect(
      screen.getByText("No jobs yet. You'll get a notification when Terrax Media offers you one."),
    ).toBeInTheDocument();
  });

  it("says when the driver's fleet isn't active, and never hides jobs over that read", async () => {
    const note = /^Your fleet isn't active right now, so you can't take jobs or start trips\./;
    const empty = "No jobs yet. You'll get a notification when Terrax Media offers you one.";
    mockJobs([], ["fleet_not_active"]);
    const first = render(await DriverAssignmentsPage({}));
    expect(screen.getByText(note)).toBeVisible();
    first.unmount();
    mockJobs([], new Error("down"));
    render(await DriverAssignmentsPage({}));
    expect(screen.queryByText(note)).toBeNull();
    expect(screen.getByText(empty)).toBeVisible();
  });

  it("passes the latest owned rejection reason through to the photo task", async () => {
    mockJobs([
      {
        id: "owned-job",
        status: "accepted",
        offered_at: "2026-10-01T09:00:00Z",
        offer_terms: null,
      },
    ]);
    const normal = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation(async (path, options) =>
      path.endsWith("/installation-evidence")
        ? {
            data: {
              items: [
                { status: "rejected", rejection_reason: "Older revision reason" },
                { status: "rejected", rejection_reason: "Retake the branding close-up." },
              ],
            },
          }
        : normal(path, options),
    );
    render(await DriverAssignmentsPage({}));
    expect(
      screen.getByText("Your photos weren't approved: Retake the branding close-up."),
    ).toBeVisible();
    expect(screen.queryByText(/Older revision reason/)).toBeNull();
    expect(mocks.get).toHaveBeenCalledWith(
      "/api/v1/driver/campaign-assignments/{assignment_id}/installation-evidence",
      { params: { path: { assignment_id: "owned-job" } } },
    );
  });

  it("opens the exact owned job from a notification even beyond the first history page", async () => {
    mockJobs([]);
    const original = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation(async (path, options) =>
      path === "/api/v1/driver/campaign-assignments/{assignment_id}"
        ? {
            data: {
              id: "selected-job",
              campaign_id: "campaign",
              status: "finished",
              offered_at: "2026-09-01T09:00:00Z",
              offer_terms: null,
              campaign: { name: "Named selected campaign" },
              vehicle: { plate_number: "ABC-123", vehicle_type: "sedan" },
            },
          }
        : original(path, options),
    );
    render(
      await DriverAssignmentsPage({
        searchParams: Promise.resolve({ assignment_id: "selected-job" }),
      }),
    );
    // One past job: its own title, already open, and the way back to the rest.
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Past job");
    expect(screen.getByText("Named selected campaign").closest("details")).toHaveAttribute("open");
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
    expect(screen.getByRole("link", { name: "All jobs" })).toHaveAttribute(
      "href",
      "/driver/assignments",
    );
    expect(mocks.get).toHaveBeenCalledWith("/api/v1/driver/campaign-assignments/{assignment_id}", {
      params: { path: { assignment_id: "selected-job" } },
    });
    expect(mocks.get).not.toHaveBeenCalledWith(
      "/api/v1/driver/campaign-assignments",
      expect.anything(),
    );
  });

  it("says a job a link names isn't on the account, and keeps the link when a read fails", async () => {
    const linked = { searchParams: Promise.resolve({ assignment_id: "other-drivers-job" }) };
    mocks.get.mockRejectedValue(
      new ApiError(404, { code: "ASSIGNMENT_NOT_FOUND", message: "Not found" }),
    );
    const missing = render(await DriverAssignmentsPage(linked));
    expect(screen.getByText("This job isn't on your account.")).toBeVisible();
    expect(screen.getByRole("link", { name: "See all jobs" })).toHaveAttribute(
      "href",
      "/driver/assignments",
    );
    missing.unmount();

    mocks.get.mockRejectedValue(new ApiError(503, { code: "UNAVAILABLE", message: "down" }));
    render(await DriverAssignmentsPage(linked));
    expect(screen.getByRole("alert")).toHaveTextContent("Your jobs couldn't be loaded");
    expect(screen.getByRole("link", { name: /try again/i })).toHaveAttribute(
      "href",
      "/driver/assignments?assignment_id=other-drivers-job",
    );
  });

  it("shows a retry when current photo status cannot be checked", async () => {
    mockJobs([]);
    const normalRead = mocks.get.getMockImplementation()!;
    mocks.get.mockImplementation(async (path: string) => {
      if (path === "/api/v1/driver/campaign-assignments/active") {
        throw new ApiError(503, { code: "UNAVAILABLE", message: "Temporarily unavailable" });
      }
      return normalRead(path);
    });
    render(await DriverAssignmentsPage({}));
    expect(screen.getByText("Your jobs couldn't be loaded")).toBeVisible();
    expect(screen.getByRole("link", { name: /try again/i })).toHaveAttribute(
      "href",
      "/driver/assignments",
    );
    expect(screen.queryByText(/No jobs yet/)).not.toBeInTheDocument();
  });

  it("shows concise assignment states without operational explanations", async () => {
    mockJobs([
      {
        id: "00000000-0000-4000-8000-000000000010",
        campaign_id: "00000000-0000-4000-8000-000000000011",
        status: "accepted",
        offered_at: "2026-09-01T09:00:00Z",
        offer_terms: null,
        campaign: { name: "Abuja launch" },
        vehicle: { plate_number: "ABC-123", vehicle_type: "sedan" },
      },
      {
        id: "00000000-0000-4000-8000-000000000012",
        campaign_id: "00000000-0000-4000-8000-000000000013",
        status: "active",
        offered_at: "2026-09-01T09:00:00Z",
        offer_terms: null,
        campaign: { name: "Abuja live" },
        vehicle: { plate_number: "ABC-124", vehicle_type: "sedan" },
      },
    ]);

    render(await DriverAssignmentsPage({}));

    expect(screen.getByText("Accepted")).toBeVisible();
    // The heading above already says a running job is current.
    expect(screen.queryByText("Running")).toBeNull();
    // The photo rule is built in (REQ-208): every current job can send its photos.
    expect(
      screen.getAllByText("Take one photo of each side of the car and a close-up of the advert."),
    ).toHaveLength(2);
    expect(
      screen.queryByText(/can't be sent yet|Contact Terrax Media about the next step/),
    ).toBeNull();
    expect(screen.queryByText(/checks you're still ready/)).not.toBeInTheDocument();
    expect(screen.queryByText(/authority|PWA|independent admin/i)).not.toBeInTheDocument();
  });
  it.each([
    [null, "Start trip"],
    [{ id: "trip" }, "View live trip"],
  ])("sends a driver ready to drive to Track in Home's words (trip %o)", async (trip, name) => {
    const job = {
      id: "00000000-0000-4000-8000-000000000020",
      campaign_id: "00000000-0000-4000-8000-000000000021",
      status: "active",
      offered_at: "2026-09-01T09:00:00Z",
      offer_terms: null,
      campaign: { name: "Abuja live" },
      vehicle: { plate_number: "ABC-125", vehicle_type: "sedan" },
    };
    mocks.get.mockImplementation(async (path?: string) => {
      if (path === "/api/v1/driver/campaign-assignments/active")
        return { data: { assignment: job, photo_status: "ready" } };
      if (path === "/api/v1/driver/campaign-assignments") return { data: { items: [job] } };
      if (path === "/api/v1/driver/installation-evidence/policy")
        return { data: { required_views: ["front"], evidence_validity_hours: 168 } };
      if (path === "/api/v1/driver/campaign-assignments/{assignment_id}/installation-evidence")
        return {
          data: {
            items: [
              {
                id: "e1",
                status: "approved",
                approved_until: null,
                submitted_at: "2026-09-02T09:00:00Z",
                photos: [],
              },
            ],
          },
        };
      if (path === "/api/v1/driver/trips/current") return { data: { trip } };
      throw new Error(`Unexpected request: ${path}`);
    });

    render(await DriverAssignmentsPage({}));

    expect(screen.getByRole("link", { name })).toHaveAttribute("href", "/driver/track");
    expect(screen.queryByText("Installation photos")).toBeNull();
  });
  it("lists the accepted terms in words without the fingerprint or raw JSON (D38c)", async () => {
    mockJobs([
      {
        id: "00000000-0000-4000-8000-000000000014",
        campaign_id: "00000000-0000-4000-8000-000000000015",
        status: "offered",
        offered_at: "2026-09-01T09:00:00Z",
        offer_terms_sha256: "f".repeat(64),
        offer_terms: {
          currency: "NGN",
          payout: {
            revision_id: "r-1",
            formula_version: "payout_v5",
            weekly_amount_naira: "61500.00",
          },
          zones: { target: [{ id: "z-1", name: "Wuse II", wkt: "MULTIPOLYGON EMPTY" }] },
        },
        campaign: { name: "Abuja offer" },
        vehicle: { plate_number: "ABC-125", vehicle_type: "sedan" },
      },
    ]);

    const { container } = render(await DriverAssignmentsPage({}));

    expect(screen.getByText("₦61,500.00 a week")).toBeVisible();
    expect(
      screen.getByText(
        /40 hours in the campaign area\. Fewer hours pay a share\..*usually on Monday/,
      ),
    ).toBeVisible();
    expect(screen.queryByText("Full job terms")).not.toBeInTheDocument();
    expect(container.textContent).not.toMatch(/f{64}|r-1|z-1|MULTIPOLYGON|Technical reference/);
  });

  it("says who is paid for a job only when it's a fleet", async () => {
    const terms = { payout: { formula_version: "payout_v5", weekly_amount_naira: "61500.00" } };
    const job = (id: string, status: string, paid_to: string | null) => ({
      id,
      campaign_id: id,
      status,
      paid_to,
      offered_at: "2026-09-01T09:00:00Z",
      offer_terms: { currency: "NGN", ...terms },
      campaign: { name: id },
      vehicle: { plate_number: "ABC-127" },
    });
    mockJobs([job("own", "accepted", null)]);
    const own = render(await DriverAssignmentsPage({}));
    expect(own.container).not.toHaveTextContent(/Paid to/);
    own.unmount();
    mockJobs([job("fleet", "accepted", "Sunrise Cabs")]);
    render(await DriverAssignmentsPage({}));
    expect(screen.getByText("Paid to Sunrise Cabs. Ask them for your share.")).toBeVisible();
  });

  it("does not display an unset weekly amount as zero", async () => {
    mockJobs([
      {
        id: "blank-rate-job",
        campaign_id: "blank-rate-campaign",
        status: "accepted",
        offered_at: "2026-09-01T09:00:00Z",
        offer_terms: {
          currency: "NGN",
          payout: { formula_version: "payout_v5", weekly_amount_naira: "" },
        },
        campaign: { name: "Rates not supplied" },
        vehicle: { plate_number: "ABC-126" },
      },
    ]);
    render(await DriverAssignmentsPage({}));
    expect(screen.getByText("Pay terms unavailable")).toBeInTheDocument();
    expect(screen.queryByText(/₦/)).not.toBeInTheDocument();
  });

  it("dates finished jobs by the derived campaign end (S23/D118)", async () => {
    mockJobs([
      {
        id: "past-job",
        campaign_id: "campaign",
        status: "finished",
        offered_at: "2026-10-01T09:00:00Z",
        activated_at: "2026-10-02T09:00:00Z",

        offer_terms: null,
        campaign: {
          name: "Finished on its end date",
          start_at: "2026-10-01T09:00:00Z",
          end_at: "2026-10-03T09:00:00Z",
        },
        vehicle: { plate_number: "ABC-123" },
      },
    ]);

    const { container } = render(await DriverAssignmentsPage({}));

    expect(container.querySelector("summary")).toHaveTextContent("Finished 3 Oct 2026, 10:00");
    expect(screen.queryByText("Finished", { exact: true })).not.toBeInTheDocument();
    expect(container.querySelector("summary")).not.toHaveTextContent("Dec 2026");
    expect(screen.getByText("Started 2 Oct 2026")).toBeInTheDocument();
  });

  it("shows the five newest past jobs, then all of them", async () => {
    mockJobs(
      Array.from({ length: 7 }, (_, index) => ({
        id: `past-${index}`,
        campaign_id: "campaign",
        status: "finished",
        offered_at: "2026-09-01T09:00:00Z",
        offer_terms: null,
        ends_at: `2026-10-0${index + 1}T09:00:00Z`,
        campaign: { name: `Past ${index + 1}` },
        vehicle: { plate_number: "ABC-123" },
      })),
    );
    const names = () => screen.getAllByText(/^Past \d$/).map((name) => name.textContent);
    const first = render(await DriverAssignmentsPage({}));
    expect(names()).toEqual(["Past 7", "Past 6", "Past 5", "Past 4", "Past 3"]);
    expect(screen.getByRole("link", { name: "Show all 7" })).toHaveAttribute(
      "href",
      "/driver/assignments?past=all#jobs-past",
    );
    first.unmount();
    render(await DriverAssignmentsPage({ searchParams: Promise.resolve({ past: "all" }) }));
    expect(names()).toHaveLength(7);
    expect(screen.queryByRole("link", { name: /Show all/ })).toBeNull();
  });

  it("tells a driver their job was carried on, and what an offer says about extensions", async () => {
    const job = (over: object) => ({
      campaign_id: "campaign",
      offered_at: "2027-01-01T09:00:00Z",
      offer_terms: null,
      campaign: { name: "Abuja launch", end_at: "2027-02-28T17:00:00Z" },
      vehicle: { plate_number: "ABC-123" },
      ...over,
    });
    mockJobs([
      job({
        id: "00000000-0000-4000-8000-000000000001",
        status: "active",
        ends_at: "2027-02-28T17:00:00Z",
        stopped: false,
        stop_option: { stops_at: "2027-01-31T17:00:00Z", until: "2027-01-15T08:00:00Z" },
        car_design: { id: "old", creative_type: "image" },
        new_design: { id: "new", creative_type: "image" },
      }),
      job({
        id: "00000000-0000-4000-8000-000000000002",
        status: "offered",
        offer_terms: {},
        offer_terms_sha256: "f".repeat(64),
      }),
    ]);

    render(await DriverAssignmentsPage({}));

    expect(screen.getByText(/This campaign now runs to 28 February/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Stop on 31 January, 18:00 instead" }),
    ).toBeInTheDocument();
    // A new design under way shows on the same card.
    expect(screen.getAllByText("The new design")).toHaveLength(2);
    // The agreed way to stop replaces leaving at once.
    expect(screen.queryByRole("button", { name: "Stop this job" })).not.toBeInTheDocument();
    expect(
      screen.getAllByText(
        "If the campaign is extended, your job continues. You can choose to stop on your original date.",
      ),
    ).toHaveLength(1);
  });

  it("lists running jobs first, then accepted jobs by campaign start, undated last", async () => {
    const job = (id: string, status: string, start_at?: string) => ({
      id,
      campaign_id: `campaign-${id}`,
      status,
      offered_at: "2026-09-01T09:00:00Z",
      offer_terms: null,
      campaign: { name: `Job ${id}`, ...(start_at ? { start_at } : {}) },
      vehicle: { plate_number: "ABC-130" },
    });
    mockJobs([
      job("late", "accepted", "2027-03-01T08:00:00Z"),
      job("undated-1", "accepted"),
      job("live-1", "active", "2027-05-01T08:00:00Z"),
      job("early", "accepted", "2027-01-01T08:00:00Z"),
      job("live-2", "active", "2026-01-01T08:00:00Z"),
      job("early-twin", "accepted", "2027-01-01T08:00:00Z"),
      job("undated-2", "accepted"),
    ]);

    render(await DriverAssignmentsPage({}));

    const currentSection = screen.getByRole("region", { name: "Current" });
    expect(
      within(currentSection)
        .getAllByRole("heading", { level: 3, name: /^Job / })
        .map((heading) => heading.textContent),
    ).toEqual([
      "Job live-1",
      "Job live-2",
      "Job early",
      "Job early-twin",
      "Job late",
      "Job undated-1",
      "Job undated-2",
    ]);
  });

  it("sends no offer terms to the browser with any job", async () => {
    mockJobs(
      ["offered", "accepted", "active", "finished"].map((status) => ({
        id: status,
        status,
        offered_at: "2026-09-01T09:00:00Z",
        offer_terms: { payout: { formula_version: "private-terms" } },
        offer_terms_sha256: "private-terms-hash",
        car_design: { id: "old", creative_type: "image" },
        new_design: { id: "new", creative_type: "image" },
      })),
    );
    const sent = clientProps(await DriverAssignmentsPage({}));
    const types = sent.map(([type]) => type);
    expect(types).toContain(AssignmentActions);
    expect(types).toContain(InstallationEvidenceActions);
    expect(JSON.stringify(sent.map(([, props]) => props))).not.toMatch(/offer_terms|private-terms/);
  });

  it("shows the agreed weekly pay, dates and areas, and no other terms", async () => {
    mockJobs([
      {
        id: "00000000-0000-4000-8000-000000000020",
        campaign_id: "00000000-0000-4000-8000-000000000021",
        status: "offered",
        offered_at: "2026-09-01T09:00:00Z",
        expires_at: "2026-10-01T09:00:00Z",
        offer_terms_sha256: "f".repeat(64),
        offer_terms: {
          currency: "NGN",
          campaign_window_start_at: "2026-10-01T08:00:00+00:00",
          campaign_window_end_at: "2026-12-01T08:00:00+00:00",
          service_area: { areas: [{ id: "wuse_ii", name: "Wuse II" }] },
          creative: { name: "Launch artwork" },
          zones: { target: [{ id: "z1", name: "Wuse II" }], exclusion: [] },
          payout: { formula_version: "payout_v5", weekly_amount_naira: "61500.00" },
          eligibility: { stationary_window_seconds: 300, max_ping_gap_seconds: 120 },
        },
        campaign: {
          name: "Abuja routes",
          start_at: "2027-01-01T08:00:00Z",
          end_at: "2027-02-01T08:00:00Z",
        },
        vehicle: { plate_number: "ABC-125", vehicle_type: "sedan" },
      },
    ]);

    render(await DriverAssignmentsPage({}));

    expect(screen.getByText("₦61,500.00 a week")).toBeVisible();
    expect(
      screen.getByText(
        /40 hours in the campaign area\. Fewer hours pay a share\..*usually on Monday/,
      ),
    ).toBeVisible();
    expect(screen.getByText("Wuse II")).toBeVisible();
    expect(screen.getByText(/1 Oct 2026.*1 Dec 2026/)).toBeVisible();
    expect(screen.queryByText(/1 Jan 2027|1 Feb 2027/)).toBeNull();
    expect(screen.getByText("Answer by Thu 1 Oct, 10:00.")).toBeVisible();
    expect(screen.queryByText("Currency: NGN")).not.toBeInTheDocument();
    expect(screen.queryByText(/target · \d+ exclusion/)).not.toBeInTheDocument();
  });
});
