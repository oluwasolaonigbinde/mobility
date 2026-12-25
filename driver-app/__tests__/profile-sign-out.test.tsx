// The real runtime, session and navigator on the fake backend; only Home's reads and
// the phone check are stubbed, because this test is about signing out from Profile.
jest.mock("../src/runtime/app-runtime", () => ({ getAppRuntime: jest.fn() }));
jest.mock("@web/lib/driver/campaign-journey-loader", () => ({ loadCampaignJourney: jest.fn() }));
jest.mock("@web/lib/driver/daily-earnings-loader", () => ({ loadDailyEarnings: jest.fn() }));
jest.mock("../src/tracking/phone-check", () => ({ readPhoneReadiness: jest.fn(() => new Promise(() => undefined)) }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { loadCampaignJourney } from "@web/lib/driver/campaign-journey-loader";
import { loadDailyEarnings } from "@web/lib/driver/daily-earnings-loader";
import { RootNavigator } from "../src/navigation/RootNavigator";
import { RuntimeProvider } from "../src/runtime/hooks";
import { APP_COPY } from "../src/screens/app-copy";
import { SESSION_COPY } from "../src/session/session";
import { boot, captureLogs, createDevice } from "./helpers/harness";
import { wrap } from "./helpers/screen-hooks";

let logs: ReturnType<typeof captureLogs>;
beforeEach(() => {
  logs = captureLogs();
  (loadCampaignJourney as jest.Mock).mockResolvedValue({
    journey: { canStart: false, steps: [] },
    activationAssignment: null,
    trackerAssignment: null,
    currentTrip: null,
    photoStatus: "unavailable",
    visualAssignment: null,
  });
  (loadDailyEarnings as jest.Mock).mockResolvedValue({ state: "ready", data: { totals: [], days: [], owed: [], payees: [null], own_pay_waits: null, payments: [] } });
});
afterEach(() => logs.restore());

async function signedInOnProfile() {
  const device = createDevice();
  const user = device.backend.addUser();
  const runtime = boot(device);
  await expect(runtime.login(user.email, user.password)).resolves.toEqual({ status: "signed_in" });
  await render(wrap(<RuntimeProvider runtime={runtime}>{<RootNavigator />}</RuntimeProvider>));
  await fireEvent.press(await screen.findByRole("tab", { name: "Profile" }));
  expect(await screen.findByText(user.email)).toBeTruthy();
  return { device, runtime, user };
}

describe("Sign out from the native Profile tab", () => {
  it("signs out everywhere only on the API's confirmed 204, then shows Sign in", async () => {
    const { device, runtime } = await signedInOnProfile();
    await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.getByText(APP_COPY.signOutWarning)).toBeTruthy();
    expect(device.backend.callsTo("/auth/logout")).toHaveLength(0);
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.signOutConfirm }));

    expect(await screen.findByRole("header", { name: "Sign in" })).toBeTruthy();
    expect(device.backend.callsTo("/auth/logout")).toHaveLength(1);
    expect(runtime.getSnapshot().session.status).toBe("signed_out");
    expect(device.secrets.values.has("cardvert.session")).toBe(false);
  });

  it("keeps the driver signed in when the 204 never comes", async () => {
    const { device, runtime } = await signedInOnProfile();
    device.backend.failNext(/\/auth\/logout$/, "network");
    await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.signOutConfirm }));

    expect(await screen.findByRole("alert")).toHaveTextContent(SESSION_COPY.signOutUnconfirmed);
    await waitFor(() => expect(runtime.getSnapshot().session.status).toBe("active"));
    expect(device.secrets.values.has("cardvert.session")).toBe(true);
    expect(screen.getByRole("tab", { name: "Profile" })).toBeTruthy();
  });
});
