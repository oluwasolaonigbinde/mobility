import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("./application-forms", () => ({
  DriverApplicationForms: () => <p>Apply form</p>,
  NewLinkForm: () => <p>New link form</p>,
}));
vi.mock("./person-payee-form", () => ({
  PersonPayeeForm: ({
    accessToken,
    fleetName,
    toSend,
    onSent,
  }: {
    accessToken: string;
    fleetName: string | null;
    toSend: { documents: string[] } | null;
    onSent: () => void;
  }) => (
    <button onClick={onSent}>
      Details form {accessToken}
      {fleetName ? ` for ${fleetName}` : null}
      {toSend ? ` asking ${toSend.documents.join()}` : null}
    </button>
  ),
}));
vi.mock("./vehicle-form", () => ({
  VehicleForm: ({
    accessToken,
    cars,
    fleetName,
    onSent,
  }: {
    accessToken: string;
    cars: unknown[];
    fleetName: string | null;
    onSent: () => void;
  }) => (
    <button onClick={onSent}>
      Car form {accessToken} {cars.length}
      {fleetName ? ` for ${fleetName}` : null}
    </button>
  ),
}));
const later = () => new Date(Date.now() + 3_600_000).toISOString();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
async function journey(url: string, step?: string) {
  window.history.replaceState(null, "", url);
  const { ApplicationJourney } = await import("./application-journey");
  return render(<ApplicationJourney requestedStep={step} />);
}
beforeEach(() => {
  vi.resetModules();
});
afterEach(() => {
  vi.restoreAllMocks();
  window.history.replaceState(null, "", "/");
});
it("opens the details step, sending the link only in the request body and storing nothing", async () => {
  const storage = vi.spyOn(Storage.prototype, "setItem");
  const fetch = vi
    .spyOn(window, "fetch")
    .mockResolvedValue(json({ step: "details", changes_reason: null, expires_at: later() }));
  await journey("/apply?step=details#application_access_token=private-capability", "details");
  expect(await screen.findByText("Details form private-capability")).toBeInTheDocument();
  expect(window.location.href).not.toContain("private-capability");
  expect(fetch).toHaveBeenCalledTimes(1);
  const [path, init] = fetch.mock.calls[0]!;
  expect(path).toBe("/api/apply/onboarding/continue");
  expect(path).not.toContain("private-capability");
  expect(JSON.parse(String(init?.body))).toEqual({
    application_access_token: "private-capability",
  });
  expect(storage).not.toHaveBeenCalled();
});
it("loads the applicant's cars for the car step", async () => {
  vi.spyOn(window, "fetch").mockImplementation(async (path) =>
    String(path).endsWith("/continue")
      ? json({ step: "car", changes_reason: null, expires_at: later() })
      : json({ items: [{ vehicle_id: "car", plate_number: "ABC123", status: "submitted" }] }),
  );
  await journey("/apply?step=car#application_access_token=private-capability", "car");
  expect(await screen.findByText("Car form private-capability 1")).toBeInTheDocument();
});
it("shows one waiting message, not a form, while the whole application is in review", async () => {
  const fetch = vi
    .spyOn(window, "fetch")
    .mockResolvedValue(json({ step: "review", changes_reason: null, expires_at: later() }));
  await journey("/apply?step=review#application_access_token=waiting", "review");
  expect(
    await screen.findByRole("heading", { name: "We’re checking your application" }),
  ).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("We’ll email you when we’ve finished.");
  expect(screen.queryByText(/Details form|Car form/)).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
});
/** Answers each continuation in turn, and records the link every request carried. */
function answers(
  ...steps: {
    step: string;
    changes_reason?: string;
    fleet_name?: string;
    can_leave_fleet?: boolean;
  }[]
) {
  const tokens: string[] = [];
  vi.spyOn(window, "fetch").mockImplementation(async (path, init) => {
    tokens.push(JSON.parse(String(init?.body)).application_access_token);
    if (!String(path).endsWith("/continue")) return json({ items: [] });
    return json({ changes_reason: null, expires_at: later(), ...steps.shift() });
  });
  return tokens;
}
it("names the fleet that is paid, and the person can say they don't drive for it", async () => {
  const inFleet = { step: "details", fleet_name: "Eko Cabs", can_leave_fleet: true };
  answers(inFleet, { step: "details" }, { step: "details" });
  await journey("/apply#application_access_token=one-link");
  expect(await screen.findByText("Details form one-link for Eko Cabs")).toBeInTheDocument();
  expect(screen.getByText("Paid to Eko Cabs. Ask them for your share.")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "I don’t drive for Eko Cabs" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply on my own" }));
  expect(await screen.findByText("Details form one-link")).toBeInTheDocument();
  expect(screen.queryByText(/Paid to/)).toBeNull();
  expect(screen.queryByRole("button", { name: /I don’t drive for/ })).toBeNull();
});
it.each([true, false])(
  "says who is paid at the car step too, and lets the person leave the fleet there when they can: %s",
  async (canLeave) => {
    answers({ step: "car", fleet_name: "Eko Cabs", can_leave_fleet: canLeave });
    await journey("/apply#application_access_token=one-link");
    expect(await screen.findByText("Car form one-link 0 for Eko Cabs")).toBeInTheDocument();
    expect(screen.getByText("Paid to Eko Cabs. Ask them for your share.")).toBeInTheDocument();
    expect(screen.queryAllByRole("button", { name: "I don’t drive for Eko Cabs" })).toHaveLength(
      canLeave ? 1 : 0,
    );
  },
);
it("shows the step the link is for while it opens", async () => {
  vi.spyOn(window, "fetch").mockReturnValue(new Promise(() => {}));
  await journey("/apply?step=car#application_access_token=slow", "car");
  expect(await screen.findByText("Opening your application…")).toBeInTheDocument();
  expect(screen.getByRole("listitem", { current: "step" })).toHaveTextContent("Your car");
});
it("goes from Details to Car to the check in one sitting, on the same link", async () => {
  const tokens = answers({ step: "details" }, { step: "car" }, { step: "review" });
  await journey("/apply#application_access_token=one-link");
  fireEvent.click(await screen.findByRole("button", { name: "Details form one-link" }));
  fireEvent.click(await screen.findByRole("button", { name: "Car form one-link 0" }));
  expect(
    await screen.findByRole("heading", { name: "We’re checking your application" }),
  ).toBeInTheDocument();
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
    await journey("/apply#application_access_token=both");
    expect(await screen.findByText("Fix the first.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: firstForm }));
    expect(await screen.findByText("Fix the second.")).toBeInTheDocument();
    expect(screen.queryByText("Fix the first.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: secondForm }));
    expect(
      await screen.findByRole("heading", { name: "We’re checking your application" }),
    ).toBeInTheDocument();
  },
);
it("shows the reviewer's reason as given above the form when changes are needed", async () => {
  const reason = "Your ID details do not match. Please check them.";
  vi.spyOn(window, "fetch").mockImplementation(async (path) =>
    String(path).endsWith("/continue")
      ? json({
          step: "car",
          changes_reason: reason,
          expires_at: later(),
        })
      : json({ items: [] }),
  );
  await journey("/apply?step=car#application_access_token=fix-it", "car");
  expect(await screen.findByText("Car form fix-it 0")).toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "Changes needed" })).toBeInTheDocument();
  expect(screen.getByText(reason)).toBeInTheDocument();
});
it("asks only for the parts the reviewer marked", async () => {
  vi.spyOn(window, "fetch").mockResolvedValue(
    json({
      step: "details",
      changes_reason: "Your photo isn't clear. Take a new one.",
      details_to_send: { documents: ["driver_photo"], nin: false, bank: false, agreement: false },
      expires_at: later(),
    }),
  );
  await journey("/apply#application_access_token=one-part");
  expect(await screen.findByText("Details form one-part asking driver_photo")).toBeInTheDocument();
});
it("gives the car form the fleet the papers must name", async () => {
  vi.spyOn(window, "fetch").mockImplementation(async (path) =>
    String(path).endsWith("/continue")
      ? json({ step: "car", changes_reason: null, fleet_name: "Eko Cabs", expires_at: later() })
      : json({ items: [] }),
  );
  await journey("/apply#application_access_token=fleet-car");
  expect(await screen.findByText("Car form fleet-car 0 for Eko Cabs")).toBeInTheDocument();
});
it("treats a step it does not know as an unavailable link", async () => {
  vi.spyOn(window, "fetch").mockResolvedValue(
    json({ step: "approved", changes_reason: null, expires_at: later() }),
  );
  await journey("/apply?step=details#application_access_token=odd", "details");
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.queryByText(/Details form|Car form/)).toBeNull();
});
it.each([404, 410])(
  "explains an expired or used link (%s), including where approved drivers should look",
  async (status) => {
    vi.spyOn(window, "fetch").mockResolvedValue(json({ code: "NOT_FOUND" }, status));
    await journey("/apply?step=details#application_access_token=used-link", "details");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This application link isn't available.",
    );
    expect(
      screen.getByText("If you've been approved, check your email for your account set-up link."),
    ).toBeInTheDocument();
    expect(screen.getByText("New link form")).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 1, name: "Continue your application" }),
    ).toBeInTheDocument();
    // No step is shown as reached: we don't know which one they are on.
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByText(/Details form/)).toBeNull();
  },
);
it.each(["details", "car", "review"])(
  "asks for a new link, without an error or request, when a review email opens the %s step",
  async (step) => {
    const fetch = vi.spyOn(window, "fetch");
    await journey(`/apply?step=${step}`, step);
    expect(await screen.findByText("New link form")).toBeInTheDocument();
    expect(
      screen.getByText("If you've been approved, check your email for your account set-up link."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("list")).toBeNull();
    expect(screen.queryByText(/Details form|Car form/)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  },
);
it("shows the normal apply form when no link or step is present", async () => {
  const fetch = vi.spyOn(window, "fetch");
  await journey("/apply");
  expect(await screen.findByText("Apply form")).toBeInTheDocument();
  expect(fetch).not.toHaveBeenCalled();
});
it("ignores a stale answer once a newer link arrives", async () => {
  let releaseFirst: (response: Response) => void = () => {};
  vi.spyOn(window, "fetch").mockImplementation(async (_path, init) => {
    const token = JSON.parse(String(init?.body)).application_access_token;
    if (token === "first")
      return new Promise<Response>((resolve) => {
        releaseFirst = resolve;
      });
    return json({
      step: "details",
      changes_reason: null,
      expires_at: later(),
    });
  });
  await journey("/apply?step=details#application_access_token=first", "details");
  await waitFor(() => expect(window.fetch).toHaveBeenCalledTimes(1));
  await act(async () => {
    window.history.replaceState(null, "", "/apply?step=details#application_access_token=second");
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
  expect(await screen.findByText("Details form second")).toBeInTheDocument();
  await act(async () =>
    releaseFirst(json({ step: "details", changes_reason: null, expires_at: later() })),
  );
  expect(screen.getByText("Details form second")).toBeInTheDocument();
  expect(screen.queryByText(/first/)).toBeNull();
});
it("rejects an answer that has already expired", async () => {
  vi.spyOn(window, "fetch").mockResolvedValue(
    json({
      step: "details",
      changes_reason: null,
      expires_at: new Date(Date.now() - 1000).toISOString(),
    }),
  );
  await journey("/apply?step=details#application_access_token=old", "details");
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.queryByText(/Details form/)).toBeNull();
});
