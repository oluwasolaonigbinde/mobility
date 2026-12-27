jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);
jest.mock("@web/lib/driver/campaign-journey-loader", () => ({
  loadCampaignJourney: jest.fn(),
}));

import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { Linking } from "react-native";
import { loadCampaignJourney } from "@web/lib/driver/campaign-journey-loader";
import {
  ANOTHER_DEVICE,
  AUTO_ENDED_NOTICE,
  ENDED_ELSEWHERE,
  END_CONFIRM_COMPLETE,
  JOB_STOPPED,
  NOTIFICATIONS_UNCHECKED,
  READINESS,
  RESUME_ACTION,
  START_BLOCKED,
  STORAGE_UNAVAILABLE,
} from "../src/engine/copy";
import { APP_COPY, FAULT_LINES } from "../src/screens/app-copy";
import { TrackScreen } from "../src/screens/TrackScreen";
import { TripTracker } from "../src/screens/TripTracker";
import { actions, engineState, renderScreen, resetHooks, setEngine, setSession } from "./helpers/screen-hooks";

const journey = loadCampaignJourney as jest.Mock;
const ASSIGNMENT = {
  id: "job",
  campaignName: "Abuja launch",
  plateNumber: "ABC-123",
  vehicleId: "car",
};
const TRIP = {
  id: "trip-1",
  startedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
};
const live = (patch: Parameters<typeof engineState>[0] = {}) =>
  engineState({
    trip: TRIP,
    serverTripVerified: true,
    capture: "running",
    ...patch,
  });

const tracker = (props: Partial<Parameters<typeof TripTracker>[0]> = {}) => {
  const Tracker = () => <TripTracker assignment={null} {...props} />;
  return renderScreen(Tracker);
};

/** What the tracking panel says, or its one line while all is well. */
const health = () => {
  const words = (node: unknown): string =>
    typeof node === "string"
      ? node
      : Array.isArray(node)
        ? node.map(words).join(" ")
        : words((node as { children?: unknown } | null)?.children ?? "");
  return words(screen.getByTestId("tracking-health"));
};

let openURL: jest.SpyInstance;
beforeEach(() => {
  resetHooks();
  journey.mockReset().mockResolvedValue({
    journey: { steps: [], canStart: true },
    trackerAssignment: ASSIGNMENT,
    activationAssignment: ASSIGNMENT,
    photoStatus: "ready",
    currentTrip: null,
  });
  openURL = jest.spyOn(Linking, "openURL").mockResolvedValue(undefined);
});
afterEach(() => openURL.mockRestore());

describe("Track page (web track/page.tsx)", () => {
  it("shows the heading and the tracker with today's job", async () => {
    await renderScreen(TrackScreen);
    expect(screen.getByRole("header", { name: "Track" })).toBeTruthy();
    expect(await screen.findByText("Abuja launch")).toBeTruthy();
    expect(screen.getByText("Car ABC-123")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Start trip" })).toBeTruthy();
    expect(screen.getByText(APP_COPY.startHint)).toBeTruthy();
    expect(screen.queryByText(/How a trip|Recent verified|Set up this phone/)).toBeNull();
  });

  it("shows the live-job conflict and keeps the current trip available for recovery", async () => {
    const message = "Two jobs are live on your account. Please contact support so we can fix it.";
    journey.mockResolvedValue({
      journey: { steps: [], canStart: false },
      currentJobError: message,
      trackerAssignment: null,
      activationAssignment: null,
      currentTrip: { id: "trip" },
    });
    setEngine(live());
    await renderScreen(TrackScreen);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByRole("button", { name: "End trip" })).toBeTruthy();
  });

  it("hides the tracker for conflicting live jobs without an active trip", async () => {
    journey.mockResolvedValue({
      journey: { steps: [] },
      currentJobError: "Two jobs are live",
      trackerAssignment: null,
      currentTrip: null,
    });
    await renderScreen(TrackScreen);
    expect(await screen.findByText("Two jobs are live")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start trip" })).toBeNull();
    await fireEvent.press(screen.getByRole("link", { name: "Contact Terrax Media" }));
    expect(await screen.findByText("route:Portal/Help")).toBeTruthy();
  });

  it("names the step that keeps Start unavailable", async () => {
    journey.mockResolvedValue({
      journey: {
        steps: [
          {
            id: "offer",
            state: "current",
            title: "Offer waiting for your decision",
            detail: "Read it in Jobs, then accept or decline.",
            action: { label: "See the offer", href: "/driver/assignments" },
          },
        ],
        canStart: false,
      },
      trackerAssignment: null,
      activationAssignment: null,
      currentTrip: null,
    });
    await renderScreen(TrackScreen);
    expect(await screen.findByText("Offer waiting for your decision")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Start trip" })).toBeNull();
    await fireEvent.press(screen.getByRole("link", { name: "See the offer" }));
    expect(await screen.findByText("route:Portal/Jobs")).toBeTruthy();
  });

  it("retries when the job can't be read", async () => {
    journey.mockRejectedValueOnce(new Error("offline"));
    await renderScreen(TrackScreen);
    expect(await screen.findByText("We couldn't check whether a trip is running")).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Start trip" })).toBeTruthy();
  });

  it("signed out mid-trip: shows the recording trip without reading the job", async () => {
    setSession({ status: "lapsed", lapseReason: "revoked" });
    setEngine(live({ sessionUsable: false, bufferedCount: 3 }));
    await renderScreen(TrackScreen);
    expect(screen.getByText("Current trip")).toBeTruthy();
    expect(health()).toContain("Waiting to send");
    expect(journey).not.toHaveBeenCalled();
  });
});

describe("assignment activation authority", () => {
  it("says why no trip can start, and reads Track again for Try again", async () => {
    const reload = jest.fn();
    await tracker({
      reload,
      wait: {
        heading: "F7 Lagos Commuter Reach",
        plateNumber: "ABC-123DE",
        text: ["Terrax Media is checking your photos."],
        action: { label: "Try again", href: "/driver/track" },
      },
    });
    expect(screen.getByRole("header", { name: "F7 Lagos Commuter Reach" })).toBeTruthy();
    expect(screen.getByText("Car ABC-123DE")).toBeTruthy();
    expect(screen.getByText("Terrax Media is checking your photos.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Start trip/ })).toBeNull();
    await fireEvent.press(screen.getByRole("link", { name: "Try again" }));
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("Start", () => {
  it("starts the job's trip", async () => {
    await tracker({ assignment: ASSIGNMENT });
    await fireEvent.press(screen.getByRole("button", { name: "Start trip" }));
    expect(actions.start).toHaveBeenCalledWith("job");
  });

  it.each([
    [{ storageReady: null }, "Preparing…"],
    [{ busy: true }, "Starting…"],
    [{ busy: true, startUncertain: true }, "Checking…"],
  ] as const)("is disabled while %j", async (patch, label) => {
    setEngine(engineState(patch));
    await tracker({ assignment: ASSIGNMENT });
    expect(screen.getByRole("button", { name: label }).props.accessibilityState).toMatchObject({ disabled: true });
  });

  it("offers a status check after an unconfirmed Start", async () => {
    setEngine(engineState({ startUncertain: true }));
    await tracker({ assignment: ASSIGNMENT });
    await fireEvent.press(screen.getByRole("button", { name: "Check trip status" }));
    expect(actions.start).toHaveBeenCalledWith("job");
  });

  it("blocks starting a trip when the phone can't store trips", async () => {
    setEngine(engineState({ storageReady: false, error: STORAGE_UNAVAILABLE }));
    await tracker({ assignment: ASSIGNMENT });
    expect(screen.getByRole("alert")).toHaveTextContent(/couldn't save trip details securely for use offline/i);
    expect(screen.getByRole("button", { name: "Start trip" }).props.accessibilityState).toMatchObject({ disabled: true });
  });

  it("explains a refused Start and leads to the setup screen", async () => {
    setEngine(
      engineState({
        error: START_BLOCKED,
        blockers: [
          { ...READINESS.preciseLocation, ok: false },
          { ...READINESS.notifications, ok: false },
        ],
      }),
    );
    await tracker({ assignment: ASSIGNMENT });
    expect(screen.getByRole("alert")).toHaveTextContent(START_BLOCKED);
    expect(screen.getByText("Precise location is allowed: not yet")).toBeTruthy();
    expect(screen.getByText(READINESS.notifications.fix)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.setUpTracking }));
    expect(await screen.findByText("route:TrackingSetup")).toBeTruthy();
  });

  it("says why Start waits when the notification settings can't be checked, and still leads to setup", async () => {
    setEngine(
      engineState({
        error: START_BLOCKED,
        blockers: [
          {
            label: READINESS.notifications.label,
            fix: NOTIFICATIONS_UNCHECKED,
            ok: false,
          },
        ],
      }),
    );
    await tracker({ assignment: ASSIGNMENT });
    expect(screen.getByText("Notifications are allowed: not yet")).toBeTruthy();
    expect(screen.getByText(NOTIFICATIONS_UNCHECKED)).toBeTruthy();
    // Start stays available, so tapping it checks again.
    expect(screen.getByRole("button", { name: "Start trip" }).props.accessibilityState).not.toMatchObject({ disabled: true });
    await fireEvent.press(screen.getByRole("button", { name: APP_COPY.setUpTracking }));
    expect(await screen.findByText("route:TrackingSetup")).toBeTruthy();
  });

  it("does not offer setup when only the sign-in is missing", async () => {
    setEngine(
      engineState({
        error: START_BLOCKED,
        blockers: [{ ...READINESS.session, ok: false }],
      }),
    );
    await tracker({ assignment: ASSIGNMENT });
    expect(screen.getByText("You're signed in: not yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: APP_COPY.setUpTracking })).toBeNull();
  });

  it("links an error about Jobs to the Jobs page", async () => {
    setEngine(engineState({ error: "New installation photos are due. Send them from Jobs." }));
    await tracker({ assignment: ASSIGNMENT });
    await fireEvent.press(screen.getByRole("link", { name: "Open Jobs" }));
    // Jobs is a native screen since PR2.
    expect(await screen.findByText("route:Portal/Jobs")).toBeTruthy();
    expect(openURL).not.toHaveBeenCalled();
  });
});

describe("live trip", () => {
  it("shows time, miles and the plain tracking line while recording", async () => {
    setEngine(live({ recordedMiles: 3.26 }));
    await tracker();
    expect(screen.getByLabelText("Live trip")).toBeTruthy();
    expect(screen.getByText("12 min")).toBeTruthy();
    expect(screen.getByText("3.3")).toBeTruthy();
    expect(screen.queryByText("Being checked")).toBeNull();
    expect(health()).toContain("Tracking");
    // The shared "while the app stays open on screen" wording is never shown.
    expect(screen.queryByText(/stays open on screen/)).toBeNull();
  });

  it("says captured evidence is saved on this phone when buffered offline", async () => {
    setEngine(live({ online: false, bufferedCount: 2, capture: "needs_resume" }));
    await tracker();
    expect(health()).toContain("Saved on this phone");
    expect(screen.queryByText("Sending", { exact: true })).toBeNull();
    expect(screen.queryByText("Pings synced")).toBeNull();
    expect(screen.queryByText(/retained batches/i)).toBeNull();
  });

  it("says when updates are being sent", async () => {
    setEngine(live({ bufferedCount: 4, isSending: true, gps: "granted", lastFixAccuracyM: 7.6, faults: ["notifications_off"] }));
    await tracker();
    expect(health()).toContain("Sending");
    expect(screen.getByText("Accurate to about 8 m")).toBeTruthy();
    expect(screen.getByText(FAULT_LINES.notifications_off)).toBeTruthy();
  });

  it("says everything was sent, without claiming the app must stay on screen", async () => {
    setEngine(live({ syncedCount: 20 }));
    await tracker();
    expect(health()).toContain("Sent");
    expect(screen.queryByText(/continues on screen/)).toBeNull();
  });

  it.each([
    [{ gps: "denied" as const }, "Permission denied"],
    [{ gps: "unavailable" as const }, "Unavailable"],
    [{ gps: "idle" as const }, "Waiting…"],
  ])("shows the location state %j and links Phone check", async (patch, line) => {
    setEngine(live({ capture: "needs_resume", ...patch }));
    await tracker();
    expect(screen.getByText(line)).toBeTruthy();
    await fireEvent.press(screen.getByRole("link", { name: "Check phone settings" }));
    expect(await screen.findByText("route:PhoneCheck")).toBeTruthy();
  });

  it("names rejected updates in plain words", async () => {
    setEngine(
      live({
        rejectedSampleCount: 2,
        rejectionCodes: ["INVALID_SPEED", "SOMETHING_NEW"],
      }),
    );
    await tracker();
    expect(screen.queryByText("Needs attention")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Some trip updates weren't accepted: the recorded speed was too high.",
    );
  });

  it("offers Resume after the app was closed mid-trip", async () => {
    setEngine(live({ capture: "needs_resume" }));
    await tracker();
    expect(health()).toContain("Paused");
    await fireEvent.press(screen.getByRole("button", { name: RESUME_ACTION }));
    expect(actions.resume).toHaveBeenCalled();
  });

  it.each([
    ["the phone's location was off", "location_off"],
    ["precise location was not allowed", "location_permission"],
  ] as const)("says it is tracking again once fixes are saved after %s, and keeps the line about the gap", async (_case, fault) => {
    // The loss stays on the trip's record; the recorder is saving fresh fixes again.
    setEngine(live({ gps: "granted", lastFixAccuracyM: 7.6, faults: [fault] }));
    await tracker();
    expect(health()).toContain("Tracking");
    expect(screen.queryByText(/No new locations are being recorded/)).toBeNull();
    expect(screen.getByText("Accurate to about 8 m")).toBeTruthy();
    expect(screen.queryByRole("button", { name: RESUME_ACTION })).toBeNull();
    // What was lost is still said: the trip can no longer be declared complete.
    expect(screen.getByText(FAULT_LINES[fault])).toBeTruthy();
  });

  it.each([
    ["a trip this phone did not start", { startedElsewhere: true, capture: "off" }],
    [
      "a trip stopped here for another device",
      { capture: "stopped", captureStop: "another_device" },
    ],
    [
      "a trip another device took while this phone's End was unanswered",
      {
        capture: "stopped",
        captureStop: "another_device",
        authorityUncertain: true,
      },
    ],
  ] as const)(
    "says %s is being recorded on another device, and offers nothing to do about it",
    async (_case, patch) => {
      setEngine(live(patch));
      await tracker({ assignment: ASSIGNMENT });
      expect(screen.getAllByText(ANOTHER_DEVICE)).toHaveLength(1);
      // The trip is ended on the device that records it: no End here, not even a greyed one.
      expect(
        screen.queryByRole("button", {
          name: /End trip|Check trip status|Ending|Checking/,
        }),
      ).toBeNull();
      expect(screen.queryByRole("button", { name: RESUME_ACTION })).toBeNull();
      expect(screen.queryByRole("button", { name: "Start trip" })).toBeNull();
      expect(screen.queryByText(/continue this trip/i)).toBeNull();
      // Nothing is measured here, so there is no health to show either.
      expect(screen.queryByTestId("tracking-health")).toBeNull();
    },
  );

  it("explains a job that stopped, once", async () => {
    setEngine(
      live({
        capture: "stopped",
        captureStop: "job_stopped",
        error: JOB_STOPPED,
      }),
    );
    await tracker();
    expect(screen.getAllByText(JOB_STOPPED)).toHaveLength(1);
    expect(screen.queryByRole("button", { name: RESUME_ACTION })).toBeNull();
  });

  it("lists every fault that makes the trip incomplete", async () => {
    setEngine(
      live({
        capture: "needs_resume",
        faults: ["location_permission", "location_off", "storage"],
      }),
    );
    await tracker();
    for (const fault of ["location_permission", "location_off", "storage"] as const)
      expect(screen.getByText(FAULT_LINES[fault])).toBeTruthy();
  });
});

describe("End", () => {
  it("asks first, then ends or carries on", async () => {
    setEngine(live());
    await tracker();
    await fireEvent.press(screen.getByRole("button", { name: "End trip" }));
    expect(actions.requestEnd).toHaveBeenCalled();
    setEngine(
      live({
        endConfirmation: { complete: true, message: END_CONFIRM_COMPLETE },
      }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(END_CONFIRM_COMPLETE);
    await fireEvent.press(screen.getByRole("button", { name: "End trip" }));
    expect(actions.confirmEnd).toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Keep tracking" }));
    expect(actions.cancelEnd).toHaveBeenCalled();
  });

  it.each([
    [{ busy: true }, "Ending…"],
    [{ busy: true, authorityUncertain: true }, "Checking…"],
    [{ serverTripVerified: false }, "End trip"],
    [{ storageReady: false }, "End trip"],
  ] as const)("is disabled while %j", async (patch, label) => {
    setEngine(live(patch));
    await tracker();
    expect(screen.getByRole("button", { name: label }).props.accessibilityState).toMatchObject({ disabled: true });
  });

  it("offers a status check when End wasn't confirmed", async () => {
    setEngine(
      live({
        authorityUncertain: true,
        serverTripVerified: false,
        capture: "off",
      }),
    );
    await tracker();
    expect(health()).toContain("Check trip status");
    await fireEvent.press(screen.getByRole("button", { name: "Check trip status" }));
    expect(actions.requestEnd).toHaveBeenCalled();
  });
});

describe("notices", () => {
  it("shows the auto-ended notice until the driver dismisses it", async () => {
    setEngine(engineState({ notices: [{ id: "auto-trip-0", kind: "auto_ended", text: AUTO_ENDED_NOTICE }] }));
    await tracker({ assignment: ASSIGNMENT });
    expect(screen.getByRole("status")).toHaveTextContent(AUTO_ENDED_NOTICE);
    expect(screen.queryByRole("alert")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Got it" }));
    expect(actions.dismissNotice).toHaveBeenCalledWith("auto-trip-0");
  });

  it("says when a trip was ended on another device, until dismissed", async () => {
    setEngine(
      engineState({
        notices: [
          {
            id: "ended-elsewhere:trip-1",
            kind: "message",
            text: ENDED_ELSEWHERE,
          },
        ],
      }),
    );
    await tracker({ assignment: ASSIGNMENT });
    expect(screen.getByRole("status")).toHaveTextContent(ENDED_ELSEWHERE);
    await fireEvent.press(screen.getByRole("button", { name: "Got it" }));
    expect(actions.dismissNotice).toHaveBeenCalledWith("ended-elsewhere:trip-1");
  });

  it("shows a notice about an earlier trip with no job on screen", async () => {
    setEngine(
      engineState({
        notices: [
          {
            id: "n1",
            kind: "message",
            text: "Some earlier location updates could not be sent.",
          },
        ],
      }),
    );
    await tracker();
    expect(screen.getByRole("status")).toHaveTextContent(/earlier location updates/);
  });
});

describe("the clock", () => {
  it("moves the trip time on", async () => {
    jest.useFakeTimers({ now: Date.parse(TRIP.startedAt) + 60_000 });
    try {
      setEngine(live());
      await tracker();
      expect(screen.getByText("1 min")).toBeTruthy();
      await jest.advanceTimersByTimeAsync(61_000);
      await waitFor(() => expect(screen.getByText("2 min")).toBeTruthy());
    } finally {
      jest.useRealTimers();
    }
  });
});
