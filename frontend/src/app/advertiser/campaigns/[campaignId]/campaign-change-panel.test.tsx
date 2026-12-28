import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  preview: vi.fn(),
}));

vi.mock("./actions", () => ({
  confirmCampaignChangeAction: mocks.confirm,
  previewCampaignChangeAction: mocks.preview,
}));

import { CampaignChangePanel } from "./campaign-change-panel";

const CAMPAIGN_ID = "00000000-0000-4000-8000-00000000000a";
const FIRST_REQUEST_ID = "00000000-0000-4000-8000-00000000000b";
const SECOND_REQUEST_ID = "00000000-0000-4000-8000-00000000000c";
const CURRENT = {
  budget_amount: "3500000.00",
  daily_budget_amount: null,
  start_at: "2026-12-06T00:00:00Z",
  end_at: "2027-02-06T00:00:00Z",
};
const openForm = () =>
  userEvent.click(screen.getByRole("button", { name: "Change budget or dates" }));

describe("CampaignChangePanel", () => {
  it("shows proposed and previous dates in plain calendar form", async () => {
    mocks.preview.mockResolvedValueOnce({
      commandId: FIRST_REQUEST_ID,
      proposal: { reason: "Move the start" },
      preview: {
        after: { start_at: "2026-11-03T00:00:00Z" },
        before: { start_at: "2026-11-01T00:00:00Z" },
        classifications: ["date_change"],
        currency: "NGN",
        outcome: "apply_now",
        preview_sha256: "b".repeat(64),
        source_sha256: "a".repeat(64),
      },
    });
    render(
      <CampaignChangePanel
        campaignId={CAMPAIGN_ID}
        clientRequestId={FIRST_REQUEST_ID}
        currency="NGN"
        current={CURRENT}
        requests={[]}
      />,
    );
    await openForm();
    await userEvent.type(screen.getByLabelText("Reason"), "Move the start");
    await userEvent.click(screen.getByRole("button", { name: "Preview change" }));
    const preview = await screen.findByLabelText("Change preview");
    expect(preview).toHaveTextContent("From 1 Nov 2026 to 3 Nov 2026");
    expect(preview).toHaveTextContent("This change applies as soon as you confirm it.");
    expect(preview).not.toHaveTextContent("T00:00");
    expect(preview).not.toHaveTextContent(/driver pay|liability/i);
  });
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.preview.mockImplementation(async (_state: unknown, form: FormData) => ({
      commandId: String(form.get("client_request_id")),
      preview: {
        after: { budget_amount: String(form.get("budget_amount")) },
        before: { budget_amount: "1000.00" },
        classifications: ["budget_increase"],
        currency: "NGN",
        outcome: "apply_now",
        preview_sha256: "b".repeat(64),
        source_sha256: "a".repeat(64),
      },
      proposal: {
        budgetAmount: String(form.get("budget_amount")),
        reason: String(form.get("reason")),
      },
    }));
    mocks.confirm.mockImplementation(async (_state: unknown, form: FormData) => {
      const commandId = String(form.get("client_request_id"));
      return {
        commandId,
        confirmedRequest: {
          classifications: ["budget_increase"],
          proposed_changes: { budget_amount: "1100.00" },
          client_request_id: commandId,
          created_at: "2026-09-14T12:00:00Z",
          id: commandId,
          status: "applied",
        },
        done: "Change applied.",
      };
    });
    vi.stubGlobal("crypto", { randomUUID: vi.fn(() => SECOND_REQUEST_ID) });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("starts a fresh command after success and supports a second change without reload", async () => {
    const user = userEvent.setup();
    render(
      <CampaignChangePanel
        campaignId={CAMPAIGN_ID}
        clientRequestId={FIRST_REQUEST_ID}
        currency="NGN"
        current={CURRENT}
        requests={[]}
      />,
    );

    await openForm();
    await user.type(screen.getByLabelText("Total budget"), "1100.00");
    await user.type(screen.getByLabelText("Reason"), "First expansion");
    await user.click(screen.getByRole("button", { name: "Preview change" }));
    await user.click(await screen.findByRole("button", { name: "Confirm change" }));

    await waitFor(() => expect(screen.queryByLabelText("Change preview")).not.toBeInTheDocument());
    expect(screen.getByText("Change applied.")).toBeInTheDocument();
    await openForm();
    await user.type(screen.getByLabelText("Total budget"), "1200.00");
    await user.type(screen.getByLabelText("Reason"), "Second expansion");
    await user.click(screen.getByRole("button", { name: "Preview change" }));
    await user.click(await screen.findByRole("button", { name: "Confirm change" }));

    await waitFor(() => expect(mocks.confirm).toHaveBeenCalledTimes(2));
    const submittedIds = mocks.confirm.mock.calls.map((call) =>
      String((call[1] as FormData).get("client_request_id")),
    );
    expect(submittedIds).toEqual([FIRST_REQUEST_ID, SECOND_REQUEST_ID]);
  });

  it("says what the guarantee becomes before a shorter campaign is confirmed", async () => {
    const answer = mocks.preview.getMockImplementation()!;
    mocks.preview.mockImplementation(async (state: unknown, form: FormData) => {
      const made = await answer(state, form);
      return { ...made, preview: { ...made.preview, guarantee_after: { cars: 5, days: 17 } } };
    });
    const user = userEvent.setup();
    render(
      <CampaignChangePanel
        campaignId={CAMPAIGN_ID}
        clientRequestId={FIRST_REQUEST_ID}
        currency="NGN"
        current={CURRENT}
        requests={[]}
      />,
    );
    await openForm();
    await user.type(screen.getByLabelText("Reason"), "Shorter");
    await user.click(screen.getByRole("button", { name: "Preview change" }));
    expect(await screen.findByLabelText("Change preview")).toHaveTextContent(
      "With these dates we guarantee 5 cars for 17 days (85 car-days). The price stays the same.",
    );
  });

  it("lists earlier requests without a form once changes are no longer accepted", () => {
    render(
      <CampaignChangePanel
        campaignId={CAMPAIGN_ID}
        clientRequestId={FIRST_REQUEST_ID}
        currency="NGN"
        current={CURRENT}
        editable={false}
        requests={[
          {
            classifications: ["budget_increase"],
            proposed_changes: { budget_amount: "4000000.00", end_at: "2027-03-06T00:00:00Z" },
            client_request_id: FIRST_REQUEST_ID,
            created_at: "2026-09-14T12:00:00Z",
            id: FIRST_REQUEST_ID,
            status: "applied",
          } as never,
        ]}
      />,
    );

    expect(screen.queryByRole("button", { name: "Preview change" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Reason")).not.toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.getByText("Total budget to ₦4,000,000.00")).toBeInTheDocument();
    expect(screen.getByText("End to 6 Mar 2027")).toBeInTheDocument();
    expect(screen.getByText("Applied")).toBeInTheDocument();
  });

  it("names free extra time for what it is", () => {
    render(
      <CampaignChangePanel
        campaignId={CAMPAIGN_ID}
        clientRequestId={FIRST_REQUEST_ID}
        currency="NGN"
        current={CURRENT}
        requests={[
          {
            classifications: ["free_extension"],
            created_at: "2026-09-14T12:00:00Z",
            id: FIRST_REQUEST_ID,
            proposed_changes: { end_at: "2027-01-20T22:59:00+00:00" },
            review_reason: null,
            status: "applied",
          } as never,
        ]}
      />,
    );
    expect(screen.getByText("Extra time, free. New last day: 20 Jan 2027.")).toBeVisible();
    expect(document.body).not.toHaveTextContent(/Decision:|We guarantee/);
  });

  it("warns that a shorter campaign lowers its guarantee, where dates can change", async () => {
    const panel = (editable: boolean) => (
      <CampaignChangePanel
        campaignId={CAMPAIGN_ID}
        clientRequestId={FIRST_REQUEST_ID}
        currency="NGN"
        current={CURRENT}
        requests={[]}
        guarantee={{ cars: 10, days: 20 }}
        editable={editable}
      />
    );
    const { rerender } = render(panel(true));
    await openForm();
    expect(
      screen.getByText(
        /^We guarantee 10 cars for 20 days\. That changes only if .* the whole campaign, from its first day to its last, shorter than 20 days\./,
      ),
    ).toBeVisible();
    rerender(panel(false));
    expect(screen.queryByText(/We guarantee/)).toBeNull();
  });

  it.each([
    "Total budget",
    "Daily budget",
    "New start, Nigeria time (WAT)",
    "New end, Nigeria time (WAT)",
    "Reason",
  ])("clears a preview when %s changes and requires another preview", async (label) => {
    const user = userEvent.setup();
    render(
      <CampaignChangePanel
        campaignId={CAMPAIGN_ID}
        clientRequestId={FIRST_REQUEST_ID}
        currency="NGN"
        current={CURRENT}
        requests={[]}
      />,
    );
    await openForm();
    await user.type(screen.getByLabelText("Total budget"), "1100.00");
    await user.type(screen.getByLabelText("Reason"), "Expansion");
    await user.click(screen.getByRole("button", { name: "Preview change" }));
    await screen.findByRole("button", { name: "Confirm change" });
    const input = screen.getByLabelText(label);
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.change(input, {
      target: { value: label.startsWith("New") ? "2026-10-09T10:00" : "1200" },
    });
    expect(screen.queryByLabelText("Change preview")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirm change" })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText("Reason"), "Updated expansion");
    await user.click(screen.getByRole("button", { name: "Preview change" }));
    await screen.findByRole("button", { name: "Confirm change" });
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it("does not restore a preview that resolves after the user edits", async () => {
    let resolve!: (value: unknown) => void;
    const original = mocks.preview.getMockImplementation()!;
    mocks.preview.mockImplementationOnce(
      (_state, form) =>
        new Promise((done) => {
          resolve = async () => done(await original(_state, form));
        }),
    );
    const user = userEvent.setup();
    render(
      <CampaignChangePanel
        campaignId={CAMPAIGN_ID}
        clientRequestId={FIRST_REQUEST_ID}
        currency="NGN"
        current={CURRENT}
        requests={[]}
      />,
    );
    await openForm();
    await user.type(screen.getByLabelText("Total budget"), "1100.00");
    await user.type(screen.getByLabelText("Reason"), "Expansion");
    await user.click(screen.getByRole("button", { name: "Preview change" }));
    await user.type(screen.getByLabelText("Reason"), " edited");
    resolve(undefined);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Preview change" })).toBeEnabled(),
    );
    expect(screen.queryByLabelText("Change preview")).not.toBeInTheDocument();
  });
});

it.each([
  [false, "Approved, being finished", /There is nothing you need to do/],
  [true, "Not applied", "The campaign ended before this change could be applied."],
])("never says an approved change waits for payment (ended first: %s)", (ended, chip, line) => {
  render(
    <CampaignChangePanel
      campaignId={CAMPAIGN_ID}
      clientRequestId={FIRST_REQUEST_ID}
      currency="NGN"
      current={CURRENT}
      amountOwed="0.00"
      requests={[
        {
          id: SECOND_REQUEST_ID,
          classifications: ["date_change"],
          proposed_changes: { end_at: "2027-01-20T22:59:00Z" },
          status: "pending_funding",
          campaign_ended_first: ended,
          review_reason: "Agreed",
          created_at: "2026-12-20T09:00:00Z",
        } as unknown as React.ComponentProps<typeof CampaignChangePanel>["requests"][number],
      ]}
    />,
  );
  expect(screen.getByText(chip)).toBeVisible();
  expect(screen.getByText(line)).toBeVisible();
  expect(screen.getByText("Decision: Agreed")).toBeVisible();
  expect(screen.queryByText(/payment/i)).toBeNull();
});

it("keeps the form behind its button, then shows what each value is now", async () => {
  render(
    <CampaignChangePanel
      campaignId={CAMPAIGN_ID}
      clientRequestId={FIRST_REQUEST_ID}
      currency="NGN"
      current={CURRENT}
      requests={[]}
    />,
  );
  expect(screen.queryByLabelText("Total budget")).toBeNull();
  await openForm();
  expect(screen.getByLabelText("Total budget")).toHaveAccessibleDescription("Now ₦3,500,000.00");
  expect(screen.getByLabelText("Daily budget")).toHaveAccessibleDescription("Not set now");
  expect(screen.getByLabelText("New end, Nigeria time (WAT)")).toHaveAccessibleDescription(
    "Now 6 Feb 2027",
  );
});

it("keeps every typed value when the preview is refused", async () => {
  mocks.preview.mockReset();
  mocks.preview.mockResolvedValueOnce({ error: "Choose a future campaign date." });
  const user = userEvent.setup();
  render(
    <CampaignChangePanel
      campaignId={CAMPAIGN_ID}
      clientRequestId={FIRST_REQUEST_ID}
      currency="NGN"
      current={CURRENT}
      requests={[]}
    />,
  );
  await openForm();
  await user.type(screen.getByLabelText("Total budget"), "250000");
  await user.type(screen.getByLabelText("Daily budget"), "5000");
  await user.type(screen.getByLabelText("New end, Nigeria time (WAT)"), "2020-01-01T10:00");
  await user.type(screen.getByLabelText("Reason"), "Extend into the new year");
  await user.click(screen.getByRole("button", { name: "Preview change" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Choose a future campaign date.");
  expect(screen.getByLabelText("Total budget")).toHaveValue("250000");
  expect(screen.getByLabelText("Daily budget")).toHaveValue("5000");
  expect(screen.getByLabelText("New end, Nigeria time (WAT)")).toHaveValue("2020-01-01T10:00");
  expect(screen.getByLabelText("Reason")).toHaveValue("Extend into the new year");
  expect(mocks.preview).toHaveBeenCalledTimes(1);
  // Without its script the form must still post to the action, never fall back to a GET.
  expect(screen.getByLabelText("Reason").closest("form")).toHaveAttribute("action");
  const sent = mocks.preview.mock.calls[0]![1] as FormData;
  expect(sent.get("budget_amount")).toBe("250000");
  expect(sent.get("reason")).toBe("Extend into the new year");
});

it.each([
  [
    "988750.00",
    "This change can go ahead once your campaign is paid in full. ₦988,750.00 is still to pay.",
  ],
  // What is owed couldn't be read: nothing is promised.
  [undefined, "Terrax Media is finishing this change."],
])("says what a waiting change waits for when %s is owed", (amountOwed, line) => {
  render(
    <CampaignChangePanel
      campaignId={CAMPAIGN_ID}
      clientRequestId={FIRST_REQUEST_ID}
      currency="NGN"
      current={CURRENT}
      amountOwed={amountOwed}
      requests={[
        {
          id: SECOND_REQUEST_ID,
          classifications: ["date_change"],
          proposed_changes: { end_at: "2027-01-20T22:59:00Z" },
          status: "pending_funding",
          campaign_ended_first: false,
          created_at: "2026-12-20T09:00:00Z",
        } as unknown as React.ComponentProps<typeof CampaignChangePanel>["requests"][number],
      ]}
    />,
  );
  expect(screen.getByText(line)).toBeVisible();
  expect(screen.queryByText(/nothing you need to do/)).toBeNull();
});
