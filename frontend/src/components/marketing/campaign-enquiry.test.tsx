import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ submit: vi.fn() }));
vi.mock("@/app/campaign-enquiry-actions", () => ({ submitCampaignEnquiry: mocks.submit }));
import { CampaignEnquiry } from "./campaign-enquiry";

async function fill() {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Company"), "Test brand");
  await user.type(screen.getByLabelText("Contact name"), "Test contact");
  await user.type(screen.getByLabelText("Email address"), "contact@example.test");
  await user.type(screen.getByLabelText("Your question"), "Abuja next month");
  return user;
}

describe("campaign enquiry form", () => {
  beforeEach(() => vi.clearAllMocks());
  it("provides required labelled fields, limits and an email alternative", () => {
    const { container } = render(<CampaignEnquiry />);
    // The menu's Contact lands on the form.
    expect(container.querySelector("section")).toHaveAttribute("id", "contact");
    expect(screen.getByLabelText("Company")).toBeRequired();
    expect(screen.getByLabelText("Your question")).toHaveAttribute("maxlength", "2000");
    expect(screen.getByLabelText("Phone number (optional)")).not.toBeRequired();
    expect(screen.getByRole("link", { name: "terraxmediacompany@gmail.com" })).toHaveAttribute(
      "href",
      "mailto:terraxmediacompany@gmail.com",
    );
  });
  it("shows pending, disables submission, then replaces the form after success", async () => {
    let resolve!: (value: { submitted: boolean }) => void;
    mocks.submit.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    render(<CampaignEnquiry />);
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Send question" }));
    expect(screen.getByRole("button", { name: "Sending…" })).toBeDisabled();
    expect(screen.queryByRole("status")).toBeNull();
    await act(async () => resolve({ submitted: true }));
    expect(screen.getByRole("status")).toHaveTextContent("Your question has been sent");
    expect(screen.queryByRole("button", { name: "Send question" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Prefer email/)).toBeNull();
  });
  it("retains values after a failure and allows retry", async () => {
    mocks.submit
      .mockResolvedValueOnce({
        error: "Could not send",
        values: {
          company: "Test brand",
          contact_name: "Test contact",
          email: "contact@example.test",
          brief: "Abuja next month",
        },
      })
      .mockResolvedValueOnce({ submitted: true });
    render(<CampaignEnquiry />);
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Send question" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not send");
    expect(screen.getByLabelText("Company")).toHaveValue("Test brand");
    await user.click(screen.getByRole("button", { name: "Send question" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Your question has been sent");
  });
  it("says a wrong address in the site's own words and goes to it", async () => {
    mocks.submit.mockResolvedValue({
      fieldErrors: { email: "Enter a valid email address." },
      values: { company: "Test brand", email: "ada@" },
    });
    render(<CampaignEnquiry />);
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Email address"), "ada@");
    // The browser's own bubble would stop the form here.
    await user.click(screen.getByRole("button", { name: "Send question" }));
    expect(await screen.findByText("Enter a valid email address.")).toBeInTheDocument();
    expect(screen.getByLabelText("Email address")).toHaveFocus();
  });
  it("associates server field errors with their inputs", async () => {
    mocks.submit.mockResolvedValue({
      fieldErrors: { company: "Enter your company." },
      values: { company: "Test brand" },
    });
    render(<CampaignEnquiry />);
    const user = await fill();
    await user.click(screen.getByRole("button", { name: "Send question" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Enter your company.");
    expect(screen.getByLabelText("Company")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("Company")).toHaveAttribute(
      "aria-describedby",
      "enquiry-company-error",
    );
  });
});
