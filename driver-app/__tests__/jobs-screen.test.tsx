jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);
jest.mock("../src/platform/files", () => ({
  pickPhoto: jest.fn(),
  sha256File: jest.fn(async () => "ab".repeat(32)),
  storageFetch: jest.fn(async () => ({ ok: true })),
  artworkFetch: jest.fn(),
  writeArtworkFile: jest.fn(),
  openInPhoneViewer: jest.fn(),
  expoTempFiles: { deleteFile: jest.fn(), emptyFolder: jest.fn() },
}));
jest.mock("../src/platform/expo", () => {
  let n = 0;
  const values = new Map<string, string>();
  return {
    expoRandom: {
      randomUUID: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
    },
    expoSecrets: {
      getItem: async (key: string) => values.get(key) ?? null,
      setItem: async (key: string, value: string) => void values.set(key, value),
      deleteItem: async (key: string) => void values.delete(key),
    },
  };
});
jest.mock("../src/jobs/artwork", () => ({
  ...jest.requireActual("../src/jobs/artwork"),
  downloadJobArtwork: jest.fn(async () => null),
}));
jest.mock("../src/jobs/photo-upload", () => ({
  ...jest.requireActual("../src/jobs/photo-upload"),
  uploadPhoto: jest.fn(),
  submitInstallationPhotos: jest.fn(),
}));

import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { useNavigation, useRoute, type NavigationProp, type ParamListBase } from "@react-navigation/native";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react-native";
import { AppState, Text, type AppStateStatus } from "react-native";
import { ApiError } from "@web/lib/api/errors";
import { downloadJobArtwork } from "../src/jobs/artwork";
import { submitInstallationPhotos, uploadPhoto } from "../src/jobs/photo-upload";
import { setTempFileSystem, trackTempFile, trackedTempFiles, purgeTempFiles } from "../src/jobs/temp-files";
import { openInPhoneViewer, pickPhoto, writeArtworkFile } from "../src/platform/files";
import { JobsScreen } from "../src/screens/JobsScreen";
import { APP_COPY } from "../src/screens/app-copy";
import { api, resetHooks, setSession, wrap } from "./helpers/screen-hooks";

/**
 * The website's Jobs page tests (`driver/(portal)/assignments/page.test.tsx`,
 * `assignment-actions.test.tsx`, `installation-evidence-actions.test.tsx`), ported to
 * the app's Jobs screen, plus the app's own photo, artwork and temporary-file rules.
 */

const upload = uploadPhoto as jest.Mock;
const submit = submitInstallationPhotos as jest.Mock;
const pick = pickPhoto as jest.Mock;
const artwork = downloadJobArtwork as jest.Mock;
const fs = { deleteFile: jest.fn(), emptyFolder: jest.fn() };

const ASSIGNMENT_ID = "00000000-0000-4000-8000-000000000001";
const TAKE = "Take one photo of each side of the car and a close-up of the advert.";
const RULE =
  "40 hours in the campaign area. Fewer hours pay a share. More hours pay nothing extra. Paid every week, usually on Monday, for the week that ended on Sunday.";
const LIST = "/api/v1/driver/campaign-assignments";
const ONE = "/api/v1/driver/campaign-assignments/{assignment_id}";
const ACTIVE = "/api/v1/driver/campaign-assignments/active";
const PROFILE = "/api/v1/driver/profile";
const POLICY = "/api/v1/driver/installation-evidence/policy";
const HISTORY = "/api/v1/driver/campaign-assignments/{assignment_id}/installation-evidence";
const FIVE_VIEWS = ["front", "back", "left", "right", "close_up"];

type Get = (path: string, options?: unknown) => Promise<unknown>;

function mockJobs(
  items: unknown[],
  {
    views = FIVE_VIEWS,
    history = [] as unknown[],
    active = { assignment: null, photo_status: "ready" },
    blocks = [] as string[],
    onboarding = "active",
    trip = null as unknown,
  } = {},
) {
  const get: Get = async (path) => {
    if (path === PROFILE) return { data: { work_blocks: blocks, onboarding_status: onboarding } };
    if (path === ACTIVE) return { data: active };
    if (path === "/api/v1/driver/trips/current") return { data: { trip } };
    if (path === LIST) return { data: { items } };
    if (path === POLICY) return { data: { required_views: views, evidence_validity_hours: 168 } };
    if (path === HISTORY) return { data: { items: history } };
    throw new Error(`Unexpected request: ${path}`);
  };
  api.GET.mockImplementation(get);
  return get;
}

/** Every piece of text on screen, in order (the rendered tree's own strings). */
function allText(): string {
  const parts: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node === "string") parts.push(node);
    else if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === "object" && "children" in node) walk((node as { children: unknown }).children);
  };
  walk(screen.toJSON());
  return parts.join(" ");
}

const escape = (value: string) => new RegExp(value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));

const Stack = createNativeStackNavigator();
function Elsewhere() {
  const route = useRoute();
  const params = route.params as { screen?: string } | undefined;
  return <Text>{`route:${route.name}${params?.screen ? `/${params.screen}` : ""}`}</Text>;
}

/** The Jobs screen's navigation, so a test can leave it and come back. */
let jobsNavigation: NavigationProp<ParamListBase>;
function TrackedJobs() {
  jobsNavigation = useNavigation();
  return <JobsScreen />;
}

function renderJobs(params?: { assignmentId?: string }) {
  return render(
    wrap(
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        <Stack.Screen name="Jobs" component={TrackedJobs} initialParams={params} />
        <Stack.Screen name="Portal" component={Elsewhere} />
      </Stack.Navigator>,
    ),
  );
}

const job = (patch: Record<string, unknown> = {}) => ({
  id: ASSIGNMENT_ID,
  campaign_id: "00000000-0000-4000-8000-000000000011",
  status: "accepted",
  offered_at: "2026-09-01T09:00:00Z",
  offer_terms: null,
  car_design: null,
  new_design: null,
  campaign: { name: "Abuja launch" },
  vehicle: { plate_number: "ABC-123", vehicle_type: "sedan" },
  ...patch,
});

const photo = (view: string) => ({
  uri: `file:///cache/ImagePicker/${view}.jpg`,
  name: `${view}.jpg`,
  type: "image/jpeg",
  size: 1000,
});

beforeEach(() => {
  resetHooks();
  purgeTempFiles();
  setTempFileSystem(fs);
  fs.deleteFile.mockReset();
  fs.emptyFolder.mockReset();
  upload.mockReset();
  submit.mockReset().mockResolvedValue(undefined);
  artwork.mockReset().mockResolvedValue(null);
  (openInPhoneViewer as jest.Mock).mockReset();
  (writeArtworkFile as jest.Mock).mockReset();
  pick.mockReset().mockImplementation(async () => {
    const next = photo(`shot-${pick.mock.calls.length}`);
    trackTempFile(next.uri, "photos");
    return { photo: next };
  });
});
afterAll(() => setTempFileSystem(null));

describe("Jobs page (web page.test.tsx)", () => {
  it("shows unavailable rather than a successful empty history on provider failure", async () => {
    api.GET.mockRejectedValue(
      new ApiError(503, {
        code: "PROVIDER_UNAVAILABLE",
        message: "provider unavailable",
      }),
    );
    await renderJobs();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/Your jobs couldn't be loaded\s*Try again shortly\./);
    expect(screen.queryByText(/No jobs yet/)).toBeNull();
  });

  it("explains two live jobs instead of reporting unavailable photo status", async () => {
    const normal = mockJobs([]);
    api.GET.mockImplementation(async (path: string, options: unknown) => {
      if (path === ACTIVE)
        throw new ApiError(409, { code: "MULTIPLE_ACTIVE_ASSIGNMENTS", message: "Internal detail" });
      return normal(path, options);
    });
    await renderJobs();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Two jobs are live on your account. Please contact support so we can fix it.",
    );
    expect(screen.queryByText("Your jobs couldn't be loaded")).toBeNull();
    expect(screen.getByRole("link", { name: "Contact Terrax Media" })).toBeTruthy();
  });

  it("explains who assigns offers when there are no jobs", async () => {
    mockJobs([]);
    await renderJobs();
    expect(await screen.findByText("No jobs yet. You'll get a notification when Terrax Media offers you one.")).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith(LIST, {
      params: { query: { limit: 50 } },
    });
  });

  it("passes the latest owned rejection reason through to the photo task", async () => {
    mockJobs([job({ id: ASSIGNMENT_ID })], {
      history: [
        { status: "rejected", rejection_reason: "Older revision reason" },
        {
          status: "rejected",
          rejection_reason: "Retake the branding close-up.",
        },
      ],
    });
    await renderJobs();
    expect(await screen.findByText("Your photos weren't approved: Retake the branding close-up.")).toBeTruthy();
    expect(screen.queryByText(/Older revision reason/)).toBeNull();
    expect(api.GET).toHaveBeenCalledWith(HISTORY, { params: { path: { assignment_id: ASSIGNMENT_ID } } });
  });

  it("opens the exact owned job from a notification even beyond the first history page", async () => {
    const original = mockJobs([]);
    api.GET.mockImplementation(async (path: string, options: unknown) =>
      path === ONE
        ? { data: job({ id: ASSIGNMENT_ID, status: "finished", campaign: { name: "Named selected campaign" } }) }
        : original(path, options),
    );
    await renderJobs({ assignmentId: ASSIGNMENT_ID });
    expect(await screen.findByText("Named selected campaign")).toBeTruthy();
    // One past job: its own title, already open.
    expect(screen.getByRole("header", { name: "Past job" })).toBeTruthy();
    expect(screen.queryByText("Past jobs")).toBeNull();
    expect(screen.getByText("Car ABC-123")).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith(ONE, { params: { path: { assignment_id: ASSIGNMENT_ID } } });
    expect(api.GET).not.toHaveBeenCalledWith(LIST, expect.anything());
    await fireEvent.press(screen.getByRole("link", { name: "All jobs" }));
    expect(await screen.findByText("route:Portal/Jobs")).toBeTruthy();
  });

  it("says a job a link names isn't on the account, and offers a retry when a read fails", async () => {
    api.GET.mockRejectedValue(new ApiError(404, { code: "ASSIGNMENT_NOT_FOUND", message: "Not found" }));
    const missing = await renderJobs({ assignmentId: ASSIGNMENT_ID });
    expect(await screen.findByText("This job isn't on your account.")).toBeTruthy();
    expect(screen.getByRole("link", { name: "See all jobs" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "All jobs" })).toBeNull();
    await missing.unmount();
    api.GET.mockRejectedValue(new ApiError(503, { code: "UNAVAILABLE", message: "down" }));
    await renderJobs({ assignmentId: ASSIGNMENT_ID });
    expect(await screen.findByRole("alert")).toHaveTextContent(escape("Your jobs couldn't be loaded"));
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("shows a retry when current photo status cannot be checked", async () => {
    const normal = mockJobs([]);
    let failing = true;
    api.GET.mockImplementation(async (path: string, options: unknown) => {
      if (path === ACTIVE && failing)
        throw new ApiError(503, {
          code: "UNAVAILABLE",
          message: "Temporarily unavailable",
        });
      return normal(path, options);
    });
    await renderJobs();
    expect(await screen.findByText("Your jobs couldn't be loaded")).toBeTruthy();
    expect(screen.queryByText(/No jobs yet/)).toBeNull();
    failing = false;
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(/No jobs yet/)).toBeTruthy();
  });

  it("shows photo status unavailable when the current job's photo task can't be read", async () => {
    mockJobs([], {
      active: { assignment: job(), photo_status: "unavailable" } as never,
    });
    await renderJobs();
    expect(await screen.findByText("Your jobs couldn't be loaded")).toBeTruthy();
  });

  it.each([POLICY, HISTORY])("shows no job when %s can't be read", async (failing) => {
    const normal = mockJobs([job()]);
    api.GET.mockImplementation(async (path: string, options: unknown) => {
      if (path === failing) throw new TypeError("Network request failed");
      return normal(path, options);
    });
    await renderJobs();
    expect(await screen.findByRole("alert")).toHaveTextContent(escape("Your jobs couldn't be loaded"));
    expect(screen.queryByText("Abuja launch")).toBeNull();
  });

  it("shows concise assignment states without operational explanations", async () => {
    mockJobs([
      job({ id: "00000000-0000-4000-8000-000000000010", status: "accepted", campaign: { name: "Abuja launch" } }),
      job({ id: "00000000-0000-4000-8000-000000000012", status: "active", campaign: { name: "Abuja live" } }),
    ]);
    await renderJobs();
    expect(await screen.findByText("Accepted")).toBeTruthy();
    // The heading above already says a running job is current.
    expect(screen.queryByText("Running")).toBeNull();
    expect(screen.getAllByText(TAKE)).toHaveLength(2);
    const text = allText();
    expect(text).not.toMatch(/can't be sent yet|Contact Terrax Media about the next step/);
    expect(text).not.toMatch(/checks you're still ready/);
    expect(text).not.toMatch(/authority|PWA|independent admin/i);
  });

  it("lists the accepted terms in words without the fingerprint or raw JSON (D38c)", async () => {
    mockJobs([
      job({
        id: "00000000-0000-4000-8000-000000000014",
        status: "offered",
        offer_terms_sha256: "f".repeat(64),
        offer_terms: {
          currency: "NGN",
          payout: {
            revision_id: "r-1",
            formula_version: "payout_v5",
            weekly_amount_naira: "61500.00",
          },
          zones: {
            target: [{ id: "z-1", name: "Wuse II", wkt: "MULTIPOLYGON EMPTY" }],
          },
        },
        campaign: { name: "Abuja offer" },
      }),
    ]);
    await renderJobs();
    expect(await screen.findByText("₦61,500.00 a week")).toBeTruthy();
    expect(screen.getByText(escape(RULE))).toBeTruthy();
    expect(screen.queryByText("Full job terms")).toBeNull();
    expect(allText()).not.toMatch(/f{64}|r-1|z-1|MULTIPOLYGON|Technical reference/);
    expect(screen.queryByText("Offer")).toBeNull();
  });

  it.each([[null], ["Sunrise Cabs"]])(
    "says who is paid for a job only when it's a fleet: %s",
    async (paid_to) => {
      mockJobs([
        job({
          status: "accepted",
          paid_to,
          offer_terms: {
            currency: "NGN",
            payout: {
              formula_version: "payout_v5",
              weekly_amount_naira: "61500.00",
            },
          },
        }),
      ]);
      await renderJobs();
      await screen.findByText(/a week$/);
      expect(Boolean(screen.queryByText("Paid to Sunrise Cabs. Ask them for your share."))).toBe(
        Boolean(paid_to),
      );
      expect(screen.queryAllByText(/Paid to/)).toHaveLength(paid_to ? 1 : 0);
    },
  );

  it("says when the driver's fleet isn't active, and never hides jobs over that read", async () => {
    const note = "Your fleet isn't active right now, so you can't take jobs or start trips. Ask them about it.";
    const empty = "No jobs yet. You'll get a notification when Terrax Media offers you one.";
    mockJobs([], { blocks: ["fleet_not_active"] });
    const first = await renderJobs();
    expect(await screen.findByText(note)).toBeTruthy();
    await first.unmount();
    const read = mockJobs([]);
    api.GET.mockImplementation(async (path: string) => {
      if (path === PROFILE) throw new Error("down");
      return read(path);
    });
    await renderJobs();
    expect(await screen.findByText(empty)).toBeTruthy();
    expect(screen.queryByText(note)).toBeNull();
  });

  it("tells a driver without jobs what keeps them from one, and leads to the fix", async () => {
    mockJobs([], { blocks: ["licence_expired"] });
    const first = await renderJobs();
    expect(await screen.findByText(/licence has expired/)).toBeTruthy();
    expect(screen.queryByText(/No jobs yet/)).toBeNull();
    await fireEvent.press(screen.getByRole("link", { name: "See your documents" }));
    expect(await screen.findByText("route:Portal/Profile")).toBeTruthy();
    await first.unmount();
    mockJobs([], { onboarding: "suspended" });
    await renderJobs();
    expect(await screen.findByText("Your account is suspended, so you can't take jobs.")).toBeTruthy();
  });

  it("does not display an unset weekly amount as zero", async () => {
    mockJobs([
      job({
        status: "accepted",
        offer_terms: { currency: "NGN", payout: { formula_version: "payout_v5", weekly_amount_naira: "" } },
      }),
    ]);
    await renderJobs();
    expect(await screen.findByText("Pay terms unavailable")).toBeTruthy();
    expect(screen.queryByText(/₦/)).toBeNull();
  });

  it("dates finished jobs by the derived campaign end (S23/D118)", async () => {
    mockJobs([
      job({
        status: "finished",
        offered_at: "2026-10-01T09:00:00Z",
        activated_at: "2026-10-02T09:00:00Z",
        campaign: {
          name: "Finished on its end date",
          start_at: "2026-10-01T09:00:00Z",
          end_at: "2026-10-03T09:00:00Z",
        },
      }),
    ]);
    await renderJobs();
    expect(await screen.findByText("Finished 3 Oct 2026, 10:00")).toBeTruthy();
    expect(screen.queryByText("Finished", { exact: true })).toBeNull();
    expect(screen.queryByText(/Dec 2026/)).toBeNull();
    expect(screen.getByText("Past jobs")).toBeTruthy();
    await fireEvent.press(screen.getByText("Finished on its end date"));
    expect(screen.getByText("Started 2 Oct 2026")).toBeTruthy();
  });

  it("shows the five newest past jobs, then all of them", async () => {
    mockJobs(
      Array.from({ length: 7 }, (_, index) =>
        job({
          id: `00000000-0000-4000-8000-00000000000${index}`,
          status: "finished",
          ends_at: `2026-10-0${index + 1}T09:00:00Z`,
          campaign: { name: `Past ${index + 1}` },
        }),
      ),
    );
    await renderJobs();
    await screen.findByText("Past 7");
    const names = () => screen.getAllByText(/^Past \d$/).map((name) => name.props.children);
    expect(names()).toEqual(["Past 7", "Past 6", "Past 5", "Past 4", "Past 3"]);
    await fireEvent.press(screen.getByRole("button", { name: "Show all 7" }));
    expect(names()).toHaveLength(7);
    expect(screen.queryByRole("button", { name: /Show all/ })).toBeNull();
  });

  it("shows an unended past job's chip and when it began", async () => {
    mockJobs([
      job({
        status: "expired",
        accepted_at: "2026-10-04T09:00:00Z",
        expired_at: undefined,
      }),
    ]);
    await renderJobs();
    expect(await screen.findByText("Accepted 4 Oct 2026")).toBeTruthy();
    expect(screen.getByText("Expired")).toBeTruthy();
  });

  it("lists running jobs first, then accepted jobs by campaign start, undated last", async () => {
    let n = 0;
    const one = (id: string, status: string, start_at?: string) =>
      job({
        id: `00000000-0000-4000-8000-0000000000${String(++n).padStart(2, "0")}`,
        status,
        campaign: { name: `Job ${id}`, ...(start_at ? { start_at } : {}) },
      });
    mockJobs([
      one("late", "accepted", "2027-03-01T08:00:00Z"),
      one("undated-1", "accepted"),
      one("live-1", "active", "2027-05-01T08:00:00Z"),
      one("early", "accepted", "2027-01-01T08:00:00Z"),
      one("live-2", "active", "2026-01-01T08:00:00Z"),
      one("early-twin", "accepted", "2027-01-01T08:00:00Z"),
      one("undated-2", "accepted"),
    ]);
    await renderJobs();
    await screen.findByText("Current");
    expect(
      screen
        .getAllByRole("header")
        .map((heading) => heading.props.children)
        .filter((name) => typeof name === "string" && name.startsWith("Job ")),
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

  it("shows the agreed weekly pay, dates and areas, and no other terms", async () => {
    mockJobs([
      job({
        status: "offered",
        expires_at: "2026-10-01T09:00:00Z",
        offer_terms_sha256: "a".repeat(64),
        offer_terms: {
          currency: "NGN",
          campaign_window_start_at: "2026-10-01T08:00:00+00:00",
          campaign_window_end_at: "2026-12-01T08:00:00+00:00",
          service_area: { city: "Abuja" },
          creative: { name: "Launch artwork" },
          zones: { target: [{ id: "z1", name: "Wuse II" }], exclusion: [] },
          payout: {
            formula_version: "payout_v5",
            weekly_amount_naira: "61500.00",
          },
          eligibility: {
            stationary_window_seconds: 300,
            max_ping_gap_seconds: 120,
          },
        },
        campaign: { name: "Abuja routes", start_at: "2027-01-01T08:00:00Z", end_at: "2027-02-01T08:00:00Z" },
      }),
    ]);
    await renderJobs();
    expect(await screen.findByText("₦61,500.00 a week")).toBeTruthy();
    expect(screen.getByText(escape(RULE))).toBeTruthy();
    expect(screen.getByText("Wuse II")).toBeTruthy();
    expect(screen.getByText(/1 Oct 2026.*1 Dec 2026/)).toBeTruthy();
    const text = allText();
    expect(text).not.toMatch(/1 Jan 2027|1 Feb 2027/);
    expect(text).toMatch(/Answer by Thu 1 Oct, 10:00\./);
    expect(text).not.toMatch(/Currency: NGN/);
  });

  it.each([
    [null, "Start trip"],
    [{ id: "trip" }, "View live trip"],
  ])("sends a running job with approved photos to Track in Home's words (trip %o)", async (trip, name) => {
    mockJobs([job({ status: "active" })], {
      history: [{ status: "approved", approved_until: "2999-01-01T00:00:00Z" }],
      active: {
        assignment: job({ status: "active" }),
        photo_status: "ready",
      } as never,
      trip,
    });
    await renderJobs();
    await fireEvent.press(await screen.findByRole("link", { name }));
    expect(await screen.findByText("route:Portal/Track")).toBeTruthy();
  });

  it("says new trips are paused, and sends no one to Track to start one", async () => {
    mockJobs([job({ status: "active" })], {
      history: [{ status: "approved", approved_until: "2999-01-01T00:00:00Z" }],
      active: { assignment: job({ status: "active" }), photo_status: "ready", trips_paused: true } as never,
    });
    await renderJobs();
    expect(await screen.findByText("New trips are paused for now. This page will show when you can drive again.")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Start trip" })).toBeNull();
    expect(allText()).not.toMatch(/drive and earn/);
  });

  it.each([
    [{ status: "pending_review" }, "Terrax Media is checking your photos."],
    [{ status: "approved", approved_until: "2999-01-01T00:00:00Z" }, "Your photos are approved. Terrax Media will confirm when to start."],
  ])("tells the driver where their photos stand (%o)", async (latest, sentence) => {
    mockJobs([job()], { history: [latest] });
    await renderJobs();
    expect(await screen.findByText(sentence)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send installation photos" })).toBeNull();
  });

  it("asks for photos again when the current job's photo task says so", async () => {
    mockJobs([job({ status: "active" })], {
      history: [{ status: "approved", approved_until: "2999-01-01T00:00:00Z" }],
      active: { assignment: job({ status: "active" }), photo_status: "installation_required" } as never,
    });
    await renderJobs();
    expect(
      await screen.findByText(`You can't start a trip until Terrax Media approves new photos. ${TAKE}`),
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Start trip" })).toBeNull();
  });

  it("shows nothing it can't refresh while signed out mid-trip", async () => {
    setSession({ status: "lapsed" });
    await renderJobs();
    expect(await screen.findByText("Your jobs couldn't be loaded")).toBeTruthy();
    expect(api.GET).not.toHaveBeenCalled();
  });
});

describe("job actions (web assignment-actions.test.tsx)", () => {
  const offer = (patch: Record<string, unknown> = {}) =>
    job({ status: "offered", offer_terms: { currency: "NGN" }, offer_terms_sha256: "f".repeat(64), ...patch });

  it("lets the driver accept or decline an offer, then reloads the page", async () => {
    mockJobs([offer({ campaign: { name: "Abuja Airport launch" } })]);
    api.POST.mockResolvedValue({ data: {} });
    await renderJobs();
    await fireEvent.press(await screen.findByRole("button", { name: "Accept offer" }));
    await waitFor(() =>
      expect(api.POST).toHaveBeenCalledWith("/api/v1/driver/campaign-assignments/{assignment_id}/accept", {
        params: { path: { assignment_id: ASSIGNMENT_ID } },
        body: {},
      }),
    );
    await waitFor(() => expect(api.GET.mock.calls.filter(([path]) => path === LIST)).toHaveLength(2));

    await fireEvent.press(await screen.findByRole("button", { name: "Decline offer" }));
    expect(api.POST).toHaveBeenCalledTimes(1);
    expect(screen.getByText("You can't accept this offer afterwards.")).toBeTruthy();
    await fireEvent.press(screen.getAllByRole("button", { name: "Decline offer" }).at(-1)!);
    await waitFor(() =>
      expect(api.POST).toHaveBeenCalledWith("/api/v1/driver/campaign-assignments/{assignment_id}/decline", {
        params: { path: { assignment_id: ASSIGNMENT_ID } },
        body: {},
      }),
    );
  });

  it("closes the decline question when the offer has become a running job", async () => {
    mockJobs([offer()]);
    await renderJobs();
    await fireEvent.press(await screen.findByRole("button", { name: "Decline offer" }));
    expect(screen.getByText("You can't accept this offer afterwards.")).toBeTruthy();

    mockJobs([job({ status: "active" })]);
    const [page] = screen.container.queryAll((node) => Boolean(node.props.refreshControl));
    await act(async () => page!.props.refreshControl.props.onRefresh());
    expect(await screen.findByRole("button", { name: "Stop this job" })).toBeTruthy();
    expect(screen.queryByText("You can't accept this offer afterwards.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Stop job" })).toBeNull();
    expect(api.POST).not.toHaveBeenCalled();
  });

  it("offers only Decline when the offer lacks complete pay terms", async () => {
    mockJobs([offer({ offer_terms_sha256: undefined })]);
    api.POST.mockResolvedValue({ data: {} });
    await renderJobs();
    await screen.findByText("Decline offer");
    expect(screen.queryByRole("button", { name: "Accept offer" })).toBeNull();
    expect(screen.getByText(/missing its pay or dates, so you can't accept it\. Contact Terrax Media\./)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Decline offer" }));
    await fireEvent.press(screen.getAllByRole("button", { name: "Decline offer" }).at(-1)!);
    await waitFor(() =>
      expect(api.POST).toHaveBeenCalledWith(
        "/api/v1/driver/campaign-assignments/{assignment_id}/decline",
        expect.anything(),
      ),
    );
  });

  it("has nothing to press on an accepted job", async () => {
    mockJobs([job({ status: "accepted" })]);
    await renderJobs();
    await screen.findByText("Abuja launch");
    expect(
      screen.queryByRole("button", {
        name: /activate|Accept offer|Decline offer/i,
      }),
    ).toBeNull();
  });

  it("names the campaign in an on-page deactivation confirmation", async () => {
    mockJobs([job({ status: "active", campaign: { name: "Abuja Airport launch" } })]);
    api.POST.mockResolvedValue({ data: {} });
    await renderJobs();
    await fireEvent.press(await screen.findByRole("button", { name: "Stop this job" }));
    expect(api.POST).not.toHaveBeenCalled();
    expect(screen.getByText("Stop Abuja Airport launch?")).toBeTruthy();
    expect(
      screen.getByText(
        "You stop earning from this job and can't record trips for it. Ask Terrax Media if you want it back.",
      ),
    ).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Keep this job" }));
    expect(screen.queryByText("Stop Abuja Airport launch?")).toBeNull();

    await fireEvent.press(screen.getByRole("button", { name: "Stop this job" }));
    await fireEvent.press(screen.getByRole("button", { name: "Stop job" }));
    await waitFor(() =>
      expect(api.POST).toHaveBeenCalledWith("/api/v1/driver/campaign-assignments/{assignment_id}/deactivate", {
        params: { path: { assignment_id: ASSIGNMENT_ID } },
        body: {},
      }),
    );
  });

  it.each([
    [
      new ApiError(409, {
        code: "VEHICLE_APPROVAL_REQUIRED",
        message: "internal",
      }),
      "Your car isn't ready for this job. Check your documents in Profile or contact Terrax Media.",
    ],
    [
      new ApiError(409, {
        code: "VEHICLE_BOOKED_FOR_THESE_DATES",
        message: "internal",
      }),
      "This car is already booked on another campaign for some of these dates. A car can only run one campaign at a time.",
    ],
    [new ApiError(500, { code: "BOOM", message: "internal" }), "That didn't work. Try again."],
    [new TypeError("Network request failed"), "We couldn't confirm this was saved. Refresh to check before trying again."],
  ])("shows the website's wording when accepting fails (%s)", async (error, message) => {
    mockJobs([offer()]);
    api.POST.mockRejectedValue(error);
    await renderJobs();
    await fireEvent.press(await screen.findByRole("button", { name: "Accept offer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(escape(message));
    expect(allText()).not.toContain("internal");
  });

  it("replaces leaving at once with the agreed date once a job was carried on", async () => {
    const carried = job({
      status: "active",
      campaign: { name: "Abuja launch", end_at: "2027-02-28T17:00:00Z" },
      ends_at: "2027-02-28T17:00:00Z",
      stopped: false,
      stop_option: { stops_at: null, until: "2027-01-15T08:00:00Z" },
      car_design: { id: "old", creative_type: "image" },
      new_design: { id: "new", creative_type: "image" },
    });
    mockJobs([carried]);
    api.POST.mockRejectedValue(
      new ApiError(409, {
        code: "JOB_STOP_NOT_AVAILABLE",
        message: "internal",
      }),
    );
    await renderJobs();
    await fireEvent.press(await screen.findByRole("button", { name: "Stop now instead" }));
    expect(screen.queryByRole("button", { name: "Stop this job" })).toBeNull();
    // A new design under way shows on the same card.
    expect(screen.getAllByText("The new design", { includeHiddenElements: true })).toHaveLength(2);
    // The 48 hours ran out meanwhile: the job read again offers no stop, and the reason stays.
    mockJobs([{ ...carried, stop_option: null }]);
    await fireEvent.press(screen.getByRole("button", { name: "Stop now" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /Stop now/ })).toBeNull());
    expect(await screen.findByRole("alert")).toHaveTextContent(
      escape("This job can't be stopped early now. Contact Terrax Media if you need help."),
    );
    expect(api.POST).toHaveBeenCalledWith("/api/v1/driver/campaign-assignments/{assignment_id}/stop", {
      params: { path: { assignment_id: ASSIGNMENT_ID } },
      body: { stops_at: null },
    });
  });

  it("says in an offer what an extension would mean", async () => {
    mockJobs([offer()]);
    await renderJobs();
    expect(await screen.findByText(/If the campaign is extended, your job continues/)).toBeTruthy();
  });

  it("refuses a malformed job id before calling the API", async () => {
    mockJobs([offer({ id: "not-a-uuid" })]);
    await renderJobs();
    await fireEvent.press(await screen.findByRole("button", { name: "Accept offer" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(escape("Something went wrong. Refresh and try again."));
    expect(api.POST).not.toHaveBeenCalled();
  });
});

describe("installation photos (web installation-evidence-actions.test.tsx)", () => {
  async function chooseAll(views: string[]) {
    for (const view of views) {
      const label = { front: "Front", back: "Back", close_up: "Close-up of the advert" }[view] ?? view;
      await fireEvent.press(screen.getByRole("button", { name: `Take photo: ${label}` }));
      await screen.findByRole("button", { name: `Remove: ${label}` });
    }
  }

  it("uploads every configured view before submitting one bound revision", async () => {
    mockJobs([job()], { views: ["front", "close_up"] });
    upload.mockResolvedValueOnce("front-file").mockResolvedValueOnce("close-file");
    await renderJobs();
    await screen.findByText("Installation photos");
    await chooseAll(["front", "close_up"]);
    await fireEvent.press(screen.getByRole("button", { name: "Send installation photos" }));

    expect(await screen.findByText(/Photos sent to Terrax Media for review\./)).toBeTruthy();
    expect(upload).toHaveBeenCalledTimes(2);
    expect(upload.mock.calls.map(([sent]) => sent.uri)).toEqual([
      "file:///cache/ImagePicker/shot-1.jpg",
      "file:///cache/ImagePicker/shot-2.jpg",
    ]);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(
      api,
      ASSIGNMENT_ID,
      [
        { view: "front", stored_file_id: "front-file" },
        { view: "close_up", stored_file_id: "close-file" },
      ],
      undefined,
      {
        deviceId: expect.stringMatching(/^00000000-/),
        randomUUID: expect.any(Function),
      },
    );
    // Sent: the phone's copies are deleted and the page reloads.
    expect(fs.deleteFile.mock.calls).toEqual([
      ["file:///cache/ImagePicker/shot-1.jpg"],
      ["file:///cache/ImagePicker/shot-2.jpg"],
    ]);
    expect(fs.emptyFolder).toHaveBeenCalledWith("photos");
    expect(trackedTempFiles()).toEqual([]);
    await waitFor(() => expect(api.GET.mock.calls.filter(([path]) => path === LIST)).toHaveLength(2));
  });

  it("asks which design is in the photos, with no answer chosen, and sends the answer", async () => {
    mockJobs(
      [
        job({
          status: "active",
          car_design: { id: "old", creative_type: "image" },
          new_design: { id: "new", creative_type: "image" },
        }),
      ],
      { views: ["front"], history: [{ status: "approved" }] },
    );
    upload.mockResolvedValue("front-file");
    await renderJobs();
    // Approved photos and a new design coming: the form waits until it is on the car.
    await fireEvent.press(await screen.findByRole("button", { name: "Send photos after the fitting" }));
    await screen.findByText("Which design is on your car in these photos?");
    for (const name of ["The old design", "The new design"])
      expect(screen.getByRole("radio", { name })).not.toBeChecked();
    await chooseAll(["front"]);
    await fireEvent.press(screen.getByRole("button", { name: "Send installation photos" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      escape("Choose which design is on your car in these photos."),
    );
    expect(upload).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole("radio", { name: "The new design" }));
    await fireEvent.press(screen.getByRole("button", { name: "Send installation photos" }));
    expect(await screen.findByText(/Photos sent to Terrax Media for review\./)).toBeTruthy();
    expect(submit.mock.calls[0]![3]).toBe("new");
    expect(screen.queryByText("Uploaded")).toBeNull();
  });

  it("drops an answer whose question went away before the photos were sent", async () => {
    const design = (id: string) => ({ id, creative_type: "image" });
    const running = { status: "active", car_design: design("old") };
    const history = { views: ["front"], history: [{ status: "expired" }] };
    mockJobs([job({ ...running, new_design: design("new") })], history);
    upload.mockResolvedValue("front-file");
    await renderJobs();
    await fireEvent.press(await screen.findByRole("radio", { name: "The old design" }));
    await chooseAll(["front"]);
    submit.mockRejectedValueOnce(new Error("Photos could not be sent."));
    await fireEvent.press(screen.getByRole("button", { name: "Send installation photos" }));
    await screen.findByText("Photos could not be sent.");

    mockJobs([job({ ...running, new_design: null })], history);
    const [page] = screen.container.queryAll((node) => Boolean(node.props.refreshControl));
    await act(async () => page!.props.refreshControl.props.onRefresh());
    await waitFor(() => expect(screen.queryByRole("radio")).toBeNull());
    await fireEvent.press(screen.getByRole("button", { name: "Send installation photos" }));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(2));
    expect(submit.mock.calls.map((call) => call[3])).toEqual(["old", undefined]);
  });

  it("still sends the driver to Track while photos of the new design are checked", async () => {
    const running = job({ status: "active" });
    mockJobs([running], {
      history: [{ status: "approved" }, { status: "pending_review" }],
      active: { assignment: running, photo_status: "ready" } as never,
    });
    await renderJobs();
    expect(
      await screen.findByText("Terrax Media is checking your photos. You can still drive and earn."),
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: "Start trip" })).toBeTruthy();
  });

  it("asks for new photos when the approved ones have expired", async () => {
    mockJobs([job({ status: "active" })], {
      views: ["front"],
      history: [{ status: "expired" }],
    });
    await renderJobs();
    expect(await screen.findByText(/New photos are due/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send installation photos" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send display photo" })).toBeNull();
  });

  it("names only the missing views before any upload", async () => {
    mockJobs([job()], { views: ["front", "back", "close_up"] });
    await renderJobs();
    await screen.findByText("Installation photos");
    await chooseAll(["front"]);
    await fireEvent.press(screen.getByRole("button", { name: "Send installation photos" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(escape("Back"));
    expect(alert).toHaveTextContent(escape("Close"));
    expect(alert).not.toHaveTextContent(escape("Front"));
    expect(upload).not.toHaveBeenCalled();
    expect(submit).not.toHaveBeenCalled();
  });

  it("has no daily photo task after weekly photos are approved", async () => {
    mockJobs([job({ status: "active" })], {
      history: [{ status: "approved" }],
    });
    await renderJobs();
    await screen.findByText("Abuja launch");
    expect(screen.queryByRole("button", { name: "Send installation photos" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send new photos" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Send display photo" })).toBeNull();
  });

  it.each(["approved", "pending_review"])("does not show an old rejection reason for %s photos", async (status) => {
    mockJobs([job()], { views: ["front"], history: [{ status, rejection_reason: "Old reason" }] });
    await renderJobs();
    await screen.findByText("Abuja launch");
    expect(screen.queryByText(/Old reason/)).toBeNull();
  });

  it("shows the saved rejection as plain text before retaking photos", async () => {
    const reason = "<strong>Retake the branding close-up.</strong>";
    mockJobs([job()], { views: ["front"], history: [{ status: "rejected", rejection_reason: reason }] });
    await renderJobs();
    expect(await screen.findByText(`Your photos weren't approved: ${reason}.`)).toBeTruthy();
    const order = allText();
    expect(order.indexOf(reason)).toBeLessThan(order.indexOf("Take photo"));
  });

  it("keeps a useful fallback when a rejected revision has no reason", async () => {
    mockJobs([job()], { views: ["front"], history: [{ status: "rejected" }] });
    await renderJobs();
    expect(await screen.findByText("Your photos weren't approved. Take new ones.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send installation photos" })).toBeTruthy();
  });

  it("marks the failed photo, keeps the others for a retry, and sends nothing", async () => {
    mockJobs([job()], { views: ["front", "back"] });
    upload.mockResolvedValueOnce("front-file").mockRejectedValueOnce(new Error("This photo couldn't be checked. Try another photo."));
    await renderJobs();
    await screen.findByText("Installation photos");
    await chooseAll(["front", "back"]);
    await fireEvent.press(screen.getByRole("button", { name: "Send installation photos" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(escape("This photo couldn't be checked. Try another photo."));
    expect(screen.getByText("Uploaded")).toBeTruthy();
    expect(screen.getByText("Upload failed")).toBeTruthy();
    expect(submit).not.toHaveBeenCalled();
    expect(fs.deleteFile).not.toHaveBeenCalled();

    // Retry: both views upload again, then one revision is sent.
    upload.mockResolvedValue("file");
    await fireEvent.press(screen.getByRole("button", { name: "Send installation photos" }));
    expect(await screen.findByText(/Photos sent to Terrax Media for review\./)).toBeTruthy();
    expect(upload).toHaveBeenCalledTimes(4);
  });

  it("shows the submit refusal, deletes the uploaded copies and retries with the stored files", async () => {
    mockJobs([job()], { views: ["front", "back"] });
    upload.mockResolvedValueOnce("front-file").mockResolvedValueOnce("back-file");
    submit.mockRejectedValueOnce(new Error("Something went wrong. Try again."));
    await renderJobs();
    await screen.findByText("Installation photos");
    await chooseAll(["front", "back"]);
    await fireEvent.press(screen.getByRole("button", { name: "Send installation photos" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(escape("Something went wrong. Try again."));
    expect(screen.queryByText(/Photos sent/)).toBeNull();
    // Both photos are on Cardvert and clean, so the phone's copies are gone already…
    expect(fs.deleteFile.mock.calls).toEqual([
      ["file:///cache/ImagePicker/shot-1.jpg"],
      ["file:///cache/ImagePicker/shot-2.jpg"],
    ]);
    expect(trackedTempFiles()).toEqual([]);
    expect(screen.getAllByText("Uploaded")).toHaveLength(2);

    // …and the retry sends the same stored files without uploading again.
    await fireEvent.press(screen.getByRole("button", { name: "Send installation photos" }));
    expect(await screen.findByText(/Photos sent to Terrax Media for review\./)).toBeTruthy();
    expect(upload).toHaveBeenCalledTimes(2);
    expect(submit).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1]![2]).toEqual([
      { view: "front", stored_file_id: "front-file" },
      { view: "back", stored_file_id: "back-file" },
    ]);
  });

  it("uploads only a photo replaced after a refused submit", async () => {
    mockJobs([job()], { views: ["front", "back"] });
    upload.mockResolvedValueOnce("front-file").mockResolvedValueOnce("back-file").mockResolvedValueOnce("new-back");
    submit.mockRejectedValueOnce(new Error("Something went wrong. Try again."));
    await renderJobs();
    await screen.findByText("Installation photos");
    await chooseAll(["front", "back"]);
    await fireEvent.press(screen.getByRole("button", { name: "Send installation photos" }));
    await screen.findByRole("alert");
    await fireEvent.press(screen.getByRole("button", { name: "Replace: Back" }));
    await screen.findByText("shot-3.jpg");
    await fireEvent.press(screen.getByRole("button", { name: "Send installation photos" }));
    expect(await screen.findByText(/Photos sent to Terrax Media for review\./)).toBeTruthy();
    expect(upload.mock.calls.map(([sent]) => sent.uri).at(-1)).toBe("file:///cache/ImagePicker/shot-3.jpg");
    expect(upload).toHaveBeenCalledTimes(3);
    expect(submit.mock.calls[1]![2]).toEqual([
      { view: "front", stored_file_id: "front-file" },
      { view: "back", stored_file_id: "new-back" },
    ]);
    expect(trackedTempFiles()).toEqual([]);
  });

  it("deletes the unsent photos when the driver leaves Jobs", async () => {
    mockJobs([job()], { views: ["front", "back"] });
    await renderJobs();
    await screen.findByText("Installation photos");
    await chooseAll(["front"]);
    await act(async () => jobsNavigation.navigate("Portal"));
    expect(await screen.findByText("route:Portal")).toBeTruthy();
    expect(fs.deleteFile).toHaveBeenCalledWith("file:///cache/ImagePicker/shot-1.jpg");
    expect(trackedTempFiles()).toEqual([]);
    await act(async () => jobsNavigation.goBack());
    expect(await screen.findByRole("button", { name: "Take photo: Front" })).toBeTruthy();
    expect(screen.queryByText("shot-1.jpg")).toBeNull();
  });

  it("finishes a send the driver left Jobs during, and only then clears the photos", async () => {
    mockJobs([job()], { views: ["front"] });
    let finishUpload: (id: string) => void = () => undefined;
    upload.mockImplementationOnce(() => new Promise<string>((resolve) => (finishUpload = resolve)));
    await renderJobs();
    await screen.findByText("Installation photos");
    await chooseAll(["front"]);
    await fireEvent.press(screen.getByRole("button", { name: "Send installation photos" }));
    await waitFor(() => expect(upload).toHaveBeenCalledTimes(1));
    await act(async () => jobsNavigation.navigate("Portal"));
    expect(await screen.findByText("route:Portal")).toBeTruthy();
    // Still uploading: the photo being sent is not deleted.
    expect(fs.deleteFile).not.toHaveBeenCalled();
    await act(async () => finishUpload("front-file"));
    await waitFor(() => expect(submit).toHaveBeenCalledTimes(1));
    expect(submit.mock.calls[0]?.[2]).toEqual([{ view: "front", stored_file_id: "front-file" }]);
    expect(fs.deleteFile).toHaveBeenCalledWith("file:///cache/ImagePicker/shot-1.jpg");
    expect(trackedTempFiles()).toEqual([]);
  });

  it("deletes a replaced or removed photo straight away, and the rest when the card goes away", async () => {
    mockJobs([job()], { views: ["front", "back"] });
    const view = await renderJobs();
    await screen.findByText("Installation photos");
    await chooseAll(["front", "back"]);
    await fireEvent.press(screen.getByRole("button", { name: "Replace: Front" }));
    await waitFor(() => expect(fs.deleteFile).toHaveBeenCalledWith("file:///cache/ImagePicker/shot-1.jpg"));
    await fireEvent.press(screen.getByRole("button", { name: "Remove: Back" }));
    expect(fs.deleteFile).toHaveBeenCalledWith("file:///cache/ImagePicker/shot-2.jpg");
    expect(screen.getByRole("button", { name: "Take photo: Back" })).toBeTruthy();
    expect(trackedTempFiles()).toEqual(["file:///cache/ImagePicker/shot-3.jpg"]);
    await view.unmount();
    expect(fs.deleteFile).toHaveBeenCalledWith("file:///cache/ImagePicker/shot-3.jpg");
    expect(trackedTempFiles()).toEqual([]);
  });

  it("picks from the gallery, and explains a refused camera", async () => {
    mockJobs([job()], { views: ["front"] });
    await renderJobs();
    await screen.findByText("Installation photos");
    pick.mockResolvedValueOnce({ denied: true });
    await fireEvent.press(screen.getByRole("button", { name: "Take photo: Front" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(escape(APP_COPY.cameraDenied));
    await fireEvent.press(
      screen.getByRole("button", {
        name: `${APP_COPY.chooseFromGallery}: Front`,
      }),
    );
    expect(pick).toHaveBeenLastCalledWith("gallery");
    expect(await screen.findByText("shot-2.jpg")).toBeTruthy();
    pick.mockResolvedValueOnce(null);
    await fireEvent.press(screen.getByRole("button", { name: "Replace: Front" }));
    expect(screen.getByText("shot-2.jpg")).toBeTruthy();
    pick.mockRejectedValueOnce(new Error("picker crashed"));
    await fireEvent.press(screen.getByRole("button", { name: "Replace: Front" }));
    expect(await screen.findByText(APP_COPY.photoPickFailed)).toBeTruthy();
  });
});

describe("the advert on the car", () => {
  const withArtwork = (creative_type: "image" | "pdf", status = "accepted") =>
    job({ status, car_design: { id: "design", creative_type } });

  it("shows the job's image artwork from a temporary file, deleted when the card goes away", async () => {
    mockJobs([withArtwork("image")]);
    artwork.mockResolvedValue({
      mime: "image/png",
      bytes: new Uint8Array([1]),
    });
    (writeArtworkFile as jest.Mock).mockImplementation(() => {
      trackTempFile("file:///cache/cardvert-artwork/job.png", "artwork");
      return "file:///cache/cardvert-artwork/job.png";
    });
    const view = await renderJobs();
    expect(await screen.findByLabelText("Advert for this job on a car")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getByTestId("job-artwork-image").props.source).toEqual({
        uri: "file:///cache/cardvert-artwork/job.png",
      }),
    );
    expect(artwork).toHaveBeenCalledWith(api, ASSIGNMENT_ID, "design", expect.any(Function));
    await view.unmount();
    expect(fs.deleteFile).toHaveBeenCalledWith("file:///cache/cardvert-artwork/job.png");
  });

  it("shows the old and the new design while one replaces the other", async () => {
    mockJobs([
      job({
        car_design: { id: "old", creative_type: "image" },
        new_design: { id: "new", creative_type: "image" },
      }),
    ]);
    await renderJobs();
    // Above its picture, and as an answer to which design the photos show.
    await screen.findByText("Which design is on your car in these photos?");
    expect(
      await screen.findAllByText("The old design", {
        includeHiddenElements: true,
      }),
    ).toHaveLength(2);
    expect(screen.queryByText("The advert on your car")).toBeNull();
    await waitFor(() => expect(artwork.mock.calls.map((call) => call[2])).toEqual(["old", "new"]));
  });

  it("says which design goes on a car without a wrap", async () => {
    mockJobs([
      job({
        status: "offered",
        offer_terms: {},
        offer_terms_sha256: "f".repeat(64),
        car_design: { id: "old", creative_type: "image" },
        new_design: { id: "new", creative_type: "image" },
      }),
    ]);
    await renderJobs();
    expect(
      await screen.findByText("The new design will go on your car", { includeHiddenElements: true }),
    ).toBeTruthy();
    await waitFor(() => expect(artwork.mock.calls.map((call) => call[2])).toEqual(["new", "old"]));
  });

  it("tells a driver whose new photos were refused that they can still drive", async () => {
    const running = job({ status: "active" });
    mockJobs([running], {
      history: [{ status: "approved" }, { status: "rejected" }],
      active: { assignment: running, photo_status: "ready" } as never,
    });
    await renderJobs();
    expect(
      await screen.findByText(
        "Your photos weren't approved. Take new ones. You can still drive and earn.",
      ),
    ).toBeTruthy();
  });

  it("says the preview is unavailable when the artwork can't be fetched", async () => {
    mockJobs([withArtwork("image")]);
    await renderJobs();
    expect(await screen.findByText("Artwork preview unavailable")).toBeTruthy();
    expect(screen.getByLabelText("Artwork preview unavailable")).toBeTruthy();
  });

  it("opens a PDF advert in the phone's viewer only when asked", async () => {
    mockJobs([withArtwork("pdf")]);
    artwork.mockResolvedValue({
      mime: "application/pdf",
      bytes: new Uint8Array([1]),
    });
    (writeArtworkFile as jest.Mock).mockReturnValue("file:///cache/cardvert-artwork/job.pdf");
    await renderJobs();
    expect(await screen.findByRole("link", { name: "Open this job’s advert" })).toBeTruthy();
    expect(artwork).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("link", { name: "Open this job’s advert" }));
    await waitFor(() =>
      expect(openInPhoneViewer).toHaveBeenCalledWith("file:///cache/cardvert-artwork/job.pdf", "application/pdf"),
    );
  });

  describe("the PDF written for the phone's viewer", () => {
    const changes: ((state: AppStateStatus) => void)[] = [];
    const remove = jest.fn();
    let listen: jest.SpyInstance;
    beforeEach(() => {
      changes.length = 0;
      remove.mockReset();
      listen = jest.spyOn(AppState, "addEventListener").mockImplementation((_type, handler) => {
        changes.push(handler as (state: AppStateStatus) => void);
        return { remove };
      });
      mockJobs([withArtwork("pdf")]);
      artwork.mockResolvedValue({
        mime: "application/pdf",
        bytes: new Uint8Array([1]),
      });
      (writeArtworkFile as jest.Mock).mockImplementation(() => {
        trackTempFile("file:///cache/cardvert-artwork/job.pdf", "artwork");
        return "file:///cache/cardvert-artwork/job.pdf";
      });
    });
    afterEach(() => listen.mockRestore());

    async function openPdf() {
      await fireEvent.press(await screen.findByRole("link", { name: "Open this job’s advert" }));
      await waitFor(() => expect(changes).toHaveLength(1));
    }

    it("is deleted when the driver comes back from the viewer", async () => {
      await renderJobs();
      await openPdf();
      await act(async () => changes[0]!("background"));
      expect(fs.deleteFile).not.toHaveBeenCalled();
      await act(async () => changes[0]!("active"));
      expect(fs.deleteFile).toHaveBeenCalledWith("file:///cache/cardvert-artwork/job.pdf");
      expect(remove).toHaveBeenCalled();
      expect(trackedTempFiles()).toEqual([]);
    });

    it("is deleted when the job screen closes", async () => {
      const view = await renderJobs();
      await openPdf();
      await view.unmount();
      expect(fs.deleteFile).toHaveBeenCalledWith("file:///cache/cardvert-artwork/job.pdf");
      expect(remove).toHaveBeenCalled();
      expect(trackedTempFiles()).toEqual([]);
    });
  });

  it("says so when the PDF can't be opened", async () => {
    mockJobs([withArtwork("pdf")]);
    await renderJobs();
    await fireEvent.press(await screen.findByRole("link", { name: "Open this job’s advert" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(escape(APP_COPY.documentOpenFailed));
    expect(openInPhoneViewer).not.toHaveBeenCalled();
  });

  it("fetches no artwork for past jobs and shows the illustration label", async () => {
    mockJobs([withArtwork("image", "finished")]);
    await renderJobs();
    await screen.findByText("Abuja launch");
    // Past jobs are collapsed rows with no advert block at all.
    expect(screen.queryByLabelText("Advert for this job on a car")).toBeNull();
    expect(artwork).not.toHaveBeenCalled();
  });

  it("shows the job areas inside the advert block", async () => {
    mockJobs([
      job({
        offer_terms: {
          zones: {
            target: [{ name: "Wuse II" }],
            exclusion: [{ name: "Airport" }],
          },
        },
      }),
    ]);
    await renderJobs();
    const areas = await screen.findByLabelText("Job areas");
    expect(within(areas).getByText("Wuse II")).toBeTruthy();
    expect(within(areas).getByText("Airport")).toBeTruthy();
    expect(screen.getByLabelText("Illustration of a car carrying an advert")).toBeTruthy();
  });
});
