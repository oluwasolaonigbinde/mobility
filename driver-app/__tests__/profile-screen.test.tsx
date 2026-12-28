jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);
// As the website's page.test.tsx does, the documents and phone sections stand in here;
// they have their own tests (document-renewals.test.tsx, phone-verification.test.tsx).
jest.mock("../src/screens/profile/DocumentRenewals", () => {
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return { DocumentRenewals: ({ driverId }: { driverId: string }) => <Text>{`Your documents for ${driverId}`}</Text> };
});
jest.mock("../src/screens/profile/PhoneVerification", () => {
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return { PhoneVerification: ({ savedPhone }: { savedPhone: string }) => <Text>{`Phone verification ${savedPhone}`}</Text> };
});

import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { Linking } from "react-native";
import { ApiError } from "@web/lib/api/errors";
import { ProfileScreen } from "../src/screens/ProfileScreen";
import { APP_COPY } from "../src/screens/app-copy";
import { SESSION_COPY } from "../src/session/session";
import { actions, api, engineState, renderScreen, resetHooks, setEngine, setNetwork, setSession } from "./helpers/screen-hooks";

const PROFILE = {
  id: "profile-1",
  user_id: "driver-1",
  full_name: "Ada Driver",
  email: "ada@example.com",
  onboarding_status: "active",
  license_number: "ABJ-DL-1",
  usual_areas: ["wuse_ii"],
  country_code: "NG",
  phone: "+2348000000001",
  work_blocks: [] as string[],
  painting: {
    campaigns: 7,
    needed: 12,
    painted: 0,
    due_milestone: null as number | null,
  },
};
const CAR = {
  id: "11111111-1111-4111-8111-111111111111",
  plate_number: "ABC-123",
  vehicle_type: "car",
  status: "active",
  work_ready: true,
  work_block: null,
  year: 2021,
  make: "Toyota",
  model: "Corolla",
  color: "Silver",
};

/** The Profile reads: the profile, the cars and the history, each answer overridable or failing. */
function answer(overrides: Record<string, unknown> = {}) {
  const answers: Record<string, unknown> = {
    "/api/v1/driver/profile": PROFILE,
    "/api/v1/driver/vehicles": { items: [CAR], total: 2, limit: 20, offset: 0 },
    "/api/v1/driver/campaign-assignments": {
      items: [],
      total: 3,
      limit: 1,
      offset: 0,
    },
    "/api/v1/driver/earnings/ledger": {
      items: [],
      total: 4,
      limit: 1,
      offset: 0,
    },
    "/api/v1/driver/earnings/summary": {
      driver_profile_id: "p",
      totals_by_currency: [{ currency: "NGN", lifetime_earned_amount: "1500.00" }],
    },
    ...overrides,
  };
  api.GET.mockImplementation(async (path: string) => {
    const value = answers[path];
    if (value instanceof Error) throw value;
    return { data: value };
  });
}

let openURL: jest.SpyInstance;
beforeEach(() => {
  resetHooks();
  answer();
  openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
});
afterEach(() => openURL.mockRestore());

describe("Profile (website driver/(portal)/profile/page.tsx)", () => {
  it("shows the driver's name, email and account status from the driver profile", async () => {
    await renderScreen(ProfileScreen);
    expect(screen.getByRole("header", { name: "Profile" })).toBeTruthy();
    expect(await screen.findByText("Ada Driver")).toBeTruthy();
    expect(screen.getByText("ada@example.com")).toBeTruthy();
    expect(screen.getByText("Active")).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith("/api/v1/driver/profile");
    expect(screen.queryByText(/can't take jobs/)).toBeNull();
  });

  it("keeps a lapsed driver Active and says why they can't take jobs, as the website does (D221)", async () => {
    answer({ "/api/v1/driver/profile": { ...PROFILE, work_blocks: ["licence_expired", "car_approval_expired"] } });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Ada Driver")).toBeTruthy();
    expect(screen.getByText("Active")).toBeTruthy();
    expect(
      screen.getByText(
        "You can't take jobs right now: your licence has expired and your car's approval has expired. Renew in Profile.",
      ),
    ).toBeTruthy();
  });

  it("counts completed campaigns towards a free car painting and says when one is earned", async () => {
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Completed campaigns: 7 of 12 for a free car painting")).toBeTruthy();
    expect(screen.queryByText(/painting earned/)).toBeNull();
  });

  it("says what happens next once a painting is earned", async () => {
    answer({
      "/api/v1/driver/profile": { ...PROFILE, painting: { campaigns: 13, needed: 12, painted: 0, due_milestone: 12 } },
    });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Completed campaigns: 13 of 12 for a free car painting")).toBeTruthy();
    expect(screen.getByText("Free car painting earned. We'll contact you to arrange it.")).toBeTruthy();
  });

  it("shows server totals rather than the length of each limited page", async () => {
    answer({
      "/api/v1/driver/vehicles": {
        items: [CAR],
        total: 23,
        limit: 20,
        offset: 0,
      },
      "/api/v1/driver/campaign-assignments": {
        items: [],
        total: 64,
        limit: 1,
        offset: 0,
      },
      "/api/v1/driver/earnings/ledger": {
        items: [],
        total: 205,
        limit: 1,
        offset: 0,
      },
    });
    await renderScreen(ProfileScreen);
    expect(await screen.findByTestId("history-Jobs")).toHaveTextContent("Jobs64");
    expect(screen.getByTestId("history-Paid trips")).toHaveTextContent("Paid trips205");
    expect(screen.getByTestId("history-Cars")).toHaveTextContent("Cars23");
    expect(screen.getByText("Your cars · showing 1 of 23")).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith("/api/v1/driver/earnings/ledger", {
      params: { query: { entry_type: "trip_payout", limit: 1 } },
    });
  });

  it("keeps readiness on Home and shows plain account and car statuses, documents and phone", async () => {
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Active")).toBeTruthy();
    expect(screen.queryByText("Getting ready to drive")).toBeNull();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(screen.getByText("Approved")).toBeTruthy();
    expect(screen.getByText("ABC-123")).toBeTruthy();
    expect(screen.getByText("2021 Toyota Corolla Silver")).toBeTruthy();
    expect(screen.getByText("Your documents for driver-1")).toBeTruthy();
    expect(screen.getByText("Phone verification +2348000000001")).toBeTruthy();
    expect(api.GET).not.toHaveBeenCalledWith("/api/v1/driver/current-job");
  });

  it("names a car by its type when nothing else is known", async () => {
    answer({
      "/api/v1/driver/vehicles": {
        items: [
          {
            id: CAR.id,
            plate_number: "XYZ-9",
            vehicle_type: "tricycle",
            status: "pending",
            work_ready: false,
            work_block: "car_in_review",
          },
        ],
        total: 1,
        limit: 20,
        offset: 0,
      },
    });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("tricycle")).toBeTruthy();
    expect(screen.getByText("Being reviewed")).toBeTruthy();
  });

  it("shows a car whose approval ended as Approval expired, not Approved, before the expiry check runs (D221)", async () => {
    answer({
      "/api/v1/driver/vehicles": {
        items: [{ ...CAR, work_ready: false, work_block: "car_approval_expired" }],
        total: 1,
        limit: 20,
        offset: 0,
      },
    });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Approval expired")).toBeTruthy();
    expect(screen.queryByText("Approved")).toBeNull();
  });

  it("says when there are no cars", async () => {
    answer({
      "/api/v1/driver/vehicles": { items: [], total: 0, limit: 20, offset: 0 },
    });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("No cars yet. Terrax Media adds your car once it is approved.")).toBeTruthy();
  });

  it("shows No driver profile yet, without Your history, when there is no profile (stage 3 fix)", async () => {
    answer({
      "/api/v1/driver/profile": new ApiError(404, {
        code: "NOT_FOUND",
        message: "Not found",
      }),
    });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("No driver profile yet")).toBeTruthy();
    expect(screen.getByText("Your application is still being reviewed.")).toBeTruthy();
    expect(screen.queryByText("Your history")).toBeNull();
    expect(screen.queryByText("Your details")).toBeNull();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
  });

  it("says when the profile can't load, retries, and still offers Sign out", async () => {
    answer({ "/api/v1/driver/profile": new Error("offline") });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Current profile is unavailable")).toBeTruthy();
    expect(screen.getByText("We couldn't load your profile. Try again shortly.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    answer();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Ada Driver")).toBeTruthy();
  });

  it("reads nothing while the session has lapsed, but keeps Sign out and no website link", async () => {
    setSession({ status: "lapsed", lapseReason: "revoked" });
    await renderScreen(ProfileScreen);
    expect(api.GET).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /website/ })).toBeNull();
  });

  it("shows the website's history: server totals and lifetime earnings", async () => {
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Your history")).toBeTruthy();
    for (const [label, value] of [["Jobs", "3"], ["Paid trips", "4"], ["Cars", "2"]])
      expect(screen.getByTestId(`history-${label}`)).toHaveTextContent(`${label}${value}`);
    expect(screen.getByText("Earned in total: ₦1,500.00")).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith("/api/v1/driver/vehicles", { params: { query: { limit: 20 } } });
    expect(api.GET).toHaveBeenCalledWith("/api/v1/driver/campaign-assignments", { params: { query: { limit: 1 } } });
    expect(screen.queryByText("Profile history unavailable")).toBeNull();
  });

  it("shows a dash for a count that can't load, and retries", async () => {
    answer({ "/api/v1/driver/campaign-assignments": new Error("offline") });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Profile history unavailable")).toBeTruthy();
    expect(screen.getByTestId("history-Jobs")).toHaveTextContent("Jobs—");
    expect(screen.getByTestId("history-Paid trips")).toHaveTextContent("Paid trips4");

    answer();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(screen.queryByText("Profile history unavailable")).toBeNull());
    expect(screen.getByTestId("history-Jobs")).toHaveTextContent("Jobs3");
  });

  it("hides the lifetime line when the summary can't load", async () => {
    answer({ "/api/v1/driver/earnings/summary": new Error("offline") });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Your history")).toBeTruthy();
    expect(screen.queryByText(/Earned in total/)).toBeNull();
  });

  it("hides the whole profile when the cars can't load, as the website does", async () => {
    answer({ "/api/v1/driver/vehicles": new Error("offline") });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Current profile is unavailable")).toBeTruthy();
    expect(screen.queryByText("Your history")).toBeNull();
  });

  it("hides everything on disconnect with the website's offline words, and shows it again after a fresh read", async () => {
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Earned in total: ₦1,500.00")).toBeTruthy();

    setNetwork({ isConnected: false, isInternetReachable: false });
    expect(screen.queryByText("Your history")).toBeNull();
    expect(screen.queryByText(/₦/)).toBeNull();
    expect(screen.queryByText("Your documents for driver-1")).toBeNull();
    expect(screen.getByText("Current profile hidden while offline")).toBeTruthy();
    expect(screen.getByText("Reconnect to see your profile.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeTruthy();

    api.GET.mockClear();
    setNetwork({ isConnected: true, isInternetReachable: true });
    expect(await screen.findByText("Earned in total: ₦1,500.00")).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith("/api/v1/driver/profile");
  });

  it("uses the offline words when the read fails while the phone is offline", async () => {
    setNetwork({ isConnected: false, isInternetReachable: false });
    answer({ "/api/v1/driver/profile": new Error("offline") });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Current profile hidden while offline")).toBeTruthy();
  });

  it("opens Change password inside the app", async () => {
    await renderScreen(ProfileScreen);
    await fireEvent.press(await screen.findByRole("link", { name: "Change password" }));
    expect(await screen.findByText("route:ChangePassword")).toBeTruthy();
    expect(openURL).not.toHaveBeenCalled();
  });

  it("warns that the website signs out too before signing out", async () => {
    actions.logout.mockResolvedValue({
      status: "signed_out",
      everywhere: true,
    });
    await renderScreen(ProfileScreen);
    await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.getByText(APP_COPY.signOutWarning)).toBeTruthy();
    expect(actions.logout).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.signOutConfirm }));
    expect(actions.logout).toHaveBeenCalledTimes(1);
  });

  it("refuses at once during a trip, and shows the unsent-points refusal", async () => {
    setEngine(engineState({ trip: { id: "trip-1" } as never }));
    await renderScreen(ProfileScreen);
    await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.getByRole("alert")).toHaveTextContent(SESSION_COPY.signOutDuringTrip);
    expect(actions.logout).not.toHaveBeenCalled();

    setEngine(engineState());
    actions.logout.mockResolvedValue({ status: "blocked", reason: "unsent", error: SESSION_COPY.signOutWithUnsent });
    await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.signOutConfirm }));
    expect(await screen.findByRole("alert")).toHaveTextContent(SESSION_COPY.signOutWithUnsent);
  });
});

describe("Your details (website profile-form.tsx and updateProfileAction)", () => {
  it("saves the licence and usual areas with the saved country, then reads the profile again", async () => {
    api.PATCH.mockResolvedValue({ data: PROFILE });
    await renderScreen(ProfileScreen);
    expect(await screen.findByText("Your details")).toBeTruthy();
    expect(screen.getByLabelText("Licence number").props.value).toBe("ABJ-DL-1");
    await fireEvent.changeText(screen.getByLabelText("Licence number"), "  ");
    expect(screen.getByLabelText("Wuse II")).toBeChecked();
    await fireEvent.press(screen.getByLabelText("Wuse II"));
    await fireEvent.press(screen.getByLabelText("Jabi"));
    api.GET.mockClear();
    await fireEvent.press(screen.getByRole("button", { name: "Save details" }));
    await waitFor(() =>
      expect(api.PATCH).toHaveBeenCalledWith("/api/v1/driver/profile", {
        body: {
          license_number: null,
          usual_areas: ["jabi"],
          country_code: "NG",
        },
      }),
    );
    await waitFor(() => expect(api.GET).toHaveBeenCalledWith("/api/v1/driver/profile"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("keeps Nigeria when no country is saved", async () => {
    answer({ "/api/v1/driver/profile": { ...PROFILE, country_code: null } });
    api.PATCH.mockResolvedValue({ data: PROFILE });
    await renderScreen(ProfileScreen);
    await fireEvent.press(await screen.findByRole("button", { name: "Save details" }));
    await waitFor(() =>
      expect(api.PATCH).toHaveBeenCalledWith("/api/v1/driver/profile", {
        body: {
          license_number: "ABJ-DL-1",
          usual_areas: ["wuse_ii"],
          country_code: "NG",
        },
      }),
    );
  });

  it("refuses a profile with no area ticked with the website's message, without a call", async () => {
    await renderScreen(ProfileScreen);
    await fireEvent.press(await screen.findByLabelText("Wuse II"));
    await fireEvent.press(screen.getByRole("button", { name: "Save details" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose at least one area you usually drive in.");
    expect(api.PATCH).not.toHaveBeenCalled();
  });

  it("shows the website's messages when the save is refused or Cardvert can't be reached", async () => {
    api.PATCH.mockRejectedValueOnce(new ApiError(422, { code: "VALIDATION_ERROR", message: "bad" })).mockRejectedValueOnce(
      new TypeError("Network request failed"),
    );
    await renderScreen(ProfileScreen);
    await fireEvent.press(await screen.findByRole("button", { name: "Save details" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That didn't work. Please try again.");
    await fireEvent.press(screen.getByRole("button", { name: "Save details" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("Could not reach the server. Please try again."),
    );
  });

  it("shows Saving… while the save runs", async () => {
    api.PATCH.mockReturnValue(new Promise(() => undefined));
    await renderScreen(ProfileScreen);
    await fireEvent.press(await screen.findByRole("button", { name: "Save details" }));
    expect(screen.getByRole("button", { name: "Saving…" }).props.accessibilityState).toMatchObject({ disabled: true });
  });
});
