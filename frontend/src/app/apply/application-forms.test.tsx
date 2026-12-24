import { render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { DISTRICTS } from "@/lib/driver/usual-areas";
import type { DriverApplicationState } from "./actions";

const actionState = vi.hoisted(() => ({ state: {} as DriverApplicationState }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useActionState: () => [actionState.state, () => undefined, false],
}));
vi.mock("./actions", () => ({
  submitDriverApplicationAction: vi.fn(),
  requestDriverOnboardingAccessAction: vi.fn(),
}));

import { DriverApplicationForms } from "./application-forms";

it("shows the typed contact details again after a failed send", () => {
  actionState.state = {
    fieldErrors: { email: "Enter a valid email address" },
    values: {
      full_name: "Ada Driver",
      email: "ada@",
      phone: "+2348000000000",
      usual_areas: ["garki_ii", "wuse"],
    },
  };
  render(<DriverApplicationForms />);
  expect(screen.getByLabelText("Full name")).toHaveValue("Ada Driver");
  expect(screen.getByLabelText("Email")).toHaveValue("ada@");
  expect(screen.getByLabelText("Phone (optional)")).toHaveValue("+2348000000000");
  const areas = within(screen.getByRole("group", { name: "Where do you usually drive?" }));
  expect(areas.getAllByRole("checkbox")).toHaveLength(DISTRICTS.length);
  expect(areas.getAllByRole("checkbox", { checked: true })).toEqual([
    areas.getByRole("checkbox", { name: "Garki II" }),
    areas.getByRole("checkbox", { name: "Wuse" }),
  ]);
  expect(screen.getByText("Enter a valid email address")).toBeInTheDocument();
});
