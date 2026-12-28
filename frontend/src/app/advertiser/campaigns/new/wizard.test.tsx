import { useSyncExternalStore } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ create: vi.fn(), areas: vi.fn(), upload: vi.fn() }));
vi.mock("./actions", () => ({ createCampaignAction: mocks.create }));
vi.mock("../[campaignId]/map/zones-editor", () => ({
  ZonesEditor: (props: {
    campaignId: string;
    zones: unknown[];
    onZonesChange: (zones: unknown[]) => void;
  }) => {
    mocks.areas(props);
    return (
      <>
        <p>Choose areas for {props.campaignId}</p>
        <button
          type="button"
          onClick={() =>
            props.onZonesChange([
              { id: "a", name: "Wuse II", zone_type: "target" },
              { id: "b", name: "Garki", zone_type: "exclusion" },
            ])
          }
        >
          Draw two
        </button>
      </>
    );
  },
}));
vi.mock("@/lib/files/creative-upload", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/files/creative-upload")>()),
  uploadCreativeFile: mocks.upload,
}));
// Next follows the address after pushState and replaceState, as after Back.
const listeners = new Set<() => void>();
for (const name of ["pushState", "replaceState"] as const) {
  const original = window.history[name].bind(window.history);
  window.history[name] = (...args) => {
    original(...args);
    for (const listener of [...listeners]) listener();
  };
}
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useSearchParams: () =>
    new URLSearchParams(
      useSyncExternalStore(
        (listener) => {
          listeners.add(listener);
          window.addEventListener("popstate", listener);
          return () => {
            listeners.delete(listener);
            window.removeEventListener("popstate", listener);
          };
        },
        () => window.location.search,
      ),
    ),
}));
import { CampaignWizard } from "./wizard";
const id = "00000000-0000-4000-8000-00000000000a";
beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, "", "/advertiser/campaigns/new");
  mocks.create.mockResolvedValue({ createdCampaignId: id });
  mocks.upload.mockResolvedValue({
    storedFileId: "00000000-0000-4000-8000-0000000000f1",
    creativeType: "image",
  });
});
const go = async (user: ReturnType<typeof userEvent.setup>) =>
  user.click(screen.getByRole("button", { name: "Continue" }));
const file = () => screen.getByLabelText(/^Artwork file/);
const step = () => document.querySelector('[aria-current="step"]')!.textContent!.trim();
it("saves a draft before areas, then offers design and review without auto-submitting", async () => {
  const user = userEvent.setup();
  const { container } = render(<CampaignWizard currency="NGN" />);
  await user.type(screen.getByLabelText("Campaign name *"), "Wuse lunch rush");
  fireEvent.change(screen.getByLabelText("Starts, Nigeria time (WAT)"), {
    target: { value: "2026-11-03T00:00" },
  });
  fireEvent.change(screen.getByLabelText("Ends, Nigeria time (WAT)"), {
    target: { value: "2026-11-10T00:00" },
  });
  await user.click(screen.getByRole("button", { name: /[Cc]ontinue$/ }));
  expect(await screen.findByText(`Choose areas for ${id}`)).toBeInTheDocument();
  expect(mocks.create).toHaveBeenCalledWith(
    expect.objectContaining({
      basics: expect.objectContaining({ name: "Wuse lunch rush" }),
      creatives: [],
    }),
    undefined,
    expect.any(String),
    "details",
  );
  expect(window.location.search).toBe(`?campaignId=${id}&step=areas`);
  expect(screen.queryByLabelText("Campaign name *")).toBeNull();
  await user.click(screen.getByRole("button", { name: /[Cc]ontinue$/ }));
  // The first artwork's form is open, and may be left as it is.
  expect(screen.getByLabelText("Artwork name *")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Add another artwork" })).toBeNull();
  await user.click(screen.getByRole("button", { name: /[Cc]ontinue$/ }));
  expect(step()).toBe("4 Review");
  expect(screen.getByText("Dates")).toBeVisible();
  // What is missing is said; what was optional is left out.
  expect(screen.getAllByText("Not added yet")).toHaveLength(4);
  expect(screen.queryByText("Description", { selector: "dt" })).toBeNull();
  expect(screen.queryByText("Draft")).toBeNull();
  expect(screen.getByText("3 Nov 2026 to 10 Nov 2026")).toBeVisible();
  expect(screen.queryByText(/Existing campaign/)).not.toBeInTheDocument();
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(container.querySelector("form form")).toBeNull();
  // It can't be submitted yet: the page says what is left.
  expect(screen.queryByRole("button", { name: "Submit for review" })).toBeNull();
  expect(
    screen.getByText(
      /add a total budget, the number of cars and an area for your advert\. Save the draft/,
    ),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
  expect(mocks.create.mock.calls[1]![1]).toBe(id);
  // The untouched artwork form is not sent.
  expect(mocks.create.mock.calls[1]![0].creatives).toEqual([]);
  expect(mocks.create.mock.calls[1]![3]).toBe("artwork");
});
it("writes the recovery UUID before dispatch, freezes the payload and reuses both on an unknown retry", async () => {
  const requestId = "00000000-0000-4000-8000-00000000000b";
  mocks.create.mockImplementation(async () => {
    expect(window.location.search).toBe(`?requestId=${requestId}`);
    return { error: "Draft result unknown", campaignRequestId: requestId };
  });
  const user = userEvent.setup();
  render(<CampaignWizard currency="NGN" campaignRequestId={requestId} />);
  const name = screen.getByLabelText("Campaign name *");
  await user.type(name, "Original details");
  await user.click(screen.getByRole("button", { name: /[Cc]ontinue$/ }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Draft result unknown");
  expect(name).toBeDisabled();
  expect(mocks.areas).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole("button", { name: /[Cc]ontinue$/ })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: /[Cc]ontinue$/ }));
  expect(mocks.create).toHaveBeenCalledTimes(2);
  expect(mocks.create.mock.calls[1]).toEqual(mocks.create.mock.calls[0]);
});
it("does not create twice on a pending draft save", async () => {
  let finish!: (state: { createdCampaignId: string }) => void;
  mocks.create.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const user = userEvent.setup();
  render(<CampaignWizard currency="NGN" />);
  await user.type(screen.getByLabelText("Campaign name *"), "Draft");
  await user.dblClick(screen.getByRole("button", { name: /[Cc]ontinue$/ }));
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.areas).not.toHaveBeenCalled();
  await act(async () => finish({ createdCampaignId: id }));
});
it("resumes the authorised existing draft at Areas without another create", () => {
  render(<CampaignWizard currency="NGN" existingCampaign={{ id, name: "Saved" }} />);
  expect(screen.getByText(`Choose areas for ${id}`)).toBeInTheDocument();
  expect(screen.queryByLabelText("Campaign name *")).toBeNull();
  expect(mocks.create).not.toHaveBeenCalled();
});
it("keeps exact budget strings through draft save and final review", async () => {
  const user = userEvent.setup();
  render(<CampaignWizard currency="NGN" />);
  await user.type(screen.getByLabelText("Campaign name *"), "Precise budget");
  await user.type(screen.getByLabelText("Total budget (NGN)"), "1234567.89");
  await user.type(screen.getByLabelText("Daily budget (NGN), optional"), "10000.00");
  await user.click(screen.getByRole("button", { name: /[Cc]ontinue$/ }));
  await screen.findByText(`Choose areas for ${id}`);
  await user.click(screen.getByRole("button", { name: /[Cc]ontinue$/ }));
  await user.click(screen.getByRole("button", { name: /[Cc]ontinue$/ }));
  expect(screen.getByText("₦1,234,567.89")).toBeInTheDocument();
  // A whole amount reads like every other budget in the portal, without ".00".
  expect(screen.getByText("₦10,000")).toBeInTheDocument();
  expect(screen.queryByText("₦10,000.00")).toBeNull();
  expect(mocks.create.mock.calls[0]![0].basics).toMatchObject({
    budget_amount: "1234567.89",
    daily_budget_amount: "10000.00",
  });
});

it("starts submitted artwork recovery at design and keeps saved areas read-only on Back", async () => {
  render(
    <CampaignWizard
      currency="NGN"
      existingCampaign={{ id, name: "Submitted" }}
      areasEditable={false}
    />,
  );
  expect(screen.getByLabelText("Artwork name *")).toBeVisible();
  expect(mocks.areas).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: /Back/ }));
  expect(mocks.areas).toHaveBeenLastCalledWith(
    expect.objectContaining({ campaignId: id, editable: false }),
  );
  expect(screen.queryByText(/Draw the areas/)).not.toBeInTheDocument();
  expect(screen.getByText(/Contact Terrax Media if you need to change them/)).toBeInTheDocument();
});

it("unlocks the details after a definite refusal so the next save carries the edit", async () => {
  mocks.create.mockResolvedValueOnce({
    error: "The daily budget cannot exceed the total budget.",
  });
  const user = userEvent.setup();
  render(<CampaignWizard currency="NGN" />);
  const name = screen.getByLabelText("Campaign name *");
  await user.type(name, "First try");
  await user.click(screen.getByRole("button", { name: /[Cc]ontinue$/ }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The daily budget cannot exceed the total budget.",
  );
  await waitFor(() => expect(name).toBeEnabled());
  expect(window.location.search).toBe("");
  await user.clear(name);
  await user.type(name, "Second try");
  await user.click(screen.getByRole("button", { name: /[Cc]ontinue$/ }));
  expect(await screen.findByText(`Choose areas for ${id}`)).toBeInTheDocument();
  expect(mocks.create).toHaveBeenCalledTimes(2);
  expect(mocks.create.mock.calls[1]![0].basics.name).toBe("Second try");
});

it("says a daily budget above the total is wrong before saving anything", async () => {
  const user = userEvent.setup();
  render(<CampaignWizard currency="NGN" />);
  await user.type(screen.getByLabelText("Campaign name *"), "Too much per day");
  await user.type(screen.getByLabelText("Total budget (NGN)"), "100000");
  await user.type(screen.getByLabelText("Daily budget (NGN), optional"), "200000");
  await user.click(screen.getByRole("button", { name: /[Cc]ontinue$/ }));
  expect(
    await screen.findByText("The daily budget cannot exceed the total budget."),
  ).toBeInTheDocument();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Daily budget (NGN), optional")).toBeEnabled();
});

it.each([
  [
    "an unknown result",
    async (_input: unknown, _id: unknown, requestId: string) => ({
      error: "Draft result unknown",
      campaignRequestId: requestId,
    }),
  ],
  [
    "a thrown failure",
    async () => {
      throw new Error("connection lost");
    },
  ],
])("keeps the recovery link when a refusal follows %s", async (_label, firstAttempt) => {
  mocks.create.mockImplementationOnce(firstAttempt).mockResolvedValueOnce({
    error: "Your advertiser access is unavailable. Ask Terrax Media to check your account.",
  });
  const user = userEvent.setup();
  render(<CampaignWizard currency="NGN" />);
  const name = screen.getByLabelText("Campaign name *");
  await user.type(name, "Maybe saved");
  await user.click(screen.getByRole("button", { name: /[Cc]ontinue$/ }));
  await screen.findByRole("alert");
  const recovery = window.location.search;
  expect(recovery).toMatch(/^\?requestId=/);
  await waitFor(() => expect(screen.getByRole("button", { name: /[Cc]ontinue$/ })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: /[Cc]ontinue$/ }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Your advertiser access is unavailable.",
  );
  expect(mocks.create).toHaveBeenCalledTimes(2);
  expect(name).toBeDisabled();
  expect(window.location.search).toBe(recovery);
});

it("keeps the step in the address, so Back and Refresh keep the person's place", async () => {
  const user = userEvent.setup();
  const saved = { id, name: "Saved" };
  const { unmount } = render(<CampaignWizard currency="NGN" existingCampaign={saved} />);
  expect(step()).toBe("2 Areas");
  await user.click(screen.getByRole("button", { name: "Draw two" }));
  await go(user);
  expect(window.location.search).toBe(`?campaignId=${id}&step=artwork`);
  await go(user);
  expect(step()).toBe("4 Review");
  expect(screen.getByText("Wuse II, Garki (avoid)")).toBeVisible();
  act(() => window.history.back());
  await waitFor(() => expect(step()).toBe("3 Artwork"));
  await user.click(screen.getByRole("button", { name: "Back" }));
  // The areas drawn before are still on the map.
  expect(mocks.areas).toHaveBeenLastCalledWith(
    expect.objectContaining({
      zones: [expect.objectContaining({ name: "Wuse II" }), expect.anything()],
    }),
  );
  unmount();
  window.history.replaceState(null, "", `/advertiser/campaigns/new?campaignId=${id}&step=review`);
  render(<CampaignWizard currency="NGN" existingCampaign={saved} />);
  expect(step()).toBe("4 Review");
  expect(screen.queryByText(/Choose your artwork again/)).toBeNull();
});

it("asks for the artwork again when Review is reloaded, as the chosen file is lost", async () => {
  window.history.replaceState(null, "", `/advertiser/campaigns/new?campaignId=${id}&step=artwork`);
  const user = userEvent.setup();
  const saved = { id, name: "Saved" };
  const { unmount } = render(<CampaignWizard currency="NGN" existingCampaign={saved} />);
  const add = async () => {
    await user.type(screen.getByLabelText("Artwork name *"), "Full wrap");
    await user.upload(file(), new File(["x"], "wrap.png", { type: "image/png" }));
    expect(await screen.findByText("Uploaded")).toBeVisible();
    await go(user);
    expect(step()).toBe("4 Review");
  };
  await add();
  unmount();
  render(<CampaignWizard currency="NGN" existingCampaign={saved} />);
  expect(step()).toBe("3 Artwork");
  expect(screen.getByRole("status")).toHaveTextContent("Choose your artwork again.");
  await add();
  expect(screen.queryByText(/Choose your artwork again/)).toBeNull();
});

it("goes back to Artwork, and sends nothing, when a replaced file isn't uploaded yet", async () => {
  window.history.replaceState(null, "", `/advertiser/campaigns/new?campaignId=${id}&step=artwork`);
  const user = userEvent.setup();
  render(<CampaignWizard currency="NGN" existingCampaign={{ id, name: "Saved" }} />);
  await user.type(screen.getByLabelText("Artwork name *"), "Full wrap");
  await user.upload(file(), new File(["x"], "wrap.png", { type: "image/png" }));
  expect(await screen.findByText("Uploaded")).toBeVisible();
  await go(user);
  act(() => window.history.back());
  await waitFor(() => expect(step()).toBe("3 Artwork"));
  mocks.upload.mockReturnValue(new Promise(() => {}));
  await user.upload(file(), new File(["y"], "other.png", { type: "image/png" }));
  act(() => window.history.forward());
  await waitFor(() => expect(step()).toBe("4 Review"));
  await user.click(screen.getByRole("button", { name: "Save draft" }));
  await waitFor(() => expect(step()).toBe("3 Artwork"));
  expect(screen.getByText(/^Your file isn't ready yet\./)).toBeVisible();
  expect(mocks.create).not.toHaveBeenCalled();
});

it("keeps a chosen file between steps and sends it once, with the type it really has", async () => {
  mocks.upload.mockResolvedValue({
    storedFileId: "00000000-0000-4000-8000-0000000000f1",
    creativeType: "pdf",
  });
  let finish!: (state: object) => void;
  mocks.create.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
  window.history.replaceState(null, "", `/advertiser/campaigns/new?campaignId=${id}&step=artwork`);
  const user = userEvent.setup();
  render(<CampaignWizard currency="NGN" existingCampaign={{ id, name: "Saved" }} />);
  expect(screen.getByRole("link", { name: "Basics" })).toHaveAttribute(
    "href",
    `/advertiser/campaigns/${id}/edit`,
  );
  await user.type(screen.getByLabelText("Artwork name *"), "Full wrap");
  await go(user);
  expect(await screen.findByText("Add your artwork file first")).toBeVisible();
  await user.upload(file(), new File(["%PDF"], "wrap.pdf", { type: "application/pdf" }));
  expect(await screen.findByText("Uploaded")).toBeVisible();
  expect(screen.queryByText("Add your artwork file first")).toBeNull();
  expect(screen.getByText("PDFs can't be shown on the car preview.")).toBeVisible();
  expect(screen.queryByText(/You can also add your artwork later/)).toBeNull();
  expect(screen.getByRole("button", { name: "Add another artwork" })).toBeVisible();
  // Leaving for the edit page would lose the file.
  expect(screen.queryByRole("link", { name: "Basics" })).toBeNull();
  await go(user);
  expect(screen.getByText("Full wrap", { selector: "dd" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByText("wrap.pdf")).toBeVisible();
  await go(user);
  await user.dblClick(screen.getByRole("button", { name: "Save draft" }));
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.create.mock.calls[0]![0].creatives).toEqual([
    {
      name: "Full wrap",
      creative_type: "pdf",
      placement: "vehicle_exterior",
      stored_file_id: "00000000-0000-4000-8000-0000000000f1",
      original_filename: "wrap.pdf",
    },
  ]);
  await act(async () => finish({ error: `"Full wrap" wasn't added.`, createdCampaignId: id }));
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getByRole("alert")).toHaveTextContent(
    `Your draft is saved. "Full wrap" wasn't added. Open the campaign`,
  );
  expect(screen.getByRole("link", { name: "Open the campaign" })).toHaveAttribute(
    "href",
    `/advertiser/campaigns/${id}`,
  );
});

it("adds artwork to a campaign that is no longer a draft, or leads back to it", async () => {
  mocks.upload.mockResolvedValue({
    storedFileId: "00000000-0000-4000-8000-0000000000f1",
    creativeType: "image",
  });
  mocks.create.mockResolvedValue({
    error: `"Full wrap" wasn't added.`,
    createdCampaignId: id,
  });
  window.history.replaceState(null, "", `/advertiser/campaigns/new?campaignId=${id}&step=artwork`);
  const user = userEvent.setup();
  render(
    <CampaignWizard
      currency="NGN"
      existingCampaign={{ id, name: "Submitted" }}
      areasEditable={false}
    />,
  );
  await go(user);
  expect(screen.getByRole("link", { name: "Back to campaign" })).toHaveAttribute(
    "href",
    `/advertiser/campaigns/${id}`,
  );
  expect(screen.queryByRole("button", { name: /Save draft|Add artwork/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Back" }));
  await user.type(screen.getByLabelText("Artwork name *"), "Full wrap");
  await user.upload(file(), new File(["x"], "wrap.png", { type: "image/png" }));
  expect(await screen.findByText("Uploaded")).toBeVisible();
  await go(user);
  await user.click(screen.getByRole("button", { name: "Add artwork" }));
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert")).toHaveTextContent(/^"Full wrap" wasn't added\./);
});

it("never shows a browser's own words when an upload fails", async () => {
  mocks.upload.mockRejectedValue(new TypeError("Failed to fetch"));
  window.history.replaceState(null, "", `/advertiser/campaigns/new?campaignId=${id}&step=artwork`);
  render(<CampaignWizard currency="NGN" existingCampaign={{ id, name: "Saved" }} />);
  await userEvent.upload(file(), new File(["x"], "wrap.png", { type: "image/png" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    /^The upload couldn't be finished\. Select the file again to retry\.$/,
  );
});

const complete = {
  name: "Ready",
  start_at: "2026-11-03T00:00",
  end_at: "2026-11-10T00:00",
  budget_amount: "100000",
  daily_budget_amount: "",
  cars_wanted: "5",
  guarantee_wanted: true,
};
const target = { id: "a", name: "Wuse II", zone_type: "target" } as never;

it("submits a complete campaign from the last step, or only saves it", async () => {
  window.history.replaceState(null, "", `/advertiser/campaigns/new?campaignId=${id}&step=review`);
  const user = userEvent.setup();
  mocks.create.mockResolvedValue({
    error: "Your campaign wasn't submitted. An artwork file isn't ready yet.",
    createdCampaignId: id,
    saved: true,
  });
  render(
    <CampaignWizard
      currency="NGN"
      existingCampaign={{ id, name: "Ready", basics: complete }}
      initialZones={[target]}
    />,
  );
  expect(screen.getByText("Cars").nextElementSibling).toHaveTextContent("5");
  expect(screen.getByText("Guarantee").nextElementSibling).toHaveTextContent(
    "Number of cars and days",
  );
  expect(screen.getByRole("button", { name: "Save draft" })).toBeVisible();
  await user.dblClick(screen.getByRole("button", { name: "Submit for review" }));
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(mocks.create.mock.calls[0]![3]).toBe("submit");
  // All of it is saved, so nothing here can send it a second time.
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Your draft is saved. Your campaign wasn't submitted. An artwork file isn't ready yet.",
  );
  expect(screen.queryByRole("button", { name: /Submit|Save draft|Back/ })).toBeNull();
  expect(screen.getByRole("link", { name: "Open the campaign" })).toHaveAttribute(
    "href",
    `/advertiser/campaigns/${id}`,
  );
});

it.each(["", "0", "0.00"])(
  "can't submit a campaign with a total budget of '%s'",
  (budget_amount) => {
    window.history.replaceState(null, "", `/advertiser/campaigns/new?campaignId=${id}&step=review`);
    render(
      <CampaignWizard
        currency="NGN"
        existingCampaign={{ id, name: "Unpriced", basics: { ...complete, budget_amount } }}
        initialZones={[target]}
      />,
    );
    expect(screen.queryByRole("button", { name: "Submit for review" })).toBeNull();
    expect(
      screen.getByText(/Before you can submit it for review, add a total budget\./),
    ).toBeVisible();
  },
);

it("asks for the cars and an optional guarantee with the other details", async () => {
  const user = userEvent.setup();
  render(<CampaignWizard currency="NGN" />);
  await user.type(screen.getByLabelText("Campaign name *"), "Launch");
  await user.type(screen.getByLabelText("Number of cars"), "2");
  await user.click(
    screen.getByRole("checkbox", {
      name: "Guarantee the number of cars and days. At least 3 cars. This doubles the price.",
    }),
  );
  await user.click(screen.getByRole("button", { name: "Save and continue" }));
  expect(await screen.findByText("A guarantee needs at least 3 cars.")).toBeVisible();
  expect(mocks.create).not.toHaveBeenCalled();
  await user.type(screen.getByLabelText("Number of cars"), "0");
  await user.click(screen.getByRole("button", { name: "Save and continue" }));
  await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(1));
  expect(mocks.create.mock.calls[0]![0].basics).toMatchObject({
    cars_wanted: "20",
    guarantee_wanted: true,
  });
});
