jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);
jest.mock("../src/screens/apply/ApplicationForms", () => {
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    DriverApplicationForms: ({
      fleet,
      terms,
      paste,
    }: {
      fleet?: { name: string; onLeave: () => void };
      terms: React.ReactNode;
      paste: (sent: boolean) => React.ReactNode;
    }) => (
      <>
        <Text>Apply form</Text>
        {terms}
        {fleet ? <Text onPress={fleet.onLeave}>Joining {fleet.name}</Text> : null}
        {paste(false)}
      </>
    ),
    NewLinkForm: () => <Text>New link form</Text>,
  };
});
jest.mock("../src/screens/apply/PersonPayeeForm", () => {
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    PersonPayeeForm: ({ accessToken, fleetName, onSent }: { accessToken: string; fleetName: string | null; onSent: () => void }) => (
      <Text onPress={onSent}>
        Details form {accessToken}
        {fleetName ? ` for ${fleetName}` : ""}
      </Text>
    ),
  };
});
jest.mock("../src/screens/apply/VehicleForm", () => {
  const { Text } = jest.requireActual<typeof import("react-native")>("react-native");
  return {
    VehicleForm: ({ accessToken, cars, onSent }: { accessToken: string; cars: unknown[]; onSent: () => void }) => (
      <Text onPress={onSent}>
        Car form {accessToken} {cars.length}
      </Text>
    ),
  };
});

import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { ApiError } from "@web/lib/api/errors";
import { APPLY_LINK_COPY, handOverApplicationLink, takeApplicationLink } from "../src/apply/application-link";
import { setLogSink } from "../src/log/logger";
import { ApplyScreen } from "../src/screens/ApplyScreen";
import { SITE, clipboard, publicApi, renderScreen, resetHooks, setSession } from "./helpers/screen-hooks";

/**
 * The website's `app/apply/page.test.tsx` and `application-journey.test.tsx`, scenario
 * by scenario, on the app's Apply screen. The website reads the link from the address
 * bar; the app takes it from "Paste the link from your email" (or an App Link's
 * hand-over), so each scenario opens its link that way. Then the app's own rules: only
 * an application link on this website is read, the clipboard and field are cleared,
 * and nothing of the link outlives the screen.
 */

const later = () => new Date(Date.now() + 3_600_000).toISOString();
const continuation = (patch: Record<string, unknown> = {}) => ({
  step: "details",
  changes_reason: null,
  expires_at: later(),
  ...patch,
});
const CONTINUE = "/api/v1/auth/driver-onboarding/continue";
const VEHICLES = "/api/v1/auth/driver-onboarding/vehicles";
const linkFor = (token: string, step = "details") =>
  `${SITE}/apply?step=${step}#application_access_token=${encodeURIComponent(token)}`;

const logged: string[] = [];
beforeEach(() => {
  resetHooks();
  setSession({ status: "signed_out", driverId: null });
  takeApplicationLink();
  logged.length = 0;
  setLogSink((_level, event, fields) => logged.push(JSON.stringify({ event, fields })));
});
afterAll(() => setLogSink(null));

const open = (step?: string) => renderScreen(ApplyScreen, "Apply", step ? { step } : undefined);
async function paste(text: string) {
  clipboard.getString.mockResolvedValue(text);
  await fireEvent.changeText(screen.getByLabelText(APPLY_LINK_COPY.pasteAction), text);
}
const continueAnswer = (answer: unknown) =>
  publicApi.POST.mockImplementation(async (path: string) => {
    if (path === CONTINUE) {
      if (answer instanceof Error) throw answer;
      return { data: answer };
    }
    return { data: { items: [] } };
  });

const NO_WAITING_LIST =
  "There is no waiting list. We accept you once your details, documents and car pass our checks. Pay starts only once a campaign is running on your car. Paid every week, usually on Monday, for the week that ended on Sunday.";

describe("Apply page (website app/apply/page.tsx)", () => {
  it("hands the first step what being accepted means", async () => {
    await open();
    expect(screen.getByText("Apply form")).toBeTruthy();
    expect(screen.getByText(NO_WAITING_LIST)).toBeTruthy();
  });
});

describe("A fleet's joining link", () => {
  const join = () => renderScreen(ApplyScreen, "Apply", { fleet: "c0de" });

  it("names the fleet, and applying without it drops the code", async () => {
    publicApi.GET.mockResolvedValue({ data: { name: "Eko Cabs" } });
    await join();
    await fireEvent.press(await screen.findByText("Joining Eko Cabs"));
    expect(publicApi.GET).toHaveBeenCalledWith("/api/v1/auth/fleets/{join_code}", {
      params: { path: { join_code: "c0de" } },
    });
    expect(await screen.findByText("Apply form")).toBeTruthy();
    expect(screen.queryByText("Joining Eko Cabs")).toBeNull();
  });

  it.each([
    [new ApiError(404, { code: "FLEET_LINK_INVALID", message: "raw" }), /This joining link doesn't work\. Check it with the fleet\./],
    [new Error("offline"), /Try again in a few minutes/],
  ])("shows no form for a link it can't use", async (error, words) => {
    publicApi.GET.mockRejectedValue(error);
    await join();
    expect(await screen.findByRole("alert")).toHaveTextContent(words);
    expect(screen.queryByText("Apply form")).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Apply without a fleet" }));
    expect(await screen.findByText("Apply form")).toBeTruthy();
  });

  it("says who is paid, and lets the applicant say they don't drive for the fleet", async () => {
    const answers = [continuation({ fleet_name: "Eko Cabs", can_leave_fleet: true }), continuation()];
    let refused = true;
    publicApi.POST.mockImplementation(async (path: string) => {
      if (path === CONTINUE) return { data: answers.shift() };
      expect(path).toBe("/api/v1/auth/driver-onboarding/leave-fleet");
      if (refused) {
        refused = false;
        throw new Error("offline");
      }
      return { data: {} };
    });
    await open();
    await paste(linkFor("one-link"));
    expect(await screen.findByText("Details form one-link for Eko Cabs")).toBeTruthy();
    expect(screen.getByText("Paid to Eko Cabs. Ask them for your share.")).toBeTruthy();
    const ask = () => fireEvent.press(screen.getByRole("button", { name: "I don’t drive for Eko Cabs" }));
    const leave = async () => {
      await ask();
      await fireEvent.press(screen.getByRole("button", { name: "Apply on my own" }));
    };
    // A slip can be taken back before anything is sent.
    await ask();
    expect(screen.getByText("You don't drive for Eko Cabs?")).toBeTruthy();
    expect(screen.getByText(/You'll be paid yourself/)).toBeTruthy();
    await fireEvent.press(screen.getByRole("button", { name: "Go back" }));
    expect(screen.queryByText("You don't drive for Eko Cabs?")).toBeNull();
    expect(publicApi.POST).toHaveBeenCalledTimes(1);
    await leave();
    expect(await screen.findByRole("alert")).toBeTruthy();
    await leave();
    expect(await screen.findByText("Details form one-link")).toBeTruthy();
    // Being paid yourself is the usual thing, so nothing says it.
    expect(screen.queryByText(/Paid to/)).toBeNull();
  });

  it.each([true, false])(
    "says who is paid at the car step too, and lets the person leave the fleet there when they can: %s",
    async (canLeave) => {
      publicApi.POST.mockImplementation(async (path: string) => ({
        data:
          path === CONTINUE
            ? continuation({ step: "car", fleet_name: "Eko Cabs", can_leave_fleet: canLeave })
            : { items: [] },
      }));
      await open("car");
      await paste(linkFor("one-link", "car"));
      expect(await screen.findByText("Car form one-link 0")).toBeTruthy();
      expect(screen.getByText("Paid to Eko Cabs. Ask them for your share.")).toBeTruthy();
      expect(screen.queryAllByRole("button", { name: "I don’t drive for Eko Cabs" })).toHaveLength(canLeave ? 1 : 0);
    },
  );
});

describe("Application journey (website application-journey.tsx)", () => {
  it("opens the details step, sending the link only in the request body and storing nothing", async () => {
    continueAnswer(continuation());
    await open();
    await paste(linkFor("private-capability"));
    expect(await screen.findByText("Details form private-capability")).toBeTruthy();
    expect(publicApi.POST).toHaveBeenCalledTimes(1);
    const [path, init] = publicApi.POST.mock.calls[0]!;
    expect(path).toBe(CONTINUE);
    expect(init.body).toEqual({ application_access_token: "private-capability" });
    expect(init.params).toBeUndefined();
    // The link is read once: the clipboard that held it and the field are emptied.
    expect(clipboard.setString).toHaveBeenCalledWith("");
    expect(screen.queryByDisplayValue(/private-capability/)).toBeNull();
    expect(logged.join("\n")).not.toContain("private-capability");
  });

  it("loads the applicant's cars for the car step", async () => {
    publicApi.POST.mockImplementation(async (path: string) =>
      path === CONTINUE
        ? { data: continuation({ step: "car" }) }
        : { data: { items: [{ vehicle_id: "car", plate_number: "ABC123", status: "submitted" }] } },
    );
    await open("car");
    await paste(linkFor("private-capability", "car"));
    expect(await screen.findByText("Car form private-capability 1")).toBeTruthy();
    // Said on applying and while we check, not on the steps between.
    expect(screen.queryByText(NO_WAITING_LIST)).toBeNull();
    expect(publicApi.POST.mock.calls.map(([path]) => path)).toEqual([CONTINUE, VEHICLES]);
    expect(publicApi.POST.mock.calls[1]![1].body).toEqual({ application_access_token: "private-capability" });
  });

  it("shows one waiting message, not a form, while the whole application is in review", async () => {
    continueAnswer(continuation({ step: "review" }));
    await open("review");
    await paste(linkFor("waiting", "review"));
    expect(await screen.findByRole("header", { name: "We’re checking your application" })).toBeTruthy();
    expect(screen.getByRole("status")).toHaveTextContent("We’ll email you when we’ve finished.");
    expect(screen.getByText(NO_WAITING_LIST)).toBeTruthy();
    expect(screen.queryByText(/Details form|Car form/)).toBeNull();
    expect(publicApi.POST).toHaveBeenCalledTimes(1);
  });

  /** Answers each continuation in turn, and records the link every request carried. */
  function answers(...steps: Record<string, unknown>[]) {
    const tokens: string[] = [];
    publicApi.POST.mockImplementation(
      async (path: string, init: { body: { application_access_token: string } }) => {
        tokens.push(init.body.application_access_token);
        return { data: path === CONTINUE ? continuation(steps.shift()) : { items: [] } };
      },
    );
    return tokens;
  }

  it("goes from Details to Car to the check in one sitting, on the same link", async () => {
    const tokens = answers({ step: "details" }, { step: "car" }, { step: "review" });
    await open();
    await paste(linkFor("one-link"));
    await fireEvent.press(await screen.findByText("Details form one-link"));
    await fireEvent.press(await screen.findByText("Car form one-link 0"));
    expect(await screen.findByRole("header", { name: "We’re checking your application" })).toBeTruthy();
    expect(new Set(tokens)).toEqual(new Set(["one-link"]));
  });

  it.each([
    ["details", "Details form both", "car", "Car form both 0"],
    ["car", "Car form both 0", "details", "Details form both"],
  ])(
    "goes from a corrected %s part straight to the other part that needs a change",
    async (first, firstForm, second, secondForm) => {
      answers(
        { step: first, changes_reason: "Fix the first." },
        { step: second, changes_reason: "Fix the second." },
        { step: "review" },
      );
      await open();
      await paste(linkFor("both"));
      expect(await screen.findByText("Fix the first.")).toBeTruthy();
      await fireEvent.press(screen.getByText(firstForm));
      expect(await screen.findByText("Fix the second.")).toBeTruthy();
      expect(screen.queryByText("Fix the first.")).toBeNull();
      await fireEvent.press(screen.getByText(secondForm));
      expect(await screen.findByRole("header", { name: "We’re checking your application" })).toBeTruthy();
    },
  );

  it("shows the reviewer's reason as given above the form when changes are needed", async () => {
    const reason = "Your ID details do not match. Please check them.";
    continueAnswer(continuation({ step: "car", changes_reason: reason }));
    await open("car");
    await paste(linkFor("fix-it", "car"));
    expect(await screen.findByText("Car form fix-it 0")).toBeTruthy();
    expect(screen.getByRole("header", { name: "Changes needed" })).toBeTruthy();
    expect(screen.getByText(reason)).toBeTruthy();
  });

  it("treats a step it does not know as an unavailable link", async () => {
    continueAnswer(continuation({ step: "approved" }));
    await open("details");
    await paste(linkFor("odd"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(/Details form|Car form/)).toBeNull();
  });

  it.each([404, 410])(
    "explains an expired or used link (%s), including where approved drivers should look",
    async (status) => {
      continueAnswer(new ApiError(status, { code: "NOT_FOUND", message: "hidden" }));
      await open("details");
      await paste(linkFor("used-link"));
      expect(await screen.findByRole("alert")).toHaveTextContent(/This application link isn't available\./);
      expect(screen.getByText("If you've been approved, check your email for your account set-up link.")).toBeTruthy();
      expect(screen.getByText("New link form")).toBeTruthy();
      expect(screen.getByRole("header", { name: "Continue your application" })).toBeTruthy();
      // No step is shown as reached: we don't know which one they are on.
      expect(screen.queryByLabelText(/^Application steps/)).toBeNull();
      expect(screen.queryByText(/Details form/)).toBeNull();
      expect(screen.queryByText("hidden")).toBeNull();
      // App only: approved applicants paste their set-up link on account setup.
      await fireEvent.press(screen.getByRole("link", { name: "Set up your driver account" }));
      expect(await screen.findByText("route:AccountSetup")).toBeTruthy();
    },
  );

  it.each(["details", "car", "review"])(
    "asks for a new link, without an error or request, when a review email opens the %s step",
    async (step) => {
      await open(step);
      expect(await screen.findByText("New link form")).toBeTruthy();
      expect(screen.getByText("If you've been approved, check your email for your account set-up link.")).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.queryByLabelText(/^Application steps/)).toBeNull();
      expect(screen.queryByText(/Details form|Car form/)).toBeNull();
      expect(publicApi.POST).not.toHaveBeenCalled();
      // The new link can be pasted right there.
      expect(screen.getByLabelText(APPLY_LINK_COPY.pasteAction)).toBeTruthy();
    },
  );

  it("shows the step the link is for while it opens", async () => {
    publicApi.POST.mockReturnValue(new Promise(() => undefined));
    handOverApplicationLink("slow");
    await open("car");
    expect(await screen.findByText("Opening your application…")).toBeTruthy();
    expect(screen.getByLabelText("Application steps: step 3 of 3")).toBeTruthy();
  });

  it("shows the normal apply form when no link or step is present", async () => {
    await open();
    expect(await screen.findByText("Apply form")).toBeTruthy();
    expect(publicApi.POST).not.toHaveBeenCalled();
  });

  it("ignores a stale answer once a newer link arrives", async () => {
    let releaseFirst: (value: unknown) => void = () => undefined;
    publicApi.POST.mockImplementation(async (_path: string, init: { body: { application_access_token: string } }) => {
      if (init.body.application_access_token === "first")
        return new Promise((resolve) => {
          releaseFirst = resolve;
        });
      return { data: continuation() };
    });
    await open("details");
    await act(async () => handOverApplicationLink("first"));
    await waitFor(() => expect(publicApi.POST).toHaveBeenCalledTimes(1));
    await act(async () => handOverApplicationLink("second"));
    expect(await screen.findByText("Details form second")).toBeTruthy();
    await act(async () => releaseFirst({ data: continuation() }));
    expect(screen.getByText("Details form second")).toBeTruthy();
    expect(screen.queryByText(/first/)).toBeNull();
  });

  it("rejects an answer that has already expired", async () => {
    continueAnswer(continuation({ expires_at: new Date(Date.now() - 1000).toISOString() }));
    await open("details");
    await paste(linkFor("old"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(/Details form/)).toBeNull();
  });
});

describe("Application link on the phone (app only)", () => {
  it("opens a link an App Link handed over before the screen opened, once", async () => {
    continueAnswer(continuation());
    handOverApplicationLink("handed-over");
    await open("details");
    expect(await screen.findByText("Details form handed-over")).toBeTruthy();
    expect(takeApplicationLink()).toBeNull();
  });

  it("shows an App Link that carried no usable token as an unavailable link", async () => {
    handOverApplicationLink(null);
    await open("details");
    expect(await screen.findByRole("alert")).toHaveTextContent(/This application link isn't available\./);
    expect(publicApi.POST).not.toHaveBeenCalled();
  });

  it.each([
    ["not a link", "application_access_token=x", APPLY_LINK_COPY.notALink],
    ["another site", "https://evil.example/apply#application_access_token=x", APPLY_LINK_COPY.wrongSite],
    ["plain http", "http://cardvert.example/apply#application_access_token=x", APPLY_LINK_COPY.wrongSite],
    ["a reset link", `${SITE}/reset-password#token=x`, APPLY_LINK_COPY.wrongPage],
    ["an account set-up link", `${SITE}/driver-account-setup#token=x`, APPLY_LINK_COPY.wrongPage],
  ])("refuses %s without sending anything or touching the clipboard", async (_name, text, message) => {
    await open();
    await paste(text);
    expect(await screen.findByText(message)).toBeTruthy();
    expect(publicApi.POST).not.toHaveBeenCalled();
    expect(clipboard.setString).not.toHaveBeenCalled();
    expect(screen.getByText("Apply form")).toBeTruthy();
  });

  it.each([
    ["no token", `${SITE}/apply?step=details`],
    ["two tokens", `${SITE}/apply#application_access_token=one&application_access_token=two`],
    ["a token with spaces", `${SITE}/apply#application_access_token=a%20b`],
  ])("opens an application link with %s as unavailable, as the website does", async (_name, text) => {
    await open();
    await paste(text);
    expect(await screen.findByRole("alert")).toHaveTextContent(/This application link isn't available\./);
    expect(publicApi.POST).not.toHaveBeenCalled();
    expect(screen.getByText("New link form")).toBeTruthy();
  });

  it("forgets the link when it expires", async () => {
    continueAnswer(continuation({ expires_at: new Date(Date.now() + 300).toISOString() }));
    await open();
    await paste(linkFor("short-lived"));
    expect(await screen.findByText("Details form short-lived")).toBeTruthy();
    expect(await screen.findByRole("alert", {}, { timeout: 2000 })).toHaveTextContent(
      /This application link isn't available\./,
    );
    expect(screen.queryByText(/short-lived/)).toBeNull();
  });

  it("keeps nothing of the link once the applicant leaves Apply", async () => {
    continueAnswer(continuation());
    const first = await open();
    await paste(linkFor("left-behind"));
    expect(await screen.findByText("Details form left-behind")).toBeTruthy();
    await first.unmount();
    await open();
    expect(await screen.findByText("Apply form")).toBeTruthy();
    expect(screen.queryByText(/left-behind/)).toBeNull();
    expect(publicApi.POST).toHaveBeenCalledTimes(1);
  });

  it("drops a pasted answer once the applicant has left", async () => {
    let release: (value: unknown) => void = () => undefined;
    publicApi.POST.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const view = await open();
    await paste(linkFor("in-flight"));
    await waitFor(() => expect(publicApi.POST).toHaveBeenCalledTimes(1));
    expect(publicApi.POST.mock.calls[0]![1].signal.aborted).toBe(false);
    await view.unmount();
    expect(publicApi.POST.mock.calls[0]![1].signal.aborted).toBe(true);
    await act(async () => release({ data: continuation() }));
  });
});
