import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AssignmentActions } from "./assignment-actions";

const mocks = vi.hoisted(() => ({ assignmentAction: vi.fn() }));

vi.mock("./actions", () => ({ assignmentAction: mocks.assignmentAction }));

const ASSIGNMENT_ID = "00000000-0000-4000-8000-000000000001";

describe("AssignmentActions", () => {
  beforeEach(() => {
    mocks.assignmentAction.mockReset();
    mocks.assignmentAction.mockResolvedValue({});
  });

  it("lets the driver accept or decline an offer", async () => {
    const user = userEvent.setup();
    render(
      <AssignmentActions
        assignmentId={ASSIGNMENT_ID}
        campaignName="Abuja Airport launch"
        status="offered"
      />,
    );

    await user.click(screen.getByRole("button", { name: "Accept offer" }));
    await waitFor(() =>
      expect(mocks.assignmentAction).toHaveBeenCalledWith({
        assignmentId: ASSIGNMENT_ID,
        action: "accept",
      }),
    );

    await user.click(screen.getByRole("button", { name: "Decline offer" }));
    expect(mocks.assignmentAction).not.toHaveBeenCalledWith(
      expect.objectContaining({ action: "decline" }),
    );
    const question = screen.getByRole("alertdialog", { name: "Decline Abuja Airport launch?" });
    expect(question).toHaveTextContent("You can't accept this offer afterwards.");
    await user.click(within(question).getByRole("button", { name: "Decline offer" }));
    await waitFor(() =>
      expect(mocks.assignmentAction).toHaveBeenCalledWith({
        assignmentId: ASSIGNMENT_ID,
        action: "decline",
      }),
    );
  });

  it("offers only Decline when the offer lacks complete pay terms", async () => {
    const user = userEvent.setup();
    render(
      <AssignmentActions
        assignmentId={ASSIGNMENT_ID}
        campaignName="Abuja Airport launch"
        status="offered"
        canAccept={false}
      />,
    );

    expect(screen.queryByRole("button", { name: "Accept offer" })).not.toBeInTheDocument();
    expect(
      screen.getByText(/missing its pay or dates, so you can't accept it\. Contact Terrax Media\./),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Decline offer" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Decline offer" }),
    );
    await waitFor(() =>
      expect(mocks.assignmentAction).toHaveBeenCalledWith({
        assignmentId: ASSIGNMENT_ID,
        action: "decline",
      }),
    );
  });

  it("says what is happening only on the pressed button, while both wait", async () => {
    const user = userEvent.setup();
    let answer = () => {};
    mocks.assignmentAction.mockReturnValue(
      new Promise<object>((resolve) => (answer = () => resolve({}))),
    );
    render(
      <AssignmentActions
        assignmentId={ASSIGNMENT_ID}
        campaignName="Abuja Airport launch"
        status="offered"
      />,
    );
    await user.click(screen.getByRole("button", { name: "Decline offer" }));
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Decline offer" }),
    );
    expect(screen.getByRole("button", { name: "Declining…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Accept offer" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Declining…" }));
    answer();
    expect(await screen.findByRole("button", { name: "Decline offer" })).toBeEnabled();
    expect(mocks.assignmentAction).toHaveBeenCalledOnce();
  });

  it("keeps an offer when the driver changes their mind about declining", async () => {
    const user = userEvent.setup();
    render(
      <AssignmentActions
        assignmentId={ASSIGNMENT_ID}
        campaignName="Abuja Airport launch"
        status="offered"
      />,
    );
    await user.click(screen.getByRole("button", { name: "Decline offer" }));
    await user.click(screen.getByRole("button", { name: "Keep this offer" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(mocks.assignmentAction).not.toHaveBeenCalled();
  });

  it("closes the decline question when the offer has become a running job", async () => {
    const user = userEvent.setup();
    const job = { assignmentId: ASSIGNMENT_ID, campaignName: "Abuja Airport launch" };
    const { rerender } = render(<AssignmentActions {...job} status="offered" />);
    await user.click(screen.getByRole("button", { name: "Decline offer" }));
    expect(screen.getByRole("alertdialog")).toBeVisible();
    rerender(<AssignmentActions {...job} status="active" />);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop this job" })).toBeEnabled();
    expect(mocks.assignmentAction).not.toHaveBeenCalled();
  });

  it("has nothing to press on an accepted job", () => {
    const { container } = render(
      <AssignmentActions
        assignmentId={ASSIGNMENT_ID}
        campaignName="Abuja Airport launch"
        status="accepted"
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it("names the campaign in an on-page deactivation confirmation", async () => {
    const user = userEvent.setup();
    render(
      <AssignmentActions
        assignmentId={ASSIGNMENT_ID}
        campaignName="Abuja Airport launch"
        status="active"
      />,
    );

    await user.click(screen.getByRole("button", { name: "Stop this job" }));

    expect(mocks.assignmentAction).not.toHaveBeenCalled();
    expect(screen.getByRole("alertdialog")).toHaveTextContent("Abuja Airport launch");
    await user.click(screen.getByRole("button", { name: "Keep this job" }));
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});
