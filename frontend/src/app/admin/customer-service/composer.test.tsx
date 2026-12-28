import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ reply: vi.fn(), push: vi.fn(), refresh: vi.fn() }));
vi.mock("./actions", () => ({ replyAction: mocks.reply }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, refresh: mocks.refresh }),
}));

import { Composer } from "./composer";

const ID = "11111111-1111-4111-8111-111111111111";
const sent = () => mocks.reply.mock.calls.map(([form]) => Object.fromEntries(form as FormData));

beforeEach(() => {
  mocks.reply.mockReset();
  mocks.push.mockReset();
  mocks.refresh.mockReset();
});

function write(text: string) {
  fireEvent.change(screen.getByRole("textbox", { name: "Reply" }), { target: { value: text } });
}

describe("reply box", () => {
  it("sends a reply and refreshes the conversation", async () => {
    mocks.reply.mockResolvedValue({ done: "Reply sent" });
    render(<Composer complaintId={ID} canResolve next="/admin/customer-service?open=next" />);
    write("We've checked.");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(mocks.refresh).toHaveBeenCalled());
    expect(sent()[0]).toMatchObject({
      complaint_id: ID,
      message: "We've checked.",
      resolve: "false",
      next: "/admin/customer-service?open=next",
    });
    expect(screen.getByRole("textbox", { name: "Reply" })).toHaveValue("");
  });

  it("sends and resolves, then opens the next conversation with a fresh request id", async () => {
    mocks.reply.mockResolvedValue({
      done: "Reply sent and resolved",
      next: "/admin/customer-service?open=n",
    });
    render(<Composer complaintId={ID} canResolve />);
    write("Paid today.");
    fireEvent.click(screen.getByRole("button", { name: "Send and resolve" }));
    await waitFor(() => expect(mocks.push).toHaveBeenCalledWith("/admin/customer-service?open=n"));
    write("Another.");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(mocks.reply).toHaveBeenCalledTimes(2));
    const [first, second] = sent();
    expect(first!.resolve).toBe("true");
    expect(first!.client_request_id).not.toBe(second!.client_request_id);
  });

  it("asks for a reply before sending anything", () => {
    render(<Composer complaintId={ID} canResolve />);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Write a reply.");
    expect(screen.getByRole("textbox", { name: "Reply" })).toHaveAttribute("aria-invalid", "true");
    expect(mocks.reply).not.toHaveBeenCalled();
  });

  it("keeps the request id after a refusal so a retry can't post twice", async () => {
    mocks.reply
      .mockResolvedValueOnce({
        error: "This conversation is full. Resolve it instead.",
        refresh: true,
      })
      .mockRejectedValueOnce(new Error("offline"));
    render(<Composer complaintId={ID} canResolve />);
    write("Hello");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("This conversation is full.");
    expect(mocks.refresh).toHaveBeenCalled();
    // The error shows as the send settles; wait for the button to be ready again.
    fireEvent.click(await screen.findByRole("button", { name: "Send" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "We couldn't confirm this was sent. Refresh the page to check before sending it again.",
      ),
    );
    const [first, second] = sent();
    expect(first!.client_request_id).toBe(second!.client_request_id);
    expect(screen.getByRole("textbox", { name: "Reply" })).toHaveValue("Hello");
  });

  it("offers Send alone, as the main button, while Operations holds the request", () => {
    render(<Composer complaintId={ID} canResolve={false} />);
    expect(screen.getByRole("button", { name: "Send" })).toHaveClass("staff-btn-primary");
    expect(screen.queryByRole("button", { name: "Send and resolve" })).toBeNull();
  });
});
