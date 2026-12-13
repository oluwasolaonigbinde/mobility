import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ create: vi.fn(), areas: vi.fn() }));
vi.mock("./actions", () => ({ createCampaignAction: mocks.create }));
vi.mock("../[campaignId]/map/zones-editor", () => ({
  ZonesEditor: (props: { campaignId: string }) => {
    mocks.areas(props);
    return <p>Choose areas for {props.campaignId}</p>;
  },
}));
vi.mock("@/lib/files/creative-upload", () => ({
  CREATIVE_UPLOAD_PHASE_LABELS: { clean: "File ready", scanning: "Checking file…" },
  uploadCreativeFile: vi.fn(async (_file: File, onPhase: (phase: string) => void) => {
    onPhase("clean");
    return { storedFileId: "00000000-0000-4000-8000-0000000000f1", creativeType: "image" };
  }),
}));
import { CampaignWizard } from "./wizard";
const id = "00000000-0000-4000-8000-00000000000a";
beforeEach(() => {
  vi.resetAllMocks();
  window.history.replaceState(null, "", "/advertiser/campaigns/new");
  mocks.create.mockResolvedValue({ createdCampaignId: id });
});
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
  await user.click(screen.getByRole("button", { name: "Continue →" }));
  expect(await screen.findByText(`Choose areas for ${id}`)).toBeInTheDocument();
  expect(mocks.create).toHaveBeenCalledWith(
    expect.objectContaining({
      basics: expect.objectContaining({ name: "Wuse lunch rush" }),
      creatives: [],
    }),
    undefined,
    expect.any(String),
    true,
  );
  expect(window.location.search).toBe(`?campaignId=${id}`);
  expect(screen.queryByLabelText("Campaign name *")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Continue →" }));
  expect(await screen.findByRole("button", { name: "+ Add artwork" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Continue →" }));
  expect(screen.getByRole("heading", { name: "Review your draft" })).toBeInTheDocument();
  expect(screen.getByText("Dates")).toBeVisible();
  expect(screen.queryByText("Draft")).toBeNull();
  expect(screen.getByText("3 Nov 2026 → 10 Nov 2026")).toBeVisible();
  expect(screen.queryByText(/Existing campaign/)).not.toBeInTheDocument();
  expect(mocks.create).toHaveBeenCalledTimes(1);
  expect(container.querySelector("form form")).toBeNull();
  await user.click(screen.getByRole("button", { name: "Finish draft" }));
  await waitFor(() => expect(mocks.create).toHaveBeenCalledTimes(2));
  expect(mocks.create.mock.calls[1]![1]).toBe(id);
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
  await user.click(screen.getByRole("button", { name: "Continue →" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Draft result unknown");
  expect(name).toBeDisabled();
  expect(mocks.areas).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue →" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Continue →" }));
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
  await user.dblClick(screen.getByRole("button", { name: "Continue →" }));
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
  await user.type(screen.getByLabelText("Daily budget (NGN)"), "10000.00");
  await user.click(screen.getByRole("button", { name: "Continue →" }));
  await screen.findByText(`Choose areas for ${id}`);
  await user.click(screen.getByRole("button", { name: "Continue →" }));
  await user.click(screen.getByRole("button", { name: "Continue →" }));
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
  expect(screen.getByRole("button", { name: "+ Add artwork" })).toBeInTheDocument();
  expect(mocks.areas).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: /Back/ }));
  expect(mocks.areas).toHaveBeenLastCalledWith(
    expect.objectContaining({ campaignId: id, editable: false }),
  );
  expect(screen.queryByText(/Your draft is saved. Draw/)).not.toBeInTheDocument();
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
  await user.click(screen.getByRole("button", { name: "Continue →" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "The daily budget cannot exceed the total budget.",
  );
  await waitFor(() => expect(name).toBeEnabled());
  expect(window.location.search).toBe("");
  await user.clear(name);
  await user.type(name, "Second try");
  await user.click(screen.getByRole("button", { name: "Continue →" }));
  expect(await screen.findByText(`Choose areas for ${id}`)).toBeInTheDocument();
  expect(mocks.create).toHaveBeenCalledTimes(2);
  expect(mocks.create.mock.calls[1]![0].basics.name).toBe("Second try");
});

it("says a daily budget above the total is wrong before saving anything", async () => {
  const user = userEvent.setup();
  render(<CampaignWizard currency="NGN" />);
  await user.type(screen.getByLabelText("Campaign name *"), "Too much per day");
  await user.type(screen.getByLabelText("Total budget (NGN)"), "100000");
  await user.type(screen.getByLabelText("Daily budget (NGN)"), "200000");
  await user.click(screen.getByRole("button", { name: "Continue →" }));
  expect(
    await screen.findByText("The daily budget cannot exceed the total budget."),
  ).toBeInTheDocument();
  expect(mocks.create).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Daily budget (NGN)")).toBeEnabled();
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
  await user.click(screen.getByRole("button", { name: "Continue →" }));
  await screen.findByRole("alert");
  const recovery = window.location.search;
  expect(recovery).toMatch(/^\?requestId=/);
  await waitFor(() => expect(screen.getByRole("button", { name: "Continue →" })).toBeEnabled());
  await user.click(screen.getByRole("button", { name: "Continue →" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Your advertiser access is unavailable.",
  );
  expect(mocks.create).toHaveBeenCalledTimes(2);
  expect(name).toBeDisabled();
  expect(window.location.search).toBe(recovery);
});
