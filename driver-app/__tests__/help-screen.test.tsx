jest.mock("../src/runtime/hooks", () => jest.requireActual("./helpers/screen-hooks").hooksModule);
jest.mock("../src/platform/expo", () => {
  let n = 0;
  return { expoRandom: { randomUUID: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}` } };
});

import { fireEvent, screen, waitFor, within } from "@testing-library/react-native";
import { ApiError } from "@web/lib/api/errors";
import { loadHelp, raiseComplaint, sendFollowUp } from "../src/help/help-data";
import { HelpTab } from "../src/navigation/HelpTab";
import { api, renderScreen, resetHooks, setSession } from "./helpers/screen-hooks";

/**
 * The website's driver Help tests (`driver/(portal)/help/page.test.tsx`,
 * `components/complaints/complainant-pages.test.tsx`, `forms.test.tsx` and
 * `lib/complaints/actions.test.ts`, driver side), ported to the app's Help and
 * Conversation screens and their data module.
 */

const ID = "00000000-0000-4000-8000-0000000000aa";
const TRIP = "00000000-0000-4000-8000-0000000000bb";
const JOB = "00000000-0000-4000-8000-0000000000cc";
const REQUEST = "00000000-0000-4000-8000-0000000000ee";
const LIST = "/api/v1/driver/complaints";
const OPTIONS = "/api/v1/driver/complaints/reference-options";
const ACTIVE = "/api/v1/driver/campaign-assignments/active";
const DETAIL = "/api/v1/driver/complaints/{complaint_id}";
const MESSAGES = "/api/v1/driver/complaints/{complaint_id}/messages";

const summary = {
  id: ID,
  category: "trip_or_tracking",
  status: "answered",
  reference_type: "trip",
  reference_label: "Trip on 3 Sep 2026, 08:15 (Nigeria time, WAT)",
  created_at: "2026-09-03T07:15:00Z",
  last_message_at: "2026-09-03T09:00:00Z",
  waiting_on_you: true,
};
const options = {
  campaigns: [{ id: JOB, label: "Lagos Launch" }],
  trips: [{ id: TRIP, label: "Trip on 3 Sep 2026, 08:15 (Nigeria time, WAT)" }],
  payouts: [],
};
const conversation = {
  ...summary,
  status: "resolved",
  messages: [
    { sender: "you", body: "Still wrong", sent_at: "2026-09-03T08:00:00Z" },
    { sender: "terrax_media", body: "Corrected", sent_at: "2026-09-03T09:00:00Z" },
  ],
};

function apiError(status: number, code: string) {
  return new ApiError(status, { code, message: "server text" });
}

function answer(answers: Record<string, unknown>) {
  api.GET.mockImplementation(async (path: string) => {
    const all: Record<string, unknown> = {
      [ACTIVE]: { assignment: null },
      [LIST]: { items: [summary], total: 1 },
      [OPTIONS]: options,
      [DETAIL]: conversation,
      ...answers,
    };
    if (!(path in all)) throw new Error(`Unexpected request: ${path}`);
    const value = all[path];
    if (value instanceof Error) throw value;
    return { data: typeof value === "function" ? await (value as () => unknown)() : value };
  });
}

beforeEach(() => resetHooks());

async function choose(field: string, option: string) {
  await fireEvent.press(screen.getByRole("button", { name: field }));
  await fireEvent.press(screen.getByRole("radio", { name: option }));
}

describe("driver Help page", () => {
  it("lists complaints in plain words with links and a raise form", async () => {
    answer({});
    await renderScreen(HelpTab);
    const row = await screen.findByRole("link", { name: /Trips and tracking/ });
    expect(screen.getAllByRole("header", { name: "Help" }).length).toBe(1);
    expect(screen.getAllByRole("header", { name: "Get help" }).length).toBe(1);
    expect(within(row).getByText("Terrax Media replied")).toBeTruthy();
    expect(within(row).getByText(/3 Sep 2026, 10:00 WAT/)).toBeTruthy();
    expect(screen.getByText("Terrax Media replied to one of your messages.")).toBeTruthy();
    // Record identifiers are option values only, never visible text.
    expect(screen.queryByText(new RegExp(TRIP))).toBeNull();
    await fireEvent.press(screen.getByRole("button", { name: "Which job is this about? (optional)" }));
    expect(screen.getByRole("radio", { name: "Lagos Launch" })).toBeTruthy();
    // One group, the driver's jobs; no trips or payouts to choose from.
    expect(screen.getByText("Jobs")).toBeTruthy();
    expect(screen.queryByText("Payouts")).toBeNull();
    expect(screen.queryByRole("radio", { name: options.trips[0]!.label })).toBeNull();
    expect(api.GET).toHaveBeenCalledWith(LIST);
  });

  it("opens a conversation from its row, and Back to the list", async () => {
    answer({});
    await renderScreen(HelpTab);
    await fireEvent.press(await screen.findByRole("link", { name: /Trips and tracking/ }));
    expect(await screen.findByText("Corrected")).toBeTruthy();
    expect(api.GET).toHaveBeenCalledWith(DETAIL, { params: { path: { complaint_id: ID } } });
    await fireEvent.press(screen.getByRole("link", { name: "← My messages and requests" }));
    expect(await screen.findByRole("link", { name: /Trips and tracking/ })).toBeTruthy();
  });

  it("shows the empty state and a form that explains missing records", async () => {
    answer({ [LIST]: { items: [], total: 0 }, [OPTIONS]: new Error("offline") });
    await renderScreen(HelpTab);
    expect(await screen.findByText("You haven't sent any messages.")).toBeTruthy();
    expect(screen.getByText(/Your jobs couldn't be loaded/)).toBeTruthy();
  });

  it("offers a retry when the list fails", async () => {
    answer({ [LIST]: undefined });
    await renderScreen(HelpTab);
    expect(await screen.findByText("Your messages couldn't be loaded")).toBeTruthy();
    answer({ [LIST]: { items: [], total: 0 } });
    await fireEvent.press(screen.getByRole("link", { name: "Try again" }));
    expect(await screen.findByText("You haven't sent any messages.")).toBeTruthy();
  });

  it("hides the form without a driver profile", async () => {
    answer({ [LIST]: apiError(404, "DRIVER_PROFILE_NOT_FOUND"), [OPTIONS]: apiError(404, "DRIVER_PROFILE_NOT_FOUND") });
    await renderScreen(HelpTab);
    expect(await screen.findByText(/once your driver profile is set up/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send message" })).toBeNull();
    expect(screen.getAllByRole("header", { name: "Help" }).length).toBe(1);
    expect(screen.queryByRole("header", { name: "Get help" })).toBeNull();
  });

  it("shows nothing to read while signed out", async () => {
    setSession({ status: "lapsed", lapseReason: "expired" });
    await renderScreen(HelpTab);
    expect(screen.getByText("Your messages couldn't be loaded")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Try again" })).toBeNull();
    expect(api.GET).not.toHaveBeenCalled();
  });

  it("explains two live jobs while keeping support available", async () => {
    answer({ [ACTIVE]: apiError(409, "MULTIPLE_ACTIVE_ASSIGNMENTS") });
    await renderScreen(HelpTab);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Two jobs are live on your account. Please contact support so we can fix it.",
    );
    expect(screen.getByText(/Your accepted job keeps its agreed pay terms/)).toBeTruthy();
    expect(screen.queryByText(/Your day rate is/)).toBeNull();
  });

  it("explains the accepted proportional in-area job rate", async () => {
    answer({
      [ACTIVE]: {
        assignment: {
          offer_terms: {
            payout: {
              formula_version: "payout_v4",
              shortfall_strategy: "proportional",
              daily_rate_naira: "10000.00",
              daily_target_miles: "70",
              outside_area_weight: "0.0000",
            },
          },
        },
      },
    });
    await renderScreen(HelpTab);
    expect(
      await screen.findByText(
        "Your day rate is ₦10,000.00 for 70 miles inside the campaign area; shorter days earn a proportional share, up to the day rate.",
      ),
    ).toBeTruthy();
  });

  it.each([
    {},
    { assignment: null },
    { assignment: { offer_terms: {} } },
    { assignment: { offer_terms: { payout: { formula_version: "unknown" } } } },
    { assignment: { offer_terms: { payout: { formula_version: "payout_v4" } } } },
  ])("does not invent pay values without an accepted daily-rate offer: %j", async (data) => {
    api.GET.mockImplementation(async (path: string) => ({ data: path === ACTIVE ? data : { items: [] } }));
    const help = await loadHelp(api as never);
    expect(help.payText).toMatch(/Your accepted job keeps its agreed pay terms/);
  });

  it("keeps support available when the pay read fails, without a fabricated rate", async () => {
    answer({ [ACTIVE]: apiError(503, "UNAVAILABLE") });
    await renderScreen(HelpTab);
    expect(await screen.findByText(/contact support for help with your calculation/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("links Phone setup to the native Phone check", async () => {
    answer({});
    await renderScreen(HelpTab);
    await fireEvent.press(await screen.findByRole("button", { name: "Phone setup" }));
    await fireEvent.press(screen.getByRole("link", { name: "Check this phone" }));
    expect(await screen.findByText("route:PhoneCheck")).toBeTruthy();
  });
});

describe("raising a request", () => {
  it("raises with a category, optional job and message, and opens the new conversation", async () => {
    answer({});
    api.POST.mockResolvedValue({ data: { id: ID } });
    await renderScreen(HelpTab);
    await screen.findByRole("link", { name: /Trips and tracking/ });
    await fireEvent.press(screen.getByRole("button", { name: "What is it about?" }));
    expect(screen.queryByRole("radio", { name: "Billing or invoices" })).toBeNull();
    await fireEvent.press(screen.getByRole("radio", { name: "Pay or payouts" }));
    await choose("Which job is this about? (optional)", "Lagos Launch");
    await fireEvent.changeText(screen.getByLabelText("Tell us what happened"), "  Paid short  ");
    await fireEvent.press(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByText("Corrected")).toBeTruthy();
    expect(api.POST).toHaveBeenCalledWith(LIST, {
      body: {
        category: "pay_or_payout",
        message: "Paid short",
        client_request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        reference_type: "campaign",
        reference_id: JOB,
      },
    });
  });

  it("validates before calling the server and shows server refusals", async () => {
    answer({});
    await renderScreen(HelpTab);
    await screen.findByRole("link", { name: /Trips and tracking/ });
    await fireEvent.press(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Choose what you need help with");
    await choose("What is it about?", "Something else");
    await fireEvent.press(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Write a message first");
    expect(api.POST).not.toHaveBeenCalled();

    api.POST.mockRejectedValueOnce(apiError(404, "COMPLAINT_REFERENCE_NOT_FOUND"));
    await fireEvent.changeText(screen.getByLabelText("Tell us what happened"), "Hi");
    await fireEvent.press(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "We couldn't find that record in your account. Choose another one or leave it out.",
      ),
    );
    // The same message, sent again, keeps its key so the server can recognise the retry.
    api.POST.mockRejectedValueOnce(new Error("offline"));
    await fireEvent.press(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledTimes(2));
    const [first, second] = api.POST.mock.calls.map((call) => call[1].body.client_request_id);
    expect(first).toBe(second);
    expect(screen.getByLabelText("Tell us what happened").props.value).toBe("Hi");
  });
});

describe("raise and follow-up rules (the website's actions)", () => {
  beforeEach(() => api.POST.mockResolvedValue({ data: { id: ID } }));

  it("omits the job when none is chosen and refuses a bad record", async () => {
    expect(
      await raiseComplaint(api as never, { category: "account", message: "Help", reference: "", clientRequestId: REQUEST }),
    ).toEqual({ complaintId: ID });
    expect(api.POST).toHaveBeenCalledWith(LIST, {
      body: { category: "account", message: "Help", client_request_id: REQUEST },
    });
    expect(
      await raiseComplaint(api as never, { category: "account", message: "x", reference: "trip:nope", clientRequestId: REQUEST }),
    ).toEqual({ error: "Choose a record from the list" });
  });

  it.each([
    [apiError(404, "DRIVER_PROFILE_NOT_FOUND"), "Your account can't use Help right now. Sign in again, then try again."],
    [apiError(401, "INVALID_TOKEN"), "You've been signed out. Sign in again, then try again."],
    [apiError(409, "COMPLAINT_REPLAY_CONFLICT"), "This was already sent with different details. Refresh the page to see it."],
    [apiError(422, "COMPLAINT_CATEGORY_NOT_ALLOWED"), "Some details weren't accepted. Check them and try again."],
    [apiError(500, "INTERNAL"), "Cardvert couldn't send this right now. Try again in a moment."],
    [new Error("offline"), "Cardvert couldn't send this right now. Check your connection and try again."],
  ])("explains server refusals in plain words (%#)", async (error, message) => {
    api.POST.mockRejectedValueOnce(error);
    expect(
      await raiseComplaint(api as never, { category: "other", message: "Hi", reference: "", clientRequestId: REQUEST }),
    ).toEqual({ error: message });
  });

  it("treats an empty success body as a failed send", async () => {
    api.POST.mockResolvedValueOnce({});
    expect(
      await raiseComplaint(api as never, { category: "other", message: "Hi", reference: "", clientRequestId: REQUEST }),
    ).toEqual({ error: "Cardvert couldn't send this right now. Check your connection and try again." });
  });

  it("adds a message, and explains a full conversation and a missing complaint", async () => {
    const input = { complaintId: ID, message: "Any news?", clientRequestId: REQUEST };
    expect(await sendFollowUp(api as never, input)).toEqual({ done: "Sent. Customer Service will reply here." });
    expect(api.POST).toHaveBeenCalledWith(MESSAGES, {
      params: { path: { complaint_id: ID } },
      body: { message: "Any news?", client_request_id: REQUEST },
    });
    api.POST.mockRejectedValueOnce(apiError(409, "COMPLAINT_MESSAGE_LIMIT"));
    expect(await sendFollowUp(api as never, input)).toEqual({
      error: "This conversation is full. Please send a new message instead.",
    });
    api.POST.mockRejectedValueOnce(apiError(404, "COMPLAINT_NOT_FOUND"));
    expect(await sendFollowUp(api as never, input)).toEqual({ error: "This conversation couldn't be found." });
    expect(await sendFollowUp(api as never, { ...input, complaintId: "bad" })).toHaveProperty("error");
  });
});

describe("driver conversation", () => {
  async function openConversation() {
    await renderScreen(HelpTab);
    await fireEvent.press(await screen.findByRole("link", { name: /Trips and tracking/ }));
  }

  it("shows who said what, the resolved note and no identifiers", async () => {
    answer({});
    await openConversation();
    const thread = await screen.findByLabelText("Conversation");
    expect(within(thread).getByText(/^You ·/)).toBeTruthy();
    expect(within(thread).getByText(/Terrax Media · 3 Sep 2026, 10:00 WAT/)).toBeTruthy();
    expect(screen.getByText(/^Trip on 3 Sep 2026/)).toBeTruthy();
    expect(screen.getByText(/reply below and it will reopen/)).toBeTruthy();
    expect(screen.getByText("Conversation resolved")).toBeTruthy();
    expect(screen.queryByText(ID)).toBeNull();
  });

  it("handles a missing complaint and a failed read with a retry", async () => {
    answer({ [DETAIL]: apiError(404, "COMPLAINT_NOT_FOUND") });
    await openConversation();
    expect(await screen.findByText("Conversation not found")).toBeTruthy();
    await fireEvent.press(screen.getByRole("link", { name: "← My messages and requests" }));

    answer({ [DETAIL]: new Error("offline") });
    await fireEvent.press(await screen.findByRole("link", { name: /Trips and tracking/ }));
    expect(await screen.findByText("This conversation couldn't be loaded")).toBeTruthy();
    answer({});
    await fireEvent.press(screen.getByRole("link", { name: "Try again" }));
    expect(await screen.findByText("Corrected")).toBeTruthy();
  });

  it("keeps the confirmation, reads the conversation again and uses a fresh key per message", async () => {
    answer({});
    api.POST.mockResolvedValue({ data: {} });
    await openConversation();
    await screen.findByText("Corrected");
    await fireEvent.changeText(screen.getByLabelText("Add a message"), "First");
    await fireEvent.press(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByText("✓ Sent. Customer Service will reply here.")).toBeTruthy();
    expect(screen.getByLabelText("Add a message").props.value).toBe("");
    await waitFor(() => expect(api.GET.mock.calls.filter(([path]) => path === DETAIL)).toHaveLength(2));
    await fireEvent.changeText(screen.getByLabelText("Add a message"), "Second");
    await fireEvent.press(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => expect(api.POST).toHaveBeenCalledTimes(2));
    const [first, second] = api.POST.mock.calls.map((call) => call[1].body.client_request_id);
    expect(first).not.toBe(second);
  });

  it("does not send an empty message", async () => {
    answer({});
    await openConversation();
    await screen.findByText("Corrected");
    await fireEvent.press(screen.getByRole("button", { name: "Send message" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Write a message first");
    expect(api.POST).not.toHaveBeenCalled();
  });
});
