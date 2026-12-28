import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DISTRICT_NAMES, DISTRICTS } from "@/lib/driver/usual-areas";
import type { DriverApplicationState, DriverOnboardingAccessState } from "./actions";

const actionState = vi.hoisted(() => ({
  state: {} as DriverApplicationState & DriverOnboardingAccessState,
}));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useActionState: () => [actionState.state, () => undefined, false],
}));
vi.mock("./actions", () => ({
  submitDriverApplicationAction: vi.fn(),
  requestDriverOnboardingAccessAction: vi.fn(),
}));

import { DriverApplicationForms, NewLinkForm } from "./application-forms";

it("keeps the joining link's fleet with the application, and offers applying alone", () => {
  actionState.state = {};
  const { container } = render(
    <DriverApplicationForms
      fleet={{ code: "c0de", name: "Eko Cabs" }}
      terms={<p>What applying means</p>}
    />,
  );
  expect(screen.getByText(/You're applying to drive for Eko Cabs/)).toBeInTheDocument();
  expect(container.querySelector("input[name=fleet_code]")).toHaveValue("c0de");
  expect(screen.getByRole("link", { name: "I don’t drive for Eko Cabs" })).toHaveAttribute(
    "href",
    "/apply",
  );
  // Someone who drives for a fleet isn't asked whether they own one.
  expect(screen.queryByRole("link", { name: "See every way to register" })).toBeNull();
});

it("says what applying means before the form, and where else a person may need to go", () => {
  actionState.state = {};
  render(<DriverApplicationForms terms={<p>What applying means</p>} />);
  expect(screen.getByRole("heading", { level: 1, name: "Apply to drive" })).toBeInTheDocument();
  expect(screen.getByText("Your car must be 2010 or newer.")).toBeInTheDocument();
  expect(
    screen.getByText("What applying means").compareDocumentPosition(screen.getByRole("list")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  for (const [name, href] of [
    ["Sign in", "/login"],
    ["Get a new link", "/apply?step=details"],
    ["See every way to register", "/register"],
  ])
    expect(screen.getByRole("link", { name })).toHaveAttribute("href", href);
});

it("shows only what to do next once the application is sent", () => {
  actionState.state = {
    sentTo: "ada@example.com",
    values: { full_name: "Ada Driver", email: "", phone: "", usual_areas: ["wuse"] },
  };
  render(<DriverApplicationForms terms={<p>What applying means</p>} />);
  expect(screen.getByRole("heading", { level: 1, name: "Check your email" })).toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent(
    "Thanks. We've got your application. Check ada@example.com for the link to the next step.",
  );
  expect(screen.queryByText("What applying means")).toBeNull();
  expect(screen.queryByRole("list")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  // Someone who finds nothing, or mistyped the address, has a way on.
  expect(screen.getByText(/Look in your spam folder/)).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "get a new link" })).toHaveAttribute(
    "href",
    "/apply?step=details",
  );
  fireEvent.click(screen.getByRole("button", { name: "Use a different email" }));
  expect(screen.getByRole("heading", { level: 1, name: "Apply to drive" })).toBeInTheDocument();
  expect(screen.getByLabelText("Full name")).toHaveValue("Ada Driver");
  expect(screen.getByRole("checkbox", { name: "Wuse" })).toBeChecked();
  expect(screen.getByLabelText("Email")).toHaveValue("");
  expect(screen.getByLabelText("Email")).toHaveFocus();
});

it.each([
  [{ email: "Enter a valid email address.", usual_areas: "Choose an area." }, "Email"],
  [{ full_name: "Enter your full name.", email: "Enter a valid email address." }, "Full name"],
  [{ phone: "Enter your number." }, "Phone (optional)"],
  [{ usual_areas: "Choose at least one area." }, DISTRICT_NAMES[DISTRICTS[0]!]],
])("goes to the first field with something wrong: %o", (fieldErrors, label) => {
  actionState.state = {};
  const { rerender } = render(<DriverApplicationForms terms={null} />);
  expect(document.body).toHaveFocus();
  actionState.state = { fieldErrors };
  rerender(<DriverApplicationForms terms={null} />);
  expect(screen.getByLabelText(label)).toHaveFocus();
});

it("shows the typed contact details again after a failed send", () => {
  actionState.state = {
    fieldErrors: { email: "Enter a valid email address." },
    values: {
      full_name: "Ada Driver",
      email: "ada@",
      phone: "+2348000000000",
      usual_areas: ["garki_ii", "wuse"],
    },
  };
  render(<DriverApplicationForms terms={null} />);
  expect(screen.getByLabelText("Full name")).toHaveValue("Ada Driver");
  expect(screen.getByLabelText("Email")).toHaveValue("ada@");
  expect(screen.getByLabelText("Phone (optional)")).toHaveValue("+2348000000000");
  const areas = within(screen.getByRole("group", { name: "Where do you usually drive?" }));
  expect(areas.getAllByRole("checkbox")).toHaveLength(DISTRICTS.length);
  expect(areas.getAllByRole("checkbox", { checked: true })).toEqual([
    areas.getByRole("checkbox", { name: "Garki II" }),
    areas.getByRole("checkbox", { name: "Wuse" }),
  ]);
  expect(screen.getByText("Enter a valid email address.")).toBeInTheDocument();
});

it("puts a mistyped address under its field when asking for a new link", () => {
  actionState.state = { emailError: "Enter a valid email address.", email: "ada@" };
  render(<NewLinkForm />);
  const email = screen.getByLabelText("Email you applied with");
  expect(email).toHaveValue("ada@");
  expect(email).toHaveAccessibleDescription("Enter a valid email address.");
});

it("replaces the form once a new link is on its way, and lets another address be tried", () => {
  actionState.state = { done: "We've emailed you a link.", email: "ada@example.com" };
  const { container } = render(<NewLinkForm />);
  expect(screen.getByRole("status")).toHaveTextContent("We've emailed you a link.");
  expect(screen.queryByLabelText("Email you applied with")).toBeNull();
  const again = screen.getByRole("button", { name: "Use a different email" }).closest("form")!;
  expect(again).toHaveAttribute("action", "/apply");
  expect(container.querySelector("input[name=step]")).toHaveValue("details");
});
